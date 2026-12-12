import {ethers} from 'ethers';
import {z} from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import {config} from '../config';
import {HUB_ABI} from '../contracts/hubAbi';
import {readBridgeTransferRecord,type BridgeTransferRecord} from './bridgeTransfer';
import {verifyServerBridgeReceipt,type ServerBridgeRead,type ServerBridgeChain} from './bridgeReceipt';
import {operationVerificationFields,verifiedOperation} from './operationVerification';
import {replacementSchema} from './operationReplacement';
import {readWalletFlow,walletFlowBinding,type WalletFlowRecord} from './walletFlow';
import {encryptionKey} from '../utils/crypto';
export class SignerReservationError extends Error {constructor(public code:string,public status=409){super(code)}}
const id=z.string().min(1).max(180).refine(s=>!['__proto__','prototype','constructor'].includes(s)),hash=z.string().regex(/^0x[0-9a-f]{64}$/),address=z.string().regex(/^0x[0-9a-f]{40}$/).refine(v=>ethers.isAddress(v)&&v!==ethers.ZeroAddress),time=z.number().int().nonnegative().safe(),counter=z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(v=>BigInt(v)<2n**64n),quantity=z.string().regex(/^0x[0-9a-f]{1,16}$/);
const chains=[5042002,11155111,84532,421614],chain=z.number().int().refine(v=>chains.includes(v));
export const signerPurposeSchema=z.discriminatedUnion('kind',[z.object({kind:z.literal('HUB_OPERATION'),operationId:z.string().regex(/^op_[a-f0-9-]{36}$/)}).strict(),z.object({kind:z.literal('BRIDGE_WRITE'),transferId:z.string().uuid(),writeId:z.string().uuid()}).strict(),z.object({kind:z.literal('WALLET_WRITE'),operationId:z.string().regex(/^wop_[a-f0-9]{64}$/),writeId:z.string().regex(/^wrt_[a-f0-9]{64}$/)}).strict()]);
export type SignerPurpose=z.infer<typeof signerPurposeSchema>;
const originalWitnessSchema=z.object({hash,nonce:counter,source:z.enum(['SIGNED_TRANSACTION','RPC_TRANSACTION']),observedAt:time}).strict();
const completionSchema=z.object({hash,nonce:counter,blockNumber:quantity,blockHash:hash,finalizedBlock:z.object({number:quantity,hash}).strict(),receiptStatus:z.union([z.literal(0),z.literal(1)]),checkedAt:time,originalWitness:originalWitnessSchema.optional()}).strict();
const expiredAuthorizationSchema=z.object({version:z.literal(1),protocolVersion:z.union([z.literal(1),z.literal(2)]),operationId:z.string().regex(/^op_[a-f0-9-]{36}$/),calldataHash:hash,campaignId:counter,campaignIdentity:hash,termsHash:hash,authorizationNonce:time,deadline:time,quoteBlockNumber:quantity,quoteBlockHash:hash,blockNumber:quantity,blockHash:hash,blockTimestamp:time,hubCodeHash:hash,finalizedBlock:z.object({number:quantity,hash}).strict(),checkedAt:time}).strict();
const cancellationReleaseSchema=z.object({version:z.literal(1),purposeKind:z.enum(['HUB_OPERATION','WALLET_WRITE']),operationId:id,reason:z.enum(['USER_CANCELLED_UNSIGNED','CIRCLE_TERMINAL_NO_TXHASH']),checkedAt:time}).strict();
export type SignerAuthorizationExpiryCompletion=z.infer<typeof expiredAuthorizationSchema>;
export type SignerCancellationRelease=z.infer<typeof cancellationReleaseSchema>;
export type SignerExpiryDeployment={chainId:number;hubAddress:string;bytecodeHash:string;deploymentBlock:number;protocolVersion:number};
const expiryQuoteSchema=z.object({blockNumber:time,blockHash:hash,authorizationNonce:time,termsHash:hash});
const schema=z.object({version:z.literal(1),id:z.string().regex(/^sr_[a-f0-9]{64}$/),accountId:id,chainId:chain,principal:address,purpose:signerPurposeSchema,bindingHash:hash,authRecoveryContext:z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),createdAt:time,revision:z.number().int().min(0).max(65),phase:z.enum(['ACTIVE','OBSERVED','RELEASED']),witnesses:z.array(originalWitnessSchema).min(1).max(64).optional(),completion:completionSchema.optional(),authorizationExpiryCompletion:expiredAuthorizationSchema.optional(),cancellationRelease:cancellationReleaseSchema.optional()}).strict();
export type SignerReservation=z.infer<typeof schema>;export type SignerNonceCompletion=z.infer<typeof completionSchema>;
export type SignerOwner={purpose:SignerPurpose;accountId:string;chainId:number;principal:string;bindingHash:string;phase:string;txHash?:string;hub?:{to:string;calldata:string;replacements:z.infer<typeof replacementSchema>[]};call?:{to:string;calldata:string;replacements:[]};wallet?:WalletFlowRecord;buy?:{resourceId:string;event:{campaignId:string;campaignIdentity:string;buyerPrincipal:string;quantity:string};quote:z.infer<typeof expiryQuoteSchema>;hasBroadcastEvidence:boolean};bridge?:BridgeTransferRecord};
export type SignerState={target?:SignerOwner;entries:Array<{record:SignerReservation;owner?:SignerOwner}>;unreserved?:SignerOwner[]};
const fail=(code='SIGNER_RESERVATION_UNRESOLVED',status=409):never=>{throw new SignerReservationError(code,status)};
const purposeKey=(p:SignerPurpose)=>p.kind==='HUB_OPERATION'?[p.kind,p.operationId]:p.kind==='WALLET_WRITE'?[p.kind,p.operationId,p.writeId]:[p.kind,p.transferId,p.writeId];
export const signerReservationId=(owner:Pick<SignerOwner,'accountId'|'chainId'|'principal'|'purpose'|'bindingHash'>)=>'sr_'+ethers.id(JSON.stringify([owner.accountId,owner.chainId,owner.principal,purposeKey(owner.purpose),owner.bindingHash])).slice(2);
export function readSignerReservation(input:unknown):SignerReservation {
 const p=schema.safeParse(input);if(!p.success)return fail('SIGNER_RESERVATION_INVALID',503);const r=p.data,w=r.witnesses??[],count=w.length;
 if(r.id!==signerReservationId(r)||new Set(w.map(v=>v.hash)).size!==count||w.some(v=>v.observedAt<r.createdAt)||new Set(w.map(v=>v.nonce)).size>1||count&&r.purpose.kind!=='HUB_OPERATION'||r.phase!=='RELEASED'&&(r.revision!==count||r.completion!==undefined||r.authorizationExpiryCompletion!==undefined||r.cancellationRelease!==undefined)||r.phase==='OBSERVED'&&!count)return fail('SIGNER_RESERVATION_INVALID',503);
 if(r.phase==='RELEASED'){
  const c=r.completion,e=r.authorizationExpiryCompletion,x=r.cancellationRelease;
  const proofCount=Number(Boolean(c))+Number(Boolean(e))+Number(Boolean(x));
  if(proofCount!==1||r.revision!==count+1)return fail('SIGNER_RESERVATION_INVALID',503);
  if(c&&(c.checkedAt<r.createdAt||BigInt(c.finalizedBlock.number)<BigInt(c.blockNumber)||w.some(v=>v.nonce!==c.nonce||v.observedAt>c.checkedAt)||c.originalWitness&&(r.purpose.kind!=='HUB_OPERATION'||c.originalWitness.nonce!==c.nonce||c.originalWitness.observedAt>c.checkedAt)))return fail('SIGNER_RESERVATION_INVALID',503);
  if(e&&(count!==0||r.purpose.kind!=='HUB_OPERATION'||e.operationId!==r.purpose.operationId||e.checkedAt<r.createdAt||e.blockTimestamp<=e.deadline||BigInt(e.blockNumber)<BigInt(e.quoteBlockNumber)||BigInt(e.finalizedBlock.number)<BigInt(e.blockNumber)))return fail('SIGNER_RESERVATION_INVALID',503);
  if(x&&(count!==0||r.purpose.kind!==x.purposeKind||x.operationId!==(r.purpose.kind==='HUB_OPERATION'?r.purpose.operationId:r.purpose.kind==='WALLET_WRITE'?r.purpose.operationId:'')||x.checkedAt<r.createdAt))return fail('SIGNER_RESERVATION_INVALID',503);
 }
 return r;
}
/** Committed owner resolution; state and hashes remain observations, never a release proof. */
export function resolveSignerOwner(purpose:SignerPurpose,input:unknown):SignerOwner|undefined {
 if(input===undefined)return undefined;
 if(purpose.kind==='WALLET_WRITE'){
  const r=readWalletFlow(input,encryptionKey),step=r.steps.find(s=>s.id===purpose.writeId);if(r.id!==purpose.operationId||!step)return fail('SIGNER_OWNER_UNAVAILABLE',503);const call=r.quote.calls[step.index];return{purpose,accountId:r.accountId,chainId:r.chainId,principal:r.principal,bindingHash:'0x'+walletFlowBinding(r,step.index),phase:step.state==='PLANNED'?'PREPARED':step.state==='SIGNING'?'AWAITING_SIGNATURE':step.state,...(step.txHash?{txHash:step.txHash}:{}),call:{to:call.to,calldata:call.data.toLowerCase(),replacements:[]},wallet:r};
 }
 if(purpose.kind==='HUB_OPERATION'){
  if(!input||typeof input!=='object')return fail('SIGNER_OWNER_UNAVAILABLE',503);const value=input as Record<string,any>,fields=[...operationVerificationFields,'expectedEventArgs'],core=Object.fromEntries(fields.filter(k=>value[k]!==undefined).map(k=>[k,value[k]])),verified=verifiedOperation(core,value.userId),op=verified.operation;if(op.id!==purpose.operationId)return fail('SIGNER_OWNER_UNAVAILABLE',503);
  const bindingHash=verifiedOperation({...core,txHash:undefined},op.userId).fingerprint;return{purpose,accountId:op.userId,chainId:op.chainId,principal:op.principal.toLowerCase(),bindingHash,phase:op.phase,...(op.txHash?{txHash:op.txHash.toLowerCase()}:{}),...(op.action==='BUY'&&value.purchaseQuote?{buy:{resourceId:op.resourceId,event:{campaignId:String(op.expectedEventArgs.campaignId),campaignIdentity:String(op.expectedEventArgs.campaignIdentity).toLowerCase(),buyerPrincipal:String(op.expectedEventArgs.buyerPrincipal).toLowerCase(),quantity:String(op.expectedEventArgs.quantity)},quote:expiryQuoteSchema.parse(value.purchaseQuote),hasBroadcastEvidence:Boolean(value.broadcastWitnesses?.length||value.replacements?.length)}}:{}),hub:{to:op.hubAddress.toLowerCase(),calldata:op.calldata.toLowerCase(),replacements:z.array(replacementSchema).max(1000).parse(value.replacements??[])}};
 }
 const r=readBridgeTransferRecord(input),w=r.writes.find(w=>w.id===purpose.writeId);if(r.id!==purpose.transferId||!w||!r.sourceAuthorization)return fail('SIGNER_OWNER_UNAVAILABLE',503);const {state,hash:txHash,...terms}=w,bindingHash=ethers.id(JSON.stringify({id:r.id,accountId:r.accountId,scope:r.scope,origin:r.origin,authRecoveryContext:r.authRecoveryContext,sourceAuthorization:r.sourceAuthorization,write:terms}));return{purpose,accountId:r.accountId,chainId:w.chainId,principal:r.scope.sender,bindingHash,phase:r.phase+':'+w.state,...(txHash?{txHash}:{}),bridge:r};
}
const fingerprint=(s:SignerState)=>ethers.id(JSON.stringify({target:s.target??null,entries:s.entries,unreserved:s.unreserved??[]}));
const freeze=<T>(v:T):T=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v)}return v};
export type PreparedSignerMutation={records:SignerReservation[];record:SignerReservation;reservedNew:boolean;readAt:number};
const seals=new WeakMap<object,{stateHash:string;planHash:string;ready:boolean;observation:boolean}>();
function sealed(state:SignerState,records:SignerReservation[],record:SignerReservation,reservedNew:boolean,readAt:number,ready=false,observation=false){if(Date.now()<readAt||Date.now()-readAt>30000)return fail('SIGNER_PROOF_STALE');const result=freeze({records,record,reservedNew,readAt});seals.set(result,{stateHash:fingerprint(state),planHash:ethers.id(JSON.stringify(result)),ready,observation});return result;}
export function isPreparedSignerMutation(value:unknown,state:SignerState):value is PreparedSignerMutation{if(!value||typeof value!=='object')return false;const s=seals.get(value),v=value as PreparedSignerMutation;return !!s&&Date.now()>=v.readAt&&Date.now()-v.readAt<=30000&&s.stateHash===fingerprint(state)&&s.planHash===ethers.id(JSON.stringify(value))}
export function isPreparedSignerReadyMutation(value:unknown,state:SignerState):value is PreparedSignerMutation {return isPreparedSignerMutation(value,state)&&seals.get(value)?.ready===true&&value.record.phase==='ACTIVE'&&!!state.target&&value.record.id===signerReservationId(state.target)}

/** Only a fresh exact signed/RPC transaction can append protected nonce metadata. It grants no READY authority. */
export function prepareSignerObservation(state:SignerState,context:string|undefined,tx:any,source:'SIGNED_TRANSACTION'|'RPC_TRANSACTION',readAt:number):PreparedSignerMutation {
 const owner=state.target;if(!owner?.hub||!owner.txHash||!hash.safeParse(String(tx?.hash).toLowerCase()).success||!same(tx.from,owner.principal)||!same(tx.to,owner.hub.to)||!same(tx.data??tx.input,owner.hub.calldata)||tx.value!==0n||BigInt(tx.chainId??-1)!==BigInt(owner.chainId)||!Number.isSafeInteger(tx.nonce)||tx.nonce<0||!['SIGNED_TRANSACTION','RPC_TRANSACTION'].includes(source))return fail('SIGNER_ORIGINAL_WITNESS_INVALID');
 const old=state.entries.find(e=>e.record.id===signerReservationId(owner))?.record;if(old&&old.authRecoveryContext!==context)return fail('SIGNER_RESERVATION_FORBIDDEN',403);const witness=originalWitnessSchema.parse({hash:tx.hash.toLowerCase(),nonce:String(tx.nonce),source,observedAt:Date.now()}),prior=old?.witnesses??[];
 if(!same(witness.hash,owner.txHash)&&!prior.some(w=>w.hash===owner.txHash&&w.nonce===witness.nonce))return fail('SIGNER_ORIGINAL_WITNESS_REQUIRED');if(prior.some(w=>w.nonce!==witness.nonce))return fail('SIGNER_ORIGINAL_WITNESS_CHANGED');if(prior.some(w=>w.hash===witness.hash))return sealed(state,[],old!,false,readAt,false,true);if(old?.phase==='RELEASED'||prior.length>=64)return fail('SIGNER_HISTORY_REVIEW_REQUIRED');
 const record=readSignerReservation(old?{...old,witnesses:[...prior,witness],revision:old.revision+1}:{version:1,id:signerReservationId(owner),accountId:owner.accountId,chainId:owner.chainId,principal:owner.principal,purpose:owner.purpose,bindingHash:owner.bindingHash,...(context?{authRecoveryContext:context}:{}),createdAt:readAt,revision:1,phase:'OBSERVED',witnesses:[witness]});return sealed(state,[record],record,false,readAt,false,true);
}
export function isPreparedSignerObservationMutation(value:unknown,state:SignerState):value is PreparedSignerMutation{return isPreparedSignerMutation(value,state)&&seals.get(value)?.observation===true&&!!state.target&&value.record.id===signerReservationId(state.target)&&value.record.phase!=='RELEASED'&&value.records.length<=1}
const chainNames:Record<number,ServerBridgeChain>={5042002:'Arc_Testnet',11155111:'Ethereum_Sepolia',84532:'Base_Sepolia',421614:'Arbitrum_Sepolia'};
const same=(v:unknown,b:string)=>typeof v==='string'&&v.toLowerCase()===b.toLowerCase();
function uint(v:unknown):bigint {if(typeof v!=='string'||!/^0x[0-9a-f]{1,16}$/i.test(v))return fail('SIGNER_READ_UNAVAILABLE',503);return BigInt(v)}
function bounded(read:ServerBridgeRead,callLimit=128):ServerBridgeRead{const start=Date.now();let calls=0;return async<T>(chain:ServerBridgeChain,method:string,args:unknown[])=>{if(Date.now()<start||Date.now()-start>25000||++calls>callLimit)return fail('SIGNER_READ_BUDGET_EXHAUSTED',503);return read<T>(chain,method,args)}}

async function hubNonceCompletion(r:SignerReservation,owner:SignerOwner,read:ServerBridgeRead):Promise<Omit<SignerNonceCompletion,'checkedAt'>>{
 const hub=(owner.hub??owner.call)!,chain=chainNames[r.chainId],originalHash=owner.txHash!,started=Date.now();
 const [rawOriginal,originalReceipt]=await Promise.all([read<any>(chain,'eth_getTransactionByHash',[originalHash]),read<any>(chain,'eth_getTransactionReceipt',[originalHash])]);
 let targetHash=originalHash,tx=rawOriginal?structuredClone(rawOriginal):null,receipt=originalReceipt?structuredClone(originalReceipt):null,originalWitness:SignerNonceCompletion['originalWitness'];
 const exactOriginal=(v:any)=>v&&same(v.hash,originalHash)&&same(v.from,r.principal)&&same(v.to,hub.to)&&same(v.input??v.data,hub.calldata)&&uint(v.value??'0x0')===0n&&uint(v.chainId)===BigInt(r.chainId);
 let replacement:z.infer<typeof replacementSchema>|undefined;
 if(!receipt){
  replacement=hub.replacements.filter(v=>v.kind==='NONCE_CONSUMED'&&v.previousTxHash===originalHash).at(-1);if(!replacement)return fail('SIGNER_RECEIPT_PENDING');
  if(tx){if(!exactOriginal(tx))return fail('SIGNER_RECEIPT_INVALID');originalWitness={hash:originalHash,nonce:uint(tx.nonce).toString(),source:'RPC_TRANSACTION',observedAt:started};}
  else originalWitness=r.witnesses?.find(v=>v.hash===originalHash)??(r.completion?.originalWitness?.hash===originalHash?r.completion.originalWitness:undefined);
  if(!originalWitness)return fail('SIGNER_ORIGINAL_WITNESS_REQUIRED');if(originalWitness.nonce!==String(replacement.nonce)||replacement.txHash===originalHash||r.witnesses?.some(v=>v.nonce!==originalWitness!.nonce))return fail('SIGNER_RECEIPT_INVALID');
  targetHash=replacement.txHash;const [rawTx,rawReceipt]=await Promise.all([read<any>(chain,'eth_getTransactionByHash',[targetHash]),read<any>(chain,'eth_getTransactionReceipt',[targetHash])]);tx=rawTx?structuredClone(rawTx):null;receipt=rawReceipt?structuredClone(rawReceipt):null;
 }
 if(!tx||!receipt)return fail('SIGNER_RECEIPT_PENDING');
 const toEqual=tx.to===null&&receipt.to===null||typeof tx.to==='string'&&ethers.isAddress(tx.to)&&same(receipt.to,tx.to);
 if(!same(tx.hash,targetHash)||!same(receipt.transactionHash,targetHash)||!same(tx.from,r.principal)||!same(receipt.from,r.principal)||!toEqual||uint(tx.chainId)!==BigInt(r.chainId)||!same(tx.blockHash,receipt.blockHash)||uint(tx.blockNumber)!==uint(receipt.blockNumber)||!hash.safeParse(String(receipt.blockHash).toLowerCase()).success||!Array.isArray(receipt.logs)||receipt.logs.length>1000||receipt.logs.some((l:any)=>!l||l.removed)||![0n,1n].includes(uint(receipt.status))||uint(receipt.status)===0n&&receipt.logs.length)return fail('SIGNER_RECEIPT_INVALID');
 if(!replacement&&!exactOriginal(tx)||r.witnesses?.some(v=>v.nonce!==uint(tx.nonce).toString()))return fail('SIGNER_RECEIPT_INVALID');
 let index:number|undefined;
 if(replacement){
  const value=tx.value;if(typeof value!=='string'||!/^0x[0-9a-f]{1,64}$/i.test(value)||typeof (tx.input??tx.data)!=='string'||!ethers.isHexString(tx.input??tx.data)||same(tx.to,hub.to)&&same(tx.input??tx.data,hub.calldata)&&BigInt(value)===0n||uint(tx.nonce).toString()!==originalWitness!.nonce||uint(receipt.blockNumber)!==BigInt(replacement.blockNumber)||!same(receipt.blockHash,replacement.blockHash)||uint(tx.transactionIndex)!==uint(receipt.transactionIndex))return fail('SIGNER_RECEIPT_INVALID');
  index=Number(uint(receipt.transactionIndex));if(!Number.isSafeInteger(index))return fail('SIGNER_RECEIPT_INVALID');const indices=new Set<string>();for(const log of receipt.logs){if(!same(log.transactionHash,targetHash)||!same(log.blockHash,receipt.blockHash)||uint(log.blockNumber)!==uint(receipt.blockNumber)||uint(log.transactionIndex)!==BigInt(index)||indices.has(uint(log.logIndex).toString())||!ethers.isAddress(log.address)||!ethers.isHexString(log.data)||!Array.isArray(log.topics)||log.topics.some((v:any)=>!hash.safeParse(String(v).toLowerCase()).success))return fail('SIGNER_RECEIPT_INVALID');indices.add(uint(log.logIndex).toString());}
 }
 const [block,head]=await Promise.all([read<any>(chain,'eth_getBlockByNumber',[receipt.blockNumber,false]),read<any>(chain,'eth_getBlockByNumber',['finalized',false])]);
 const position=(b:any)=>index===undefined||Array.isArray(b?.transactions)&&same(b.transactions[index],targetHash);
 if(!block||!same(block.hash,receipt.blockHash)||uint(block.number)!==uint(receipt.blockNumber)||!position(block))return fail('SIGNER_RECEIPT_REORG');if(!head||!hash.safeParse(String(head.hash).toLowerCase()).success||uint(head.number)<uint(receipt.blockNumber))return fail('SIGNER_FINALITY_PENDING');
 const digest=(v:any)=>ethers.id(JSON.stringify({hash:v.transactionHash,from:v.from,to:v.to,blockNumber:v.blockNumber,blockHash:v.blockHash,status:v.status,transactionIndex:v.transactionIndex,logs:v.logs}));
 const [again,canonical,lastReceipt,lastTx,oldReceipt]=await Promise.all([read<any>(chain,'eth_getBlockByNumber',[receipt.blockNumber,false]),read<any>(chain,'eth_getBlockByNumber',[head.number,false]),read<any>(chain,'eth_getTransactionReceipt',[targetHash]),read<any>(chain,'eth_getTransactionByHash',[targetHash]),replacement?read<any>(chain,'eth_getTransactionReceipt',[originalHash]):Promise.resolve(null)]);
 if(!again||!same(again.hash,receipt.blockHash)||uint(again.number)!==uint(receipt.blockNumber)||!position(again)||!canonical||!same(canonical.hash,head.hash)||uint(canonical.number)!==uint(head.number)||!lastReceipt||digest(lastReceipt)!==digest(receipt)||!lastTx||JSON.stringify(lastTx)!==JSON.stringify(tx)||oldReceipt)return fail('SIGNER_RECEIPT_REORG');
 return{hash:targetHash,nonce:uint(tx.nonce).toString(),blockNumber:ethers.toQuantity(uint(receipt.blockNumber)),blockHash:receipt.blockHash.toLowerCase(),finalizedBlock:{number:ethers.toQuantity(uint(head.number)),hash:head.hash.toLowerCase()},receiptStatus:Number(uint(receipt.status)) as 0|1,...(originalWitness?{originalWitness}:{})};
}
async function nonceCompletion(entry:SignerState['entries'][number],read:ServerBridgeRead):Promise<SignerNonceCompletion>{
 const r=readSignerReservation(entry.record),owner=entry.owner;if(!owner||owner.bindingHash!==r.bindingHash||owner.accountId!==r.accountId||owner.chainId!==r.chainId||owner.principal!==r.principal||!owner.txHash)return fail();const chain=chainNames[r.chainId];let proof:Omit<SignerNonceCompletion,'checkedAt'>;
 if(owner.bridge&&owner.purpose.kind==='BRIDGE_WRITE'){
  const writeId=owner.purpose.writeId,write=owner.bridge.writes.find(w=>w.id===writeId)!;let burn:Awaited<ReturnType<typeof verifyServerBridgeReceipt>>|undefined;if(write.kind==='mint'){const b=owner.bridge.writes.find(w=>w.kind==='burn'&&w.hash);if(!b)return fail();burn=await verifyServerBridgeReceipt(owner.bridge.scope,'burn',b.hash!,read);if(burn.reverted||!burn.message)return fail()}
  const p=await verifyServerBridgeReceipt(owner.bridge.scope,write.kind,owner.txHash,read,burn?.message);if(p.caller!==r.principal||p.nonce!==write.nonce||p.calldataHash!==write.calldataHash||BigInt(p.blockNumber)<BigInt(write.afterBlock))return fail();proof={hash:p.hash,nonce:p.nonce,blockNumber:p.blockNumber,blockHash:p.blockHash,finalizedBlock:p.finalizedBlock,receiptStatus:p.reverted?0:1};
 }else{
  if(!owner.hub&&!owner.call)return fail();proof=await hubNonceCompletion(r,owner,read);
 }
 if(owner.wallet&&proof.nonce!==owner.wallet.steps.find(s=>owner.purpose.kind==='WALLET_WRITE'&&s.id===owner.purpose.writeId)?.nonce)return fail('SIGNER_RECEIPT_INVALID');
 const consumed=uint(await read<string>(chain,'eth_getTransactionCount',[r.principal,proof.finalizedBlock.number]));if(consumed<=BigInt(proof.nonce))return fail('SIGNER_NONCE_NOT_CONSUMED');const final=await read<any>(chain,'eth_getBlockByNumber',[proof.finalizedBlock.number,false]);if(!final||!same(final.hash,proof.finalizedBlock.hash)||uint(final.number)!==uint(proof.finalizedBlock.number))return fail('SIGNER_RECEIPT_REORG');return{...proof,checkedAt:Date.now()};
}
function configuredExpiryDeployment():SignerExpiryDeployment {
 try{const m=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../shared/manifests/arc-testnet.json'),'utf8')),h=m.contracts?.GroupDealHub,version=m.protocolVersion??1;
  if(m.chainId!==5042002||config.arcChainId!==5042002||![1,2].includes(version)||config.protocolVersion!==version||!same(h?.address,config.hubAddress)||h?.deploymentBlock!==config.deploymentBlock||!hash.safeParse(String(h?.bytecodeHash).toLowerCase()).success)return fail('SIGNER_EXPIRY_DEPLOYMENT_UNVERIFIED',503);
  return{chainId:5042002,hubAddress:config.hubAddress.toLowerCase(),bytecodeHash:h.bytecodeHash.toLowerCase(),deploymentBlock:config.deploymentBlock,protocolVersion:version};
 }catch(e){if(e instanceof SignerReservationError)throw e;return fail('SIGNER_EXPIRY_DEPLOYMENT_UNVERIFIED',503)}
}
const expiryAbi=new ethers.Interface([...HUB_ABI,'function protocolVersion() view returns(uint256)']);
const expiryBuyTypes={BuyAuthorization:[{name:'chainId',type:'uint256'},{name:'hubContract',type:'address'},{name:'campaignId',type:'uint256'},{name:'termsHash',type:'bytes32'},{name:'campaignIdentity',type:'bytes32'},{name:'buyerWallet',type:'address'},{name:'nonce',type:'uint256'},{name:'maxQuantity',type:'uint256'},{name:'deadline',type:'uint256'}]};
/** Retire only an expired BUY's monetary capability. This is not proof that an EVM nonce was consumed or that no signed transaction exists. */
async function authorizationExpiryCompletion(entry:SignerState['entries'][number],read:ServerBridgeRead,policy?:SignerExpiryDeployment,allowDroppedTx=false):Promise<SignerAuthorizationExpiryCompletion>{
 const r=readSignerReservation(entry.record),o=entry.owner,q=o?.buy?.quote;
 if(!o?.hub||!q||o.phase!=='EXPIRED'||(!allowDroppedTx&&(o.txHash||o.buy!.hasBroadcastEvidence))||r.witnesses?.length||o.bindingHash!==r.bindingHash||o.accountId!==r.accountId||o.chainId!==r.chainId||o.principal!==r.principal||o.purpose.kind!=='HUB_OPERATION')return fail();
 const p=policy??configuredExpiryDeployment();if(p.chainId!==5042002||![1,2].includes(p.protocolVersion)||o.chainId!==p.chainId||!same(o.hub.to,p.hubAddress)||!hash.safeParse(p.bytecodeHash).success||!Number.isSafeInteger(p.deploymentBlock)||q.blockNumber<p.deploymentBlock)return fail('SIGNER_EXPIRY_DEPLOYMENT_UNVERIFIED',503);
 let proofStage='DECODE';
 try{
  if(allowDroppedTx&&o.txHash){
   proofStage='DROPPED_TX_READ';
   const chain=chainNames[r.chainId];
   const [droppedTx,droppedReceipt]=await Promise.all([read<any>(chain,'eth_getTransactionByHash',[o.txHash]),read<any>(chain,'eth_getTransactionReceipt',[o.txHash])]);
   if(droppedTx||droppedReceipt)return fail('SIGNER_RECEIPT_PENDING');
   proofStage='DECODE';
  }
  const c=expiryAbi.parseTransaction({data:o.hub.calldata});if(c?.name!=='commitToBuy'||expiryAbi.encodeFunctionData(c.name,Array.from(c.args)).toLowerCase()!==o.hub.calldata||c.args.campaignId<=0n||c.args.quantity<=0n||c.args.maxAuthQuantity<c.args.quantity||c.args.authDeadline<0n||!Number.isSafeInteger(Number(c.args.authDeadline))||String(c.args.campaignId)!==o.buy!.event.campaignId||String(c.args.quantity)!==o.buy!.event.quantity||!same(c.args.campaignIdentity,o.buy!.event.campaignIdentity)||!same(o.buy!.event.buyerPrincipal,o.principal))return fail('SIGNER_AUTHORIZATION_INVALID');
  const chain=chainNames[r.chainId],originTag=ethers.toQuantity(q.blockNumber),saved=r.authorizationExpiryCompletion;
  proofStage='FINALITY_READ';const [chainId,head]=await Promise.all([read<string>(chain,'eth_chainId',[]),read<any>(chain,'eth_getBlockByNumber',['finalized',false])]);
  const header=(b:any)=>{if(!b||!hash.safeParse(String(b.hash).toLowerCase()).success||!Number.isSafeInteger(Number(uint(b.timestamp))))return fail('SIGNER_READ_UNAVAILABLE',503);uint(b.number);return b};header(head);
  if(uint(chainId)!==BigInt(r.chainId)||Math.abs(Math.floor(Date.now()/1000)-Number(uint(head.timestamp)))>120)return fail('SIGNER_FINALITY_PENDING');
  const tag=saved?.blockNumber??ethers.toQuantity(uint(head.number));
  proofStage='FIXED_BLOCK_READ';const [block,origin]=await Promise.all([read<any>(chain,'eth_getBlockByNumber',[tag,false]),read<any>(chain,'eth_getBlockByNumber',[originTag,false])]);header(block);header(origin);
  if(uint(block.number)!==uint(tag)||uint(origin.number)!==BigInt(q.blockNumber)||uint(head.number)<uint(tag)||uint(block.number)<uint(origin.number)||!same(origin.hash,q.blockHash)||uint(origin.timestamp)>uint(block.timestamp)||uint(block.timestamp)<=c.args.authDeadline)return fail('SIGNER_AUTHORIZATION_NOT_EXPIRED');
  if(saved&&(!same(saved.blockHash,block.hash)||saved.blockTimestamp!==Number(uint(block.timestamp))))return fail('SIGNER_RECEIPT_REORG');
  const call=async(name:string,args:unknown[],at:string)=>expiryAbi.decodeFunctionResult(name,await read<string>(chain,'eth_call',[{to:o.hub!.to,data:expiryAbi.encodeFunctionData(name,args)},at]));
  const identityArgs=[c.args.campaignId,c.args.campaignIdentity];
  proofStage='CONTRACT_READ';const [nonce,oldNonce,terms,signer,principal,version,currentCode,oldCode]=await Promise.all([call('identityNonces',identityArgs,tag),call('identityNonces',identityArgs,originTag),call('campaignTerms',[c.args.campaignId],originTag),call('authorizedSigner',[],originTag),call('campaignIdentityPrincipals',identityArgs,tag),p.protocolVersion===2?call('protocolVersion',[],tag):Promise.resolve([1n]),read<string>(chain,'eth_getCode',[o.hub.to,tag]),read<string>(chain,'eth_getCode',[o.hub.to,originTag])]);
  if(nonce[0]!==BigInt(q.authorizationNonce)||oldNonce[0]!==nonce[0]||!same(terms.termsHash,q.termsHash)||principal[0]!==ethers.ZeroAddress&&!same(principal[0],o.principal)||version[0]!==BigInt(p.protocolVersion)||!ethers.isHexString(currentCode)||currentCode==='0x'||!ethers.isHexString(oldCode)||!same(ethers.keccak256(currentCode),p.bytecodeHash)||!same(ethers.keccak256(oldCode),p.bytecodeHash))return fail('SIGNER_AUTHORIZATION_INVALID');
  proofStage='SIGNATURE';const recovered=ethers.verifyTypedData({name:'GroupDealHub',version:'1',chainId:o.chainId,verifyingContract:o.hub.to},expiryBuyTypes,{chainId:o.chainId,hubContract:o.hub.to,campaignId:c.args.campaignId,termsHash:q.termsHash,campaignIdentity:c.args.campaignIdentity,buyerWallet:o.principal,nonce:q.authorizationNonce,maxQuantity:c.args.maxAuthQuantity,deadline:c.args.authDeadline},c.args.authSignature);
  if(!same(recovered,signer[0])||signer[0]===ethers.ZeroAddress)return fail('SIGNER_AUTHORIZATION_INVALID');
  proofStage='CANONICAL_READ';const [again,oldAgain,finalAgain]=await Promise.all([read<any>(chain,'eth_getBlockByNumber',[tag,false]),read<any>(chain,'eth_getBlockByNumber',[originTag,false]),read<any>(chain,'eth_getBlockByNumber',[head.number,false])]);
  for(const [first,last]of [[block,again],[origin,oldAgain],[head,finalAgain]]){header(last);if(uint(last.number)!==uint(first.number)||uint(last.timestamp)!==uint(first.timestamp)||!same(last.hash,first.hash))return fail('SIGNER_RECEIPT_REORG')}
  proofStage='PROOF_FORMAT';const proof=expiredAuthorizationSchema.parse({version:1,protocolVersion:p.protocolVersion,operationId:o.purpose.operationId,calldataHash:ethers.keccak256(o.hub.calldata),campaignId:c.args.campaignId.toString(),campaignIdentity:String(c.args.campaignIdentity).toLowerCase(),termsHash:q.termsHash,authorizationNonce:q.authorizationNonce,deadline:Number(c.args.authDeadline),quoteBlockNumber:originTag,quoteBlockHash:q.blockHash,blockNumber:ethers.toQuantity(uint(tag)),blockHash:block.hash.toLowerCase(),blockTimestamp:Number(uint(block.timestamp)),hubCodeHash:p.bytecodeHash,finalizedBlock:{number:ethers.toQuantity(uint(head.number)),hash:head.hash.toLowerCase()},checkedAt:Date.now()});
  if(saved){for(const k of ['protocolVersion','operationId','calldataHash','campaignId','campaignIdentity','termsHash','authorizationNonce','deadline','quoteBlockNumber','quoteBlockHash','blockNumber','blockHash','blockTimestamp','hubCodeHash']as const)if(saved[k]!==proof[k])return fail('SIGNER_HISTORY_CHANGED')}
  return proof;
 }catch(e){if(e instanceof SignerReservationError)throw e;return fail('SIGNER_EXPIRY_'+proofStage+'_UNAVAILABLE',503)}
}
async function completionFields(entry:SignerState['entries'][number],read:ServerBridgeRead,policy?:SignerExpiryDeployment):Promise<Pick<SignerReservation,'completion'|'authorizationExpiryCompletion'|'cancellationRelease'>>{
 if(entry.record.cancellationRelease)return{cancellationRelease:entry.record.cancellationRelease};
 if(entry.record.authorizationExpiryCompletion||entry.owner?.buy&&entry.owner.phase==='EXPIRED'&&(!entry.owner.txHash||!entry.record.witnesses?.length))return{authorizationExpiryCompletion:await authorizationExpiryCompletion(entry,read,policy,Boolean(entry.owner?.txHash))};
 return{completion:await nonceCompletion(entry,read)};
}
export function prepareSignerCancellation(state:SignerState,id:string,reason:'USER_CANCELLED_UNSIGNED'|'CIRCLE_TERMINAL_NO_TXHASH'='USER_CANCELLED_UNSIGNED'):PreparedSignerMutation{
 const readAt=Date.now(),entry=state.entries.find(e=>e.record.id===id);
 if(!entry)return fail('SIGNER_RESERVATION_NOT_FOUND',404);
 if(entry.record.phase==='RELEASED')return sealed(state,[],entry.record,false,readAt);
 const owner=entry.owner;
 if(entry.record.phase!=='ACTIVE'||entry.record.witnesses?.length||owner?.txHash||owner?.buy?.hasBroadcastEvidence)return fail('SIGNER_RESERVATION_UNRESOLVED');
 if(entry.record.purpose.kind==='BRIDGE_WRITE')return fail('SIGNER_RESERVATION_UNRESOLVED');
 const cancellationRelease:SignerCancellationRelease={version:1,purposeKind:entry.record.purpose.kind,operationId:entry.record.purpose.operationId,reason,checkedAt:Math.max(readAt,entry.record.createdAt)};
 const record=readSignerReservation({...entry.record,phase:'RELEASED',revision:entry.record.revision+1,cancellationRelease});
 return sealed(state,[record],record,false,readAt);
}
export async function prepareSignerAcquisition(state:SignerState,context:string|undefined,read:ServerBridgeRead,forReady=false,expiryDeployment?:SignerExpiryDeployment):Promise<PreparedSignerMutation>{
 const readAt=Date.now(),owner=state.target;if(!owner)return fail('SIGNER_OWNER_UNAVAILABLE',404);const existing=state.entries.find(e=>e.record.id===signerReservationId(owner));if(existing){if(existing.record.authRecoveryContext!==context)return fail('SIGNER_RESERVATION_FORBIDDEN',403);if(!forReady)return sealed(state,[],existing.record,false,readAt);if(existing.record.phase!=='ACTIVE')return fail()}
 if(owner.hub||owner.call?(owner.txHash!==undefined||!['PREPARED','AWAITING_SIGNATURE'].includes(owner.phase)):owner.phase!=='RESERVED:REQUESTED')return fail();const historyCount=state.entries.length+(state.unreserved?.length??0);if(historyCount>64)return fail('SIGNER_HISTORY_REVIEW_REQUIRED');
 // Recheck every historical proof, including RELEASED records. Each needs at most
 // 20 reads (10 exact-call, 13 replacement, 15 BUY expiry, 18 bridge mint).
 // Size the finite budget to the bounded history; retain the 25s/30s deadlines.
 const reader=bounded(read,Math.max(128,20*historyCount)),records:SignerReservation[]=[];
 for(const entry of state.entries){if(entry===existing)continue;const fields=await completionFields(entry,reader,expiryDeployment);if(entry.record.phase!=='RELEASED')records.push(readSignerReservation({...entry.record,phase:'RELEASED',revision:entry.record.revision+1,...fields}));else if(fields.completion){const old=entry.record.completion;if(!old||['hash','nonce','blockNumber','blockHash','receiptStatus'].some(k=>String((old as any)[k]).toLowerCase()!==String((fields.completion as any)[k]).toLowerCase()))return fail('SIGNER_HISTORY_CHANGED')}}
 for(const legacy of state.unreserved??[]){const loan=readSignerReservation({version:1,id:signerReservationId(legacy),accountId:legacy.accountId,chainId:legacy.chainId,principal:legacy.principal,purpose:legacy.purpose,bindingHash:legacy.bindingHash,...(legacy.bridge?.authRecoveryContext?{authRecoveryContext:legacy.bridge.authRecoveryContext}:{}),createdAt:readAt,revision:0,phase:'ACTIVE'}),fields=await completionFields({record:loan,owner:legacy},reader,expiryDeployment);records.push(readSignerReservation({...loan,phase:'RELEASED',revision:1,...fields}))}
 const record=existing?.record??readSignerReservation({version:1,id:signerReservationId(owner),accountId:owner.accountId,chainId:owner.chainId,principal:owner.principal,purpose:owner.purpose,bindingHash:owner.bindingHash,...(context?{authRecoveryContext:context}:{}),createdAt:Date.now(),revision:0,phase:'ACTIVE'});if(!existing)records.push(record);return sealed(state,records,record,!existing,readAt,forReady);
}
export async function prepareSignerRelease(state:SignerState,id:string,read:ServerBridgeRead,expiryDeployment?:SignerExpiryDeployment):Promise<PreparedSignerMutation>{const readAt=Date.now(),entry=state.entries.find(e=>e.record.id===id);if(!entry)return fail('SIGNER_RESERVATION_NOT_FOUND',404);if(entry.record.phase==='RELEASED')return sealed(state,[],entry.record,false,readAt);const fields=await completionFields(entry,bounded(read),expiryDeployment),record=readSignerReservation({...entry.record,phase:'RELEASED',revision:entry.record.revision+1,...fields});return sealed(state,[record],record,false,readAt)}
