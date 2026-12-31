import { ethers } from 'ethers';
import { z } from 'zod';
import { BridgeTransferError, type BridgeTransferRecord, type BridgeTransferScope } from '../domain/bridgeTransfer';
import { destinationOf, mintAddress, serverBridgeRoutes, serverCctp, serverBridgeAbi, forwardingHook, type ServerBridgeRead } from '../domain/bridgeReceipt';
import { bridgeRequestInput, prepareServerBridgeRequest } from '../domain/bridgeRequest';

type Source = BridgeTransferScope['source'];
const bad = (code: string): never => { throw new BridgeTransferError(code); };
const uint = (x: string) => /^0x[0-9a-f]{1,64}$/i.test(x) ? BigInt(x) : bad('BRIDGE_READ_UNAVAILABLE');
export async function sourceBalance(source:Source,address:string,read:ServerBridgeRead) {
  const block=await read<{number:string}>(source,'eth_getBlockByNumber',['latest',false]);
  uint(block.number);
  const token=serverBridgeRoutes[source].usdc;
  const call=(method:string,args:string[])=>read<string>(source,'eth_call',[{to:token,data:serverBridgeAbi.encodeFunctionData(method,args)},block.number]);
  const [native,usdc,allowance]=await Promise.all([read<string>(source,'eth_getBalance',[address,block.number]),call('balanceOf',[address]),call('allowance',[address,serverCctp.tokenMessenger])]);
  if(usdc.length!==66||allowance.length!==66)return bad('BRIDGE_READ_UNAVAILABLE');
  return {native:uint(native).toString(),usdc:uint(usdc).toString(),allowance:uint(allowance).toString()};
}
const rate=z.number().int().safe().positive().max(9999999);
export function standardFees(data:unknown){
  // Only standard finality with a zero protocol charge is covered by this quote.
  const rows=z.array(z.object({finalityThreshold:z.number(),minimumFee:z.number(),forwardFee:z.object({med:rate,high:rate})})).max(8).parse(data);
  const standard=rows.filter(x=>x.finalityThreshold===2000);
  if(standard.length!==1||standard[0].minimumFee!==0||standard[0].forwardFee.high<standard[0].forwardFee.med)return bad('BRIDGE_FORWARD_FEE_UNAVAILABLE');
  return standard[0].forwardFee;
}
export function fastFees(data:unknown,amount:string,allowance:number){
  const rows=z.array(z.object({finalityThreshold:z.number(),minimumFee:z.number().min(0).max(10000),forwardFee:z.object({med:rate,high:rate})})).max(8).parse(data);
  const fast=rows.filter(x=>x.finalityThreshold===1000);
  if(fast.length!==1||!Number.isFinite(allowance)||allowance<=0||BigInt(amount)>BigInt(Math.floor(allowance*1e6)))return bad('BRIDGE_FAST_UNAVAILABLE');
  const {minimumFee,forwardFee}=fast[0];
  // Circle returns fractional basis points. Round up to the next USDC subunit.
  const protocol=(BigInt(amount)*BigInt(Math.ceil(minimumFee*1e6))+9999999999n)/10000000000n;
  const med=Number(protocol)+forwardFee.med,high=Number((protocol*120n+99n)/100n)+forwardFee.high;
  if(high<med||high>9999999||BigInt(high)>=BigInt(amount))return bad('BRIDGE_FAST_UNAVAILABLE');
  return {med,high};
}
export async function forwardFees(source:Source,destination:Source='Arc_Testnet',fastAmount?:string){
  if(source===destination)return bad('BRIDGE_ROUTE_INVALID');
  try {
    const response=await fetch('https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/'+serverBridgeRoutes[source].domain+'/'+serverBridgeRoutes[destination].domain+'?forward=true',{redirect:'error',signal:AbortSignal.timeout(7000)});
    if(!response.ok)throw Error();
    const rows=await response.json();
    if(!fastAmount)return standardFees(rows);
    if(source==='Arc_Testnet')return bad('BRIDGE_FAST_UNAVAILABLE');
    const pool=await fetch('https://iris-api-sandbox.circle.com/v2/fastBurn/USDC/allowance',{redirect:'error',signal:AbortSignal.timeout(6000)});
    if(!pool.ok)return bad('BRIDGE_FAST_UNAVAILABLE');
    return fastFees(rows,fastAmount,(await pool.json() as {allowance:number}).allowance);
  } catch {return bad(fastAmount?'BRIDGE_FAST_UNAVAILABLE':'BRIDGE_FORWARD_FEE_UNAVAILABLE');}
}
export function forwardCall(s:BridgeTransferScope,kind:'approve'|'burn'){
  if(!s.forward)return bad('BRIDGE_TRANSFER_FORBIDDEN');
  const route=serverBridgeRoutes[s.source],messenger=serverCctp.tokenMessenger;
  const data=kind==='approve'
    ?serverBridgeAbi.encodeFunctionData('approve',[messenger,s.amountBaseUnits])
    :serverBridgeAbi.encodeFunctionData('depositForBurnWithHook',[s.amountBaseUnits,serverBridgeRoutes[destinationOf(s)].domain,ethers.zeroPadValue(mintAddress(s),32),route.usdc,ethers.ZeroHash,s.forward.fee,s.forward.fast?1000:2000,forwardingHook]);
  return {from:s.sender,to:(kind==='approve'?route.usdc:messenger).toLowerCase(),data,value:'0x0'};
}
// A fresh Circle challenge may only finish the outstanding approval. It never
// acquires another nonce, changes the ledger, or authorizes a burn.
export async function retryApprovalPlan(record:BridgeTransferRecord,read:ServerBridgeRead,review?:unknown){
  const s=record.scope,w=record.writes[0],chainId=serverBridgeRoutes[s.source].chainId;
  if(record.phase!=='RESERVED'||s.forward?.mode!=='email'||record.writes.length!==1||w.kind!=='approve'||
    w.state!=='REQUESTED'||w.hash||w.chainId!==chainId||!w.requestHash)return bad('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
  const call=forwardCall(s,'approve');
  if(ethers.keccak256(call.data)!==w.calldataHash)return bad('BRIDGE_REQUEST_INVALID');
  const nonce=()=>read<string>(s.source,'eth_getTransactionCount',[s.sender,'pending']);
  const [balance,pending,latest,estimate,price,head]=await Promise.all([
    sourceBalance(s.source,s.sender,read),nonce(),read<string>(s.source,'eth_getTransactionCount',[s.sender,'latest']),
    read<string>(s.source,'eth_estimateGas',[call]),read<string>(s.source,'eth_gasPrice',[]),
    read<{number:string}>(s.source,'eth_getBlockByNumber',['latest',false])
  ]);
  if(uint(head.number)<BigInt(w.afterBlock)||[pending,latest,await nonce()].some(x=>uint(x)!==BigInt(w.nonce))||
     BigInt(balance.allowance)>=BigInt(s.amountBaseUnits))return bad('BRIDGE_REQUEST_NONCE_CHANGED');
  if(BigInt(balance.usdc)<BigInt(s.amountBaseUnits))return bad('BRIDGE_REQUEST_TOKEN_BALANCE_LOW');
  const gas=(uint(estimate)*120n+99n)/100n,base=uint(price);
  const reviewed=review===undefined?null:bridgeRequestInput(review);
  const fee=reviewed?uint(reviewed.transaction.gasPrice??''):(base*115n+99n)/100n;
  if(!gas||!fee||fee<base||fee*gas>10n**16n||fee*gas>BigInt(balance.native))return bad('BRIDGE_REQUEST_GAS_CHANGED');
  const request=bridgeRequestInput({writeId:w.id,expectedRevision:record.revision,chainId,transaction:{
    ...call,chainId:ethers.toQuantity(chainId),nonce:ethers.toQuantity(BigInt(w.nonce)),gas:ethers.toQuantity(gas),gasPrice:ethers.toQuantity(fee)
  }});
  if(reviewed&&JSON.stringify(request)!==JSON.stringify(reviewed))return bad('BRIDGE_REQUEST_GAS_CHANGED');
  return {kind:'approve' as const,...request};
}
export async function previewForward(record:BridgeTransferRecord,read:ServerBridgeRead) {
  const s=record.scope;
  if(!s.forward||record.phase!=='RESERVED'||record.writes.some(w=>w.state==='REQUESTED'||w.kind==='burn'))return bad('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
  const [balances,fees]=await Promise.all([sourceBalance(s.source,s.sender,read),forwardFees(s.source,destinationOf(s),s.forward.fast?s.amountBaseUnits:undefined)]);
  if(Number(s.forward.fee)<fees.med)return bad('BRIDGE_FORWARD_FEE_CHANGED');
  const kind=BigInt(balances.allowance)>=BigInt(s.amountBaseUnits)?'burn':'approve';
  const chainId=serverBridgeRoutes[s.source].chainId;
  const input={writeId:crypto.randomUUID(),expectedRevision:record.revision,chainId,transaction:forwardCall(s,kind)};
  const plan=await prepareServerBridgeRequest(record,input,read);
  // Bind a price ceiling before the buyer reviews this exact transaction.
  const price=(BigInt(plan.transaction.gasPrice!)*115n+99n)/100n;
  if(price===0n||BigInt(plan.transaction.gas!)*price>BigInt(balances.native))return bad('BRIDGE_REQUEST_NATIVE_BALANCE_LOW');
  return {kind,...input,transaction:{...plan.transaction,gasPrice:ethers.toQuantity(price)}};
}
