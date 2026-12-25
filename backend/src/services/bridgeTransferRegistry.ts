import {inspectServerBridgeTransfer,isCurrentServerBridgeInspection,prepareBridgeHashObservation} from '../domain/bridgeReceipt';
import {readServerBridgeRpc} from './bridgeReadRpc';
import {signerReservationId,prepareSignerAcquisition} from '../domain/signerReservation';
import {bridgeRequestInput,bridgeRequestHash,prepareServerBridgeRequest,bridgeMintRecoveryChallenge,assertBridgeMintRecoveryConsent,isCurrentMintRecoveryRequest} from '../domain/bridgeRequest';
import {prepareBridgeClosure,type BridgeClosureMode} from '../domain/bridgeClosure';
import {TransactionalStore} from '../db/store';
import {SessionRegistry,type SessionProof} from './sessionService';
import {BridgeTransferError,bridgeTransferScope,bridgeTransferOrigin,bridgeTransferMessage,newBridgeTransfer,authorizeBridgeSource,reserveBridgeTransferWrite,attachBridgeTransferHash,type BridgeTransferScope,type BridgeTransferRecord,type BridgeTransferWrite} from '../domain/bridgeTransfer';
/** Authenticated API, bounded read budgets and guarded wallet dispatch remain required before exposing this registry. */
export class BridgeTransferRegistry {
 private readonly sessions:SessionRegistry;
 constructor(private readonly database:TransactionalStore,private readonly origin:string){this.sessions=new SessionRegistry(database);bridgeTransferOrigin(origin);}
 private command(proof:SessionProof,selection:{id?:string;recipient?:string},run:(prior:BridgeTransferRecord|undefined,context:string|undefined,activeWallet:string|null)=>{result:BridgeTransferRecord|null;record?:BridgeTransferRecord},write:boolean|'CLOSE'=false){return this.database.mutateBridgeTransfer({actorId:proof.account.id,sessionKey:proof.key,...selection},state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(write&&(!account.activeWallet||state.prior&&(state.prior.scope.recipient!==account.activeWallet.toLowerCase()||(write!=='CLOSE'&&state.prior.authRecoveryContext!==proof.claims.authRecoveryContext))))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);const plan=run(state.prior,proof.claims.authRecoveryContext,account.activeWallet);return {...plan,result:plan.result?structuredClone(plan.result):null};});}
 create(proof:SessionProof,scope:BridgeTransferScope,idempotencyKey:string){const bound=bridgeTransferScope(scope);return this.command(proof,{id:idempotencyKey},(prior,context,activeWallet)=>{if(bound.recipient!==activeWallet?.toLowerCase())throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);if(prior){if(JSON.stringify(prior.scope)!==JSON.stringify(bound)||prior.origin!==this.origin||prior.authRecoveryContext!==context)throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');return {result:prior};}const record=newBridgeTransfer(proof.account.id,bound,this.origin,idempotencyKey,context);return{result:record,record};},true)!;}
 async inspect(proof:SessionProof,id:string,read:import('../domain/bridgeReceipt').ServerBridgeRead=readServerBridgeRpc){const record=this.get(proof,id);if(!record)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);const inspection=await inspectServerBridgeTransfer(record,read);return this.database.mutateBridgeTransfer({actorId:proof.account.id,sessionKey:proof.key,id},state=>{this.sessions.assertCommitted(proof,state.auth);if(!state.prior||!isCurrentServerBridgeInspection(inspection,state.prior))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');return{result:inspection};});}
 async close(proof:SessionProof,id:string,mode:BridgeClosureMode,read:import('../domain/bridgeReceipt').ServerBridgeRead=readServerBridgeRpc){
  if(!['complete','stop-before-burn'].includes(mode))throw new BridgeTransferError('BRIDGE_TRANSFER_INPUT_INVALID',400);
  const record=this.get(proof,id);if(!record)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);
  if(record.phase==='CLOSED')return this.command(proof,{id},prior=>{if(!prior||prior.phase!=='CLOSED'||(prior.completion!.outcome==='CANCELLED')!==(mode==='stop-before-burn'))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');return{result:prior};},'CLOSE')!;
  const inspection=mode==='stop-before-burn'&&!record.writes.length?undefined:await inspectServerBridgeTransfer(record,read);
  return this.command(proof,{id},prior=>{if(!prior||JSON.stringify(prior)!==JSON.stringify(record))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');const next=prepareBridgeClosure(prior,mode,inspection);return{result:next,record:next};},'CLOSE')!;
 }
 async authorizeFresh(proof:SessionProof,id:string,signature:string,read:import('../domain/bridgeReceipt').ServerBridgeRead=readServerBridgeRpc){
  const initial=this.database.mutateBridgeTransfer({actorId:proof.account.id,sessionKey:proof.key,id},state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(!state.prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);if(state.prior.scope.recipient!==account.activeWallet?.toLowerCase()||state.prior.authRecoveryContext!==proof.claims.authRecoveryContext)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);if(state.closed.length>64)throw new BridgeTransferError('BRIDGE_TRANSFER_HISTORY_REVIEW_REQUIRED');return{result:{record:state.prior,closed:state.closed}};});
  const history:import('../domain/bridgeReceipt').ServerBridgeInspection[]=[];for(const record of initial.closed)history.push(await inspectServerBridgeTransfer(record,read));
  return this.database.mutateBridgeTransfer({actorId:proof.account.id,sessionKey:proof.key,id},state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(!state.prior||JSON.stringify(state.prior)!==JSON.stringify(initial.record))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');if(state.prior.scope.recipient!==account.activeWallet?.toLowerCase()||state.prior.authRecoveryContext!==proof.claims.authRecoveryContext)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);const next=authorizeBridgeSource(state.prior,signature);return{result:structuredClone(next),...(JSON.stringify(next)!==JSON.stringify(state.prior)?{record:next,history}:{})};});
 }
 mintRecoveryChallenge(proof:SessionProof,id:string,input:unknown){return this.database.mutateBridgeTransfer({actorId:proof.account.id,sessionKey:proof.key,id},state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(!state.prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);if(state.prior.scope.recipient!==account.activeWallet?.toLowerCase())throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);return{result:bridgeMintRecoveryChallenge(state.prior,input,proof.claims.authRecoveryContext)}});}
 async ready(proof:SessionProof,id:string,input:unknown,read:import('../domain/bridgeReceipt').ServerBridgeRead=readServerBridgeRpc){
  const p=bridgeRequestInput(input),record=this.command(proof,{id},(prior,context,activeWallet)=>{if(!prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);if(prior.scope.recipient!==activeWallet?.toLowerCase()||prior.authRecoveryContext!==context&&!p.mintRecovery)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);if(p.mintRecovery)assertBridgeMintRecoveryConsent(prior,p,context);return{result:prior}})!;
  if(record.phase!=='RESERVED')throw new BridgeTransferError('BRIDGE_TRANSFER_WRITE_UNRESOLVED');const priorWrite=record.writes.find(w=>w.id===p.writeId);
  if(priorWrite){if(priorWrite.requestHash!==bridgeRequestHash(p))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');return{record,write:priorWrite,dispatchAllowed:false};}
  const request=await prepareServerBridgeRequest(record,p,read,proof.claims.authRecoveryContext);
  const selection={actorId:proof.account.id,sessionKey:proof.key,id,readyRequest:request};
  const signerState=this.database.mutateBridgeTransfer(selection,state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(!state.prior||state.prior.scope.recipient!==account.activeWallet?.toLowerCase()||(state.prior.authRecoveryContext!==proof.claims.authRecoveryContext&&!isCurrentMintRecoveryRequest(request,state.prior,proof.claims.authRecoveryContext))||!state.signer)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);return{result:state.signer};}),signerPlan=await prepareSignerAcquisition(signerState,proof.claims.authRecoveryContext,read,true);
  const committed=this.database.mutateBridgeTransfer(selection,state=>{const account=this.sessions.assertCommitted(proof,state.auth);if(!state.prior||JSON.stringify(state.prior)!==JSON.stringify(record))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');if(state.prior.scope.recipient!==account.activeWallet?.toLowerCase()||state.prior.authRecoveryContext!==proof.claims.authRecoveryContext&&!isCurrentMintRecoveryRequest(request,state.prior,proof.claims.authRecoveryContext))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);const next=reserveBridgeTransferWrite(state.prior,request.write,p.expectedRevision);return{result:structuredClone(next),record:next,request,signerPlan};});
  return{record:committed,write:request.write,transaction:request.transaction,readWitness:{readAt:request.readAt,block:request.block,estimatedGas:request.estimatedGas,estimatedNativeFeeBaseUnits:request.estimatedNativeFeeBaseUnits},dispatchAllowed:true};
 }
 assertPendingApproval(proof:SessionProof,record:BridgeTransferRecord){
  const w=record.writes[0];
  if(!w||w.kind!=='approve'||w.state!=='REQUESTED'||record.writes.length!==1||record.scope.forward?.mode!=='email'||record.origin!==this.origin)
    throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
  const purpose={kind:'BRIDGE_WRITE' as const,transferId:record.id,writeId:w.id};
  this.database.mutateSignerReservation({actorId:proof.account.id,sessionKey:proof.key,purpose,principal:record.scope.sender,chainId:w.chainId},state=>{
    const account=this.sessions.assertCommitted(proof,state.auth),{target,entries}=state.signer;
    if(account.id!==record.accountId||account.activeWallet?.toLowerCase()!==record.scope.recipient||
      !target||JSON.stringify(target.bridge)!==JSON.stringify(record)||target.phase!=='RESERVED:REQUESTED'||
      !entries.some(e=>e.record.id===signerReservationId(target)&&e.record.phase==='ACTIVE'))
      throw new BridgeTransferError('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
    return {result:true};
  });
 }
 sourceMessage(record:BridgeTransferRecord){return bridgeTransferMessage(record);}
 get(proof:SessionProof,id:string){return this.command(proof,{id},prior=>({result:prior??null}));}
 current(proof:SessionProof,recipient:string){return this.command(proof,{recipient},prior=>({result:prior??null}));}
 authorize(proof:SessionProof,id:string,signature:string){return this.command(proof,{id},prior=>{if(!prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);const record=authorizeBridgeSource(prior,signature);return{result:record,...(JSON.stringify(record)!==JSON.stringify(prior)?{record}:{})};},true)!;}
 reserve(proof:SessionProof,id:string,write:Omit<BridgeTransferWrite,'state'|'hash'>,revision:number){return this.command(proof,{id},prior=>{if(!prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);const record=reserveBridgeTransferWrite(prior,write,revision);return{result:record,...(JSON.stringify(record)!==JSON.stringify(prior)?{record}:{})};},true)!;}
 async attachObserved(proof:SessionProof,id:string,writeId:string,hash:string,revision:number,read:import('../domain/bridgeReceipt').ServerBridgeRead=readServerBridgeRpc){
  const wallet=(prior:BridgeTransferRecord|undefined,activeWallet:string|null)=>{if(!prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);if(prior.scope.recipient!==activeWallet?.toLowerCase())throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);return prior};
  const record=this.command(proof,{id},(prior,_context,activeWallet)=>({result:wallet(prior,activeWallet)}))!;
  if(record.scope.forward?.mode!=='email'&&record.authRecoveryContext===proof.claims.authRecoveryContext)return this.attach(proof,id,writeId,hash,revision);
  const proposed=attachBridgeTransferHash(record,writeId,hash,revision),changed=JSON.stringify(proposed)!==JSON.stringify(record),next=changed?await prepareBridgeHashObservation(record,writeId,hash,revision,read):record;
  return this.command(proof,{id},(prior,_context,activeWallet)=>{const current=wallet(prior,activeWallet);if(JSON.stringify(current)!==JSON.stringify(record))throw new BridgeTransferError('BRIDGE_TRANSFER_CONFLICT');return{result:next,...(changed?{record:next}:{})}})!;
 }
 attach(proof:SessionProof,id:string,writeId:string,hash:string,revision:number){return this.command(proof,{id},prior=>{if(!prior)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);const record=attachBridgeTransferHash(prior,writeId,hash,revision);return{result:record,...(JSON.stringify(record)!==JSON.stringify(prior)?{record}:{})};},true)!;}
}
