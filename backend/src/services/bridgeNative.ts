import {ethers} from 'ethers';
import {z} from 'zod';
import {nativeCall,NATIVE_DEPOSIT,type NativeNetwork,type NativePlan} from '../../../shared/arcWallet.mjs';
import {BridgeTransferError} from '../domain/bridgeTransfer';
import {serverBridgeRoutes} from '../domain/bridgeReceipt';
import {ethInput,transport} from './bridgeEthSwap';

const api='https://api.testnets.relay.link';
const codeHashes={
 Base_Sepolia:'0x6893ed34d4eae95694ad933f234144aee86a3adeba21e2bd27a974dc8c554787',
 Ethereum_Sepolia:'0x69ccff7f60f4a24f35f1db710ddfbda513eb9b706035f1841cba4e5ecce2e312',
};
const signature=z.string().regex(/^0x[0-9a-f]{64}$/);
const quantity=z.string().regex(/^[1-9][0-9]{0,35}$/);
const network=z.enum(['Ethereum_Sepolia','Base_Sepolia']);
export const nativeInput=ethInput.extend({input:z.literal('ETH'),network,destination:network}).strict();
export const nativeTracking=nativeInput.extend({requestId:signature,orderId:signature,hash:signature}).strict();
type Request=z.infer<typeof nativeInput>;
const invalid=():never=>{throw new BridgeTransferError('BRIDGE_NATIVE_INVALID')};
const rpcNumber=(n:unknown)=>typeof n==='string'&&/^0x[0-9a-f]{1,64}$/i.test(n)?BigInt(n):invalid();
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b;

async function responseJson(response:Response){
 const stream=response.body?.getReader();
 if(!stream)return invalid();
 const chunks:Buffer[]=[];
 let size=0;
 try{
  for(;;){
   const {value,done}=await stream.read();
   if(done)break;
   if((size+=value.length)>131072)return invalid();
   chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }finally{await stream.cancel().catch(()=>{});stream.releaseLock()}
}

export function readRelayQuote(p:Request,q:any,v3=false){
 const source=serverBridgeRoutes[p.network].chainId,dest=serverBridgeRoutes[p.destination].chainId;
 const step=q?.steps?.[0],item=v3?step:step?.items?.[0],tx=item?.data,d=q?.details;
 // v3 moves data and status onto the step. Do not accept ambiguous or mixed formats.
 if(v3){
  if(step?.items!==undefined||step?.requestId!==undefined||step?.check?.method!=='GET'||
     step.check.endpoint!=='/intents/status/v3?requestId='+q?.requestId)return invalid();
 }else if(step?.requestId!==q?.requestId||!Array.isArray(step?.items)||step.items.length!==1||step.data!==undefined)return invalid();
 const native=(entry:any,id:number)=>entry?.currency?.chainId===id&&entry.currency.address===ethers.ZeroAddress&&
   entry.currency.symbol==='ETH'&&entry.currency.decimals===18;
 if(p.network===p.destination||!signature.safeParse(q?.requestId).success||!Array.isArray(q.steps)||q.steps.length!==1||
    step?.id!=='deposit'||step.kind!=='transaction'||step.depositAddress||item?.status!=='incomplete'||!tx||
    !same(d?.sender,p.sender)||!same(d?.recipient,p.sender)||!native(d.currencyIn,source)||!native(d.currencyOut,dest)||
    !native(d.refundCurrency,source)||!native(d.route?.origin?.outputCurrency,source)||!native(d.route?.destination?.inputCurrency,dest)||
    d.currencyIn.amount!==p.amount||tx.value!==p.amount||tx.chainId!==source||!same(tx.from,p.sender)||!same(tx.to,NATIVE_DEPOSIT)||
    !/^0x49290c1c[0-9a-f]{128}$/.test(tx.data)||!quantity.safeParse(d.currencyOut.amount).success||
    !quantity.safeParse(d.currencyOut.minimumAmount).success)return invalid();
 const orderId='0x'+tx.data.slice(-64),call=nativeCall({...p,orderId});
 const expected:string=d.currencyOut.amount,minimum:string=d.currencyOut.minimumAmount;
 if(call.data!==tx.data||BigInt(expected)>BigInt(p.amount)||BigInt(minimum)>BigInt(expected)||
    BigInt(minimum)<BigInt(expected)*99n/100n)return invalid();
 return {...p,orderId,requestId:String(q.requestId),expected,minimum};
}

export async function nativeQuote(p:Request):Promise<NativePlan|null>{
 if(p.network===p.destination)return invalid();
 const key=process.env.RELAY_API_KEY?.trim();
 // Relay retires anonymous quotes on 2027-02-23. Status v3 needs no credentials.
 if(!key&&Date.now()>=Date.UTC(2027,1,23))return null;
 const expires=Date.now()+60000;
 const response=await fetch(api+(key?'/quote/v3':'/quote'),{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{'Content-Type':'application/json',...(key?{'x-api-key':key}:{})},
  body:JSON.stringify({user:p.sender,recipient:p.sender,originChainId:serverBridgeRoutes[p.network].chainId,
   destinationChainId:serverBridgeRoutes[p.destination].chainId,originCurrency:ethers.ZeroAddress,
   destinationCurrency:ethers.ZeroAddress,amount:p.amount,tradeType:'EXACT_INPUT',slippageTolerance:'100'}),
 }).catch(()=>null);
 if(!response)return null;
 if(!response.ok){await response.body?.cancel();return null}
 const quote=readRelayQuote(p,await responseJson(response),!!key);
 return buildNativePlan(quote,expires);
}

async function buildNativePlan(quote:ReturnType<typeof readRelayQuote>,expires:number,prior?:NativePlan):Promise<NativePlan>{
 const {network,sender,amount}=quote,chainId=serverBridgeRoutes[network].chainId;
 const read=await transport(network),tag=await read('eth_blockNumber');
 const tx={from:sender,...nativeCall(quote)};
 const [code,nonce,pending,price,balance]=await Promise.all([read('eth_getCode',tx.to,tag),
  read('eth_getTransactionCount',sender,tag),read('eth_getTransactionCount',sender,'pending'),
  read('eth_gasPrice'),read('eth_getBalance',sender,tag)]);
 if(ethers.keccak256(code)!==codeHashes[network])return invalid();
 if(rpcNumber(nonce)!==rpcNumber(pending)||rpcNumber(nonce)>BigInt(Number.MAX_SAFE_INTEGER)||prior&&nonce!==prior.transaction.nonce)
  throw new BridgeTransferError('BRIDGE_REQUEST_NONCE_CHANGED');
 const cap=prior?rpcNumber(prior.transaction.gasPrice):rpcNumber(price)*2n;
 if(!rpcNumber(price)||cap<rpcNumber(price))throw new BridgeTransferError('BRIDGE_REQUEST_GAS_CHANGED');
 if(rpcNumber(balance)<=BigInt(amount))throw new BridgeTransferError('BRIDGE_REQUEST_NATIVE_BALANCE_LOW');
 const estimate=rpcNumber(await read('eth_estimateGas',tx)),gas=prior?rpcNumber(prior.transaction.gas):(estimate*13n+9n)/10n;
 if(estimate<21000n||gas<estimate||gas>500000n||cap*gas>10n**16n)throw new BridgeTransferError('BRIDGE_REQUEST_GAS_CHANGED');
 if(rpcNumber(balance)<BigInt(amount)+cap*gas)throw new BridgeTransferError('BRIDGE_REQUEST_NATIVE_BALANCE_LOW');
 if(Date.now()>=expires)throw new BridgeTransferError('BRIDGE_SWAP_EXPIRED');
 const transaction={...tx,chainId:ethers.toQuantity(chainId),gas:ethers.toQuantity(gas),gasPrice:ethers.toQuantity(cap),nonce};
 if(prior&&JSON.stringify(transaction)!==JSON.stringify(prior.transaction))return invalid();
 return {...quote,kind:'native',id:prior?.id??crypto.randomUUID(),chainId,expires,transaction};
}
export const recheckNative=(plan:NativePlan)=>buildNativePlan(plan,plan.expires,plan);

async function confirmed(network:NativeNetwork,hash:string){
 const read=await transport(network);
 const r=await read<any>('eth_getTransactionReceipt',hash);
 if(!r)return null;
 if(!same(r.transactionHash,hash)||!ethers.isHexString(r.blockHash,32)||!['0x0','0x1'].includes(r.status))return invalid();
 const [block,head]=await Promise.all([read<any>('eth_getBlockByNumber',r.blockNumber,false),read('eth_blockNumber')]);
 if(!block||block.hash!==r.blockHash||rpcNumber(head)<rpcNumber(r.blockNumber)+2n)return null;
 return r;
}

// Relay status is informational only. It never releases CCTP or authorizes any wallet write.
export async function nativeStatus(p:z.infer<typeof nativeTracking>){
 const {network,destination,hash,sender,requestId}=p,call=nativeCall(p);
 const read=await transport(network);
 const tx=await read<any>('eth_getTransactionByHash',hash);
 if(!tx)return {state:'pending'};
 if(!same(tx.hash,hash)||!same(tx.from,sender)||!same(tx.to,call.to)||tx.input!==call.data||
    rpcNumber(tx.value)!==BigInt(p.amount)||rpcNumber(tx.chainId)!==BigInt(serverBridgeRoutes[network].chainId))return invalid();
 const receipt=await confirmed(network,hash);
 if(!receipt||receipt.blockHash!==tx.blockHash)return {state:'pending'};
 if(receipt.status==='0x0')return {state:'reverted'};
 const response=await fetch(api+'/intents/status/v3?requestId='+requestId,{redirect:'error',signal:AbortSignal.timeout(7500)});
 if(!response.ok)return {state:'forwarding'};
 const result=await responseJson(response);
 if(result?.status==='failure'&&result.refundFailReason)return {state:'review'};
 if(!['success','refund'].includes(result?.status))return {state:'forwarding'};
 if(!Array.isArray(result.inTxHashes)||!result.inTxHashes.some((x:unknown)=>same(x,hash))||
    result.originChainId!==serverBridgeRoutes[network].chainId||result.destinationChainId!==serverBridgeRoutes[destination].chainId)return invalid();
 const out=result.txHashes?.[0],refund=result.status==='refund';
 if(!signature.safeParse(out).success)return {state:'forwarding'};
 const settled=await confirmed(refund?network:destination,out);
 if(!settled||settled.status!=='0x1')return {state:'forwarding'};
 return {state:refund?'refund':'delivered',out};
}
