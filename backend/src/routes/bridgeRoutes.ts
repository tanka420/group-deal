import express,{Router} from 'express';
import {z} from 'zod';
import {ethers} from 'ethers';
import {circleWalletInput} from '../domain/circleWalletAuthority';
import {CircleAuthError} from '../domain/circleAuthentication';
import {CircleWalletService} from '../services/circleWalletService';
import {nativeInput,nativeTracking,nativeQuote,nativeStatus,recheckNative} from '../services/bridgeNative';
import type {NativePlan} from '../../../shared/arcWallet.mjs';
import {ethInput,ethPlan,ethPrice,ethReceipt} from '../services/bridgeEthSwap';
import {bridgeRequestInput} from '../domain/bridgeRequest';
import {forwardCall, forwardFees, previewForward, retryApprovalPlan, sourceBalance} from '../services/bridgeForward';
import {store,type TransactionalStore} from '../db/store';
import {config} from '../config';
import {publicRateLimit} from '../middleware/publicRateLimit';
import type {AuthenticatedRequest} from '../middleware/auth';
import {SessionRegistry,SessionError} from '../services/sessionService';
import {BridgeTransferRegistry} from '../services/bridgeTransferRegistry';
import {readServerBridgeRpc} from '../services/bridgeReadRpc';
import {BridgeTransferError,bridgeTransferOrigin,bridgeTransferScope} from '../domain/bridgeTransfer';
import type {ServerBridgeRead} from '../domain/bridgeReceipt';
import {SignerReservationError} from '../domain/signerReservation';
const defaults={requests:120,expensiveRequests:24,ipRequests:240,concurrentAccounts:8,reads:128,readWindowMs:25000};
type Limits=typeof defaults;
const empty=z.object({}).strict(),id=z.string().uuid(),hash=z.string().regex(/^0x[0-9a-f]{64}$/i).transform(v=>v.toLowerCase());
function invalid():never{throw new BridgeTransferError('BRIDGE_TRANSFER_INPUT_INVALID',400)}
function failure(res:express.Response,error:unknown){const e=error instanceof CircleAuthError||error instanceof BridgeTransferError||error instanceof SessionError||error instanceof SignerReservationError?error:undefined;if(e?.status===429)res.setHeader('Retry-After','60');res.status(e?.status??503).json({code:e?.code??'BRIDGE_TRANSFER_UNAVAILABLE'});}
/** One bounded transport per API action; no arbitrary URL or RPC method enters from the request. */
function boundedRead(read:ServerBridgeRead,limits:Limits):ServerBridgeRead{const started=Date.now();let count=0;return async<T>(chain:Parameters<ServerBridgeRead>[0],method:string,params:unknown[])=>{if(++count>limits.reads||Date.now()<started||Date.now()-started>limits.readWindowMs)throw new BridgeTransferError('BRIDGE_READ_BUDGET_EXHAUSTED',503);return await read<T>(chain,method,params);};}
export function createBridgeRouter(options:{database:TransactionalStore;origins:string[];read?:ServerBridgeRead;limits?:Partial<Limits>}){
 const router=Router(),origins=[...new Set(options.origins.map(bridgeTransferOrigin))],sessions=new SessionRegistry(options.database),limits={...defaults,...options.limits},read=options.read??readServerBridgeRpc;
 if(!origins.length||Object.values(limits).some(v=>!Number.isSafeInteger(v)||v<1))throw Error('Invalid bridge API configuration');
 const buckets=new Map<string,{count:number;expensive:number;expiresAt:number}>(),busy=new Set<string>();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');next();});
 router.use(publicRateLimit(limits.ipRequests));
 router.use((req:AuthenticatedRequest,res,next)=>{try{const auth=req.get('authorization');if(!auth||!/^Bearer [^\s]+$/.test(auth))throw new SessionError('AUTH_SESSION_INACTIVE',401);const proof=sessions.authenticate(auth.slice(7));req.sessionProof=proof;const origin=req.get('origin');if(origin!==undefined&&!origins.includes(origin)||req.method!=='GET'&&(!origin||!origins.includes(origin)))throw new BridgeTransferError('BRIDGE_TRANSFER_ORIGIN_INVALID',403);if(config.publicAppUrl==='https://testnet.groupdeal.tech'&&req.method!=='GET'&&origin!==config.publicAppUrl&&(/^(?:\/source-|\/forward-fees|\/history|\/[^/]+\/(?:source-proof|forward|approval-retry|preview)$)/.test(req.path)))throw new BridgeTransferError('BRIDGE_TRANSFER_ORIGIN_INVALID',403);
 const now=Date.now();let b=buckets.get(proof.account.id);if(!b||b.expiresAt<=now){for(const [k,v]of buckets)if(v.expiresAt<=now)buckets.delete(k);if(buckets.size>=2048&&!b)throw new BridgeTransferError('BRIDGE_RATE_LIMITED',429);b={count:0,expensive:0,expiresAt:now+60000};buckets.set(proof.account.id,b);}if(++b.count>limits.requests)throw new BridgeTransferError('BRIDGE_RATE_LIMITED',429);next();}catch(e){failure(res,e);}});
 router.use(express.json({limit:'24kb',strict:true}));
 const registry=(req:AuthenticatedRequest)=>new BridgeTransferRegistry(options.database,req.get('origin')??origins[0]);
 const strict=(req:AuthenticatedRequest)=>{if(Object.keys(req.query).length)invalid();};
 const owned=(req:AuthenticatedRequest)=>{strict(req);const record=registry(req).get(req.sessionProof!,id.parse(req.params.id));if(!record)throw new BridgeTransferError('BRIDGE_TRANSFER_NOT_FOUND',404);if(req.method!=='GET'&&record.origin!==req.get('origin'))throw new BridgeTransferError('BRIDGE_TRANSFER_ORIGIN_INVALID',403);return record;};
 async function execute(req:AuthenticatedRequest,res:express.Response,expensive:boolean,work:(registry:BridgeTransferRegistry,read:ServerBridgeRead)=>unknown,status=200){const actor=req.sessionProof!.account.id;let held=false;try{strict(req);if(expensive){const b=buckets.get(actor)!;if(++b.expensive>limits.expensiveRequests)throw new BridgeTransferError('BRIDGE_RATE_LIMITED',429);if(busy.has(actor)||busy.size>=limits.concurrentAccounts)throw new BridgeTransferError('BRIDGE_TRANSFER_BUSY',429);busy.add(actor);held=true;}const result=await work(registry(req),boundedRead(read,limits));res.status(status).json(result);}catch(e){failure(res,e instanceof z.ZodError?new BridgeTransferError('BRIDGE_TRANSFER_INPUT_INVALID',400):e);}finally{if(held)busy.delete(actor);}}
 const network=z.enum(['Ethereum_Sepolia','Base_Sepolia','Arbitrum_Sepolia','Arc_Testnet']);
 const wallet=z.string().regex(/^0x[0-9a-f]{40}$/).refine(v=>v!==ethers.ZeroAddress);
 const testnet=()=>{if(config.arcChainId!==5042002)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403)};
 // Quotes are server-created, session-bound and consumed once. Never accept calldata from the client.
 const swaps=new Map<string,{session:string;plan:NativePlan|Awaited<ReturnType<typeof ethPlan>>}>();
 router.post('/source-swap-price',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();return ethPrice(ethInput.parse(req.body));
 }));
 router.post('/source-native-plan',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();const p=nativeInput.parse(req.body);
   for(const [key,row] of swaps)if(row.plan.expires<=Date.now())swaps.delete(key);
   if(swaps.size>=1024)throw new BridgeTransferError('BRIDGE_RATE_LIMITED',429);
   const plan=await nativeQuote(p);
   if(!plan)return {available:false};
   swaps.set(plan.id,{session:req.sessionProof!.key,plan});
   return {available:true,plan};
 }));
 router.post('/source-native-status',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();return nativeStatus(nativeTracking.parse(req.body));
 }));
 router.post('/source-swap-plan',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();const p=ethInput.parse(req.body);
   for(const [key,row] of swaps)if(row.plan.expires<=Date.now())swaps.delete(key);
   if(swaps.size>=1024)throw new BridgeTransferError('BRIDGE_RATE_LIMITED',429);
   const plan=await ethPlan(p);
   swaps.set(plan.id,{session:req.sessionProof!.key,plan});
   return plan;
 }));
 router.post('/source-swap-ready',(req:AuthenticatedRequest,res)=>execute(req,res,true,async registry=>{
   testnet();
   const p=z.object({id,recipient:wallet,userToken:circleWalletInput.shape.userToken.optional()}).strict().parse(req.body);
   const proof=req.sessionProof!,row=swaps.get(p.id);
   if(!row||row.session!==proof.key||row.plan.expires<=Date.now())throw new BridgeTransferError('BRIDGE_SWAP_EXPIRED');
   swaps.delete(p.id);
   const circle=p.userToken?await CircleWalletService.bridgeWallet(proof,p.userToken,row.plan.network,p.recipient):null;
   const plan=row.plan.kind==='native'?await recheckNative(row.plan):await ethPlan(row.plan,row.plan);
   if(proof.account.activeWallet?.toLowerCase()!==p.recipient||registry.current(proof,p.recipient)?.phase==='RESERVED')throw new BridgeTransferError('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
   if(!circle)return {id:plan.id};
   if(!circle.signEthSwap||!circle.addresses.includes(plan.sender))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   return {id:plan.id,challengeId:await circle.signEthSwap(plan)};
 }));
 router.post('/source-swap-receipt',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();const {hash:tx,...p}=ethInput.extend({hash}).strict().parse(req.body);
   return ethReceipt(p,tx);
 }));
 router.post('/:id/progress',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(_,read)=>{
   testnet();empty.parse(req.body);const record=owned(req),w=record.writes.at(-1);
   if(!record.scope.forward||!w?.hash||w.kind==='mint')return invalid();
   const source=record.scope.source;
   const [receipt,head]=await Promise.all([read<{blockNumber:string}|null>(source,'eth_getTransactionReceipt',[w.hash]),
    read<{number:string}>(source,'eth_getBlockByNumber',['finalized',false])]);
   let relay:string|undefined;
   if(w.kind==='burn'&&record.scope.forward.fast&&receipt){
    const data=await read<{messages?:{status:string;forwardTxHash:string}[]}>(source,'cctp_attestation',[w.hash]).catch(()=>null);
    const msg=data?.messages?.length===1?data.messages[0]:null;
    if(msg?.status==='complete'&&hash.safeParse(msg.forwardTxHash).success)relay=msg.forwardTxHash;
   }
   return {hash:w.hash,block:receipt?.blockNumber??null,finalized:head.number,relay};
 }));
 router.post('/source-wallet',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();
   const p=circleWalletInput.extend({source:network,recipient:wallet,create:z.boolean()}).strict().parse(req.body);
   const x=await CircleWalletService.bridgeWallet(req.sessionProof!,p.userToken,p.source,p.recipient,p.create);
   return {addresses:x.addresses,challengeId:x.challengeId};
 }));
 const drips=new Map<string,number>();
 router.post('/source-faucet',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();
   const p=circleWalletInput.extend({source:network,recipient:wallet,sender:wallet,asset:z.enum(['USDC','ETH'])}).strict().parse(req.body);
   const actor=req.sessionProof!.account.id,now=Date.now();
   for(const [k,deadline] of drips)if(deadline<=now)drips.delete(k);
   const key=actor+':'+p.asset;
   if(drips.size>=2048||drips.has(key))throw new BridgeTransferError('FAUCET_RATE_LIMIT',429);
   const circle=await CircleWalletService.bridgeWallet(req.sessionProof!,p.userToken,p.source,p.recipient);
   if(!circle.fund||!circle.addresses.includes(p.sender))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   drips.set(key,now+600000);
   await circle.fund(p.sender,p.asset==='ETH');
   return {status:'REQUESTED',recipient:p.sender,asset:p.asset};
 },202));
 router.post('/source-balance',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(_,read)=>{
   testnet();
   const p=z.object({source:network,sender:wallet}).strict().parse(req.body);
   return sourceBalance(p.source,p.sender,read);
 }));
 router.post('/forward-fees',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();const p=z.object({source:network,destination:network.optional(),fastAmount:z.string().regex(/^[1-9][0-9]{0,77}$/).optional()}).strict().parse(req.body);return forwardFees(p.source,p.destination,p.fastAmount);
 }));
 router.post('/:id/source-proof',(req:AuthenticatedRequest,res)=>execute(req,res,true,async()=>{
   testnet();const record=owned(req),p=circleWalletInput.parse(req.body);
   const circle=await CircleWalletService.bridgeWallet(req.sessionProof!,p.userToken,record.scope.source,record.scope.recipient);
   if(!circle.prove)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   return {challengeId:await circle.prove(record)};
 }));
 router.post('/:id/approval-retry',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{
   testnet();
   const record=owned(req),proof=req.sessionProof!,s=record.scope;
   r.assertPendingApproval(proof,record);
   const body=z.union([empty,z.object({request:z.object({}).passthrough(),userToken:circleWalletInput.shape.userToken}).strict()]).parse(req.body);
   if(!('request' in body))return retryApprovalPlan(record,read);
   const circle=await CircleWalletService.bridgeWallet(proof,body.userToken,s.source,s.recipient);
   if(!circle.sign||!circle.addresses.includes(s.sender))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   const plan=await retryApprovalPlan(record,read,body.request);
   r.assertPendingApproval(proof,record);
   const challengeId=await circle.sign(record,plan.transaction,true);
   r.assertPendingApproval(proof,record);
   return {record,challengeId};
 }));
 router.post('/:id/preview',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(_,read)=>{
   testnet();empty.parse(req.body);return previewForward(owned(req),read);
 }));
 router.post('/:id/forward',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{
   testnet();
   const record=owned(req),s=record.scope;
   if(!s.forward)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   const p=z.object({request:z.unknown(),userToken:circleWalletInput.shape.userToken.optional()}).strict().parse(req.body);
   const input=bridgeRequestInput(p.request),tx=input.transaction;
   if(!tx.gas||!tx.gasPrice||!tx.nonce||tx.value!=='0x0'||input.mintRecovery||tx.type||tx.accessList||
     BigInt(tx.gas)*BigInt(tx.gasPrice)>10n**16n)invalid();
   const kind=tx.data===forwardCall(s,'approve').data?'approve':'burn';
   if(tx.data!==forwardCall(s,kind).data||tx.to!==forwardCall(s,kind).to)invalid();
   const circle=s.forward.mode==='email'?await CircleWalletService.bridgeWallet(req.sessionProof!,circleWalletInput.shape.userToken.parse(p.userToken),s.source,s.recipient):null;
   if(circle&&(!circle.sign||!circle.addresses.includes(s.sender)))throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   const fees=await forwardFees(s.source,s.forward.destination,s.forward.fast?s.amountBaseUnits:undefined);
   if(Number(s.forward.fee)<fees.med||Number(s.forward.fee)>fees.high*2)throw new BridgeTransferError('BRIDGE_FORWARD_FEE_CHANGED');
   const result=await r.ready(req.sessionProof!,record.id,input,read);
   if(!result.dispatchAllowed||!result.transaction)throw new BridgeTransferError('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
   const challengeId=circle?await circle.sign!(result.record,result.transaction):undefined;
   return {record:result.record,challengeId};
 }));
 router.get('/current',(req:AuthenticatedRequest,res)=>{try{const query=z.object({recipient:z.string().regex(/^0x[0-9a-f]{40}$/)}).strict().parse(req.query);if(config.arcChainId===5042002)res.setHeader('X-GroupDeal-Forwarding','1');const record=registry(req).current(req.sessionProof!,query.recipient);
 if(record&&record.authRecoveryContext!==req.sessionProof!.claims.authRecoveryContext)res.setHeader('X-GroupDeal-Bridge-Renew','1');
 res.json({record});}catch(e){failure(res,e instanceof z.ZodError?new BridgeTransferError('BRIDGE_TRANSFER_INPUT_INVALID',400):e);}});
 router.post('/history',(req:AuthenticatedRequest,res)=>execute(req,res,false,()=>{
   const {recipient}=z.object({recipient:wallet}).strict().parse(req.body);
   const actor=req.sessionProof!.account;
   if(actor.activeWallet?.toLowerCase()!==recipient)throw new BridgeTransferError('BRIDGE_TRANSFER_FORBIDDEN',403);
   const records=Object.values(options.database.db.bridgeTransfers??{}).filter(r=>r.accountId===actor.id&&r.scope.recipient===recipient&&r.phase==='CLOSED'&&r.writes.length>0)
    .sort((a,b)=>b.createdAt-a.createdAt).slice(0,8).map(r=>({id:r.id,source:r.scope.source,amount:r.scope.amountBaseUnits,at:r.createdAt,outcome:r.completion?.outcome,
      burn:r.writes.find(w=>w.kind==='burn')?.hash,mint:r.completion?.forwarded?.hash??r.writes.filter(w=>w.kind==='mint').at(-1)?.hash}));
   return {records};
 }));
 router.get('/:id',(req:AuthenticatedRequest,res)=>execute(req,res,false,()=>{const record=owned(req);return{record,sourceMessage:registry(req).sourceMessage(record)};}));
 router.post('/',(req:AuthenticatedRequest,res)=>execute(req,res,false,r=>{const p=z.object({idempotencyKey:id,scope:z.unknown()}).strict().parse(req.body),record=r.create(req.sessionProof!,bridgeTransferScope(p.scope),p.idempotencyKey);return{record,sourceMessage:r.sourceMessage(record)};},201));
 router.post('/:id/authorize',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{const record=owned(req),p=z.object({signature:z.string().max(132)}).strict().parse(req.body);return{record:await r.authorizeFresh(req.sessionProof!,record.id,p.signature,read)};}));
 router.post('/:id/mint-recovery-challenge',(req:AuthenticatedRequest,res)=>execute(req,res,false,r=>{const record=owned(req);return{challenge:r.mintRecoveryChallenge(req.sessionProof!,record.id,req.body)};}));
 router.post('/:id/ready',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{const record=owned(req);if(record.scope.forward)invalid();return await r.ready(req.sessionProof!,record.id,req.body,read);}));
 router.post('/:id/writes/:writeId/hash',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{const record=owned(req),p=z.object({txHash:hash,expectedRevision:z.number().int().nonnegative().safe()}).strict().parse(req.body);return{record:await r.attachObserved(req.sessionProof!,record.id,id.parse(req.params.writeId),p.txHash,p.expectedRevision,read)};},202));
 router.post('/:id/inspect',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{const record=owned(req);empty.parse(req.body);return{inspection:await r.inspect(req.sessionProof!,record.id,read)};}));
 router.post('/:id/close',(req:AuthenticatedRequest,res)=>execute(req,res,true,async(r,read)=>{const record=owned(req),p=z.object({mode:z.enum(['complete','stop-before-burn'])}).strict().parse(req.body);return{record:await r.close(req.sessionProof!,record.id,p.mode,read)};}));
 router.use((error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{const p=error as {type?:unknown};if(p?.type==='entity.too.large')res.status(413).json({code:'BRIDGE_TRANSFER_INPUT_TOO_LARGE'});else if(p?.type==='entity.parse.failed')res.status(400).json({code:'BRIDGE_TRANSFER_INPUT_INVALID'});else failure(res,error);});
 return router;
}
export const bridgeRouter=createBridgeRouter({database:store,origins:[...config.allowedOrigins,...(config.publicAppUrl?[new URL(config.publicAppUrl).origin]:[])]});
