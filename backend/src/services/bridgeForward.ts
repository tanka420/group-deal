import { ethers } from 'ethers';
import { z } from 'zod';
import { BridgeTransferError, type BridgeTransferRecord, type BridgeTransferScope } from '../domain/bridgeTransfer';
import { serverBridgeRoutes, serverCctp, serverBridgeAbi, forwardingHook, type ServerBridgeRead } from '../domain/bridgeReceipt';
import { prepareServerBridgeRequest } from '../domain/bridgeRequest';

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
export async function forwardFees(source:Source){
  try {
    const response=await fetch('https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/'+serverBridgeRoutes[source].domain+'/26?forward=true',{redirect:'error',signal:AbortSignal.timeout(7000)});
    if(!response.ok)throw Error();
    return standardFees(await response.json());
  } catch {return bad('BRIDGE_FORWARD_FEE_UNAVAILABLE');}
}
export function forwardCall(s:BridgeTransferScope,kind:'approve'|'burn'){
  if(!s.forward)return bad('BRIDGE_TRANSFER_FORBIDDEN');
  const route=serverBridgeRoutes[s.source],messenger=serverCctp.tokenMessenger;
  const data=kind==='approve'
    ?serverBridgeAbi.encodeFunctionData('approve',[messenger,s.amountBaseUnits])
    :serverBridgeAbi.encodeFunctionData('depositForBurnWithHook',[s.amountBaseUnits,26,ethers.zeroPadValue(s.recipient,32),route.usdc,ethers.ZeroHash,s.forward.fee,2000,forwardingHook]);
  return {from:s.sender,to:(kind==='approve'?route.usdc:messenger).toLowerCase(),data,value:'0x0'};
}
export async function previewForward(record:BridgeTransferRecord,read:ServerBridgeRead) {
  const s=record.scope;
  if(!s.forward||record.phase!=='RESERVED'||record.writes.some(w=>w.state==='REQUESTED'||w.kind==='burn'))return bad('BRIDGE_TRANSFER_WRITE_UNRESOLVED');
  const [balances,fees]=await Promise.all([sourceBalance(s.source,s.sender,read),forwardFees(s.source)]);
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
