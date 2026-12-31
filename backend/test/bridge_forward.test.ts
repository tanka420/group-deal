import assert from 'node:assert/strict';
import {ethers} from 'ethers';
import {bridgeFixture,operation,hashes} from '../../frontend/test/fixtures/bridge';
import {readRelayQuote} from '../src/services/bridgeNative';
import {nativeCall,ETH_ABI,ETH_ROUTES,ethSwapCall} from '../../shared/arcWallet.mjs';
import {standardFees,fastFees,forwardCall} from '../src/services/bridgeForward';
import {serverBridgeRoutes,serverCctp,serverBridgeAbi as abi,forwardingHook,inspectServerBridgeTransfer,verifyServerBridgeReceipt,classifyServerBridgeTransaction,type ServerBridgeRead} from '../src/domain/bridgeReceipt';
import {newBridgeTransfer,bridgeTransferMessage,authorizeBridgeSource,reserveBridgeTransferWrite,attachBridgeTransferHash,bridgeTransferScope} from '../src/domain/bridgeTransfer';
import {prepareBridgeClosure,isFreshClosedBridgeHistory} from '../src/domain/bridgeClosure';
import {readServerBridgeRecord,serverBridgeMessage} from '../../frontend/src/services/bridgeServer';
import {validateForwardPlan,signedForward} from '../../frontend/src/services/bridgeForward';
const log=(address:string,name:string,args:unknown[])=>({address,...abi.encodeEventLog(abi.getEvent(name)!,args),removed:false});
async function main(){
 {
  const signer=ethers.Wallet.createRandom(),sender=signer.address.toLowerCase(),amount='1000000000000000';
  const p={sender,amount,network:'Base_Sepolia' as const,destination:'Ethereum_Sepolia' as const,input:'ETH' as const};
  const currency=(chainId:number)=>({currency:{chainId,address:ethers.ZeroAddress,symbol:'ETH',decimals:18},amount});
  const requestId=ethers.id('request'),orderId=ethers.id('order'),call=nativeCall({...p,orderId});
  const tx={...call,from:sender,value:amount,chainId:84532};
  const q={requestId,steps:[{id:'deposit',kind:'transaction',requestId,items:[{status:'incomplete',data:tx}]}],
   details:{sender,recipient:sender,currencyIn:currency(84532),refundCurrency:currency(84532),
    currencyOut:{...currency(11155111),amount:'700000000000000',minimumAmount:'693000000000000'},
    route:{origin:{outputCurrency:currency(84532)},destination:{inputCurrency:currency(11155111)}}}};
  assert.equal(readRelayQuote(p,q).orderId,orderId);
  const step={id:'deposit',kind:'transaction',status:'incomplete',data:tx,
   check:{method:'GET',endpoint:'/intents/status/v3?requestId='+requestId}};
  const v3={...q,steps:[step]};
  assert.deepEqual(readRelayQuote(p,v3,true),readRelayQuote(p,q));
  assert.throws(()=>readRelayQuote(p,v3));
  assert.throws(()=>readRelayQuote(p,q,true));
  assert.throws(()=>readRelayQuote(p,{...q,steps:[{...step,items:[]}]},true));
  assert.throws(()=>readRelayQuote(p,{...q,requestId:orderId,steps:[step]},true));
  assert.throws(()=>readRelayQuote(p,{...q,steps:[{...step,data:{...tx,to:sender}}]},true));
  assert.throws(()=>readRelayQuote(p,{...q,details:{...q.details,recipient:ethers.ZeroAddress}}));
  assert.throws(()=>readRelayQuote(p,{...q,steps:[...q.steps,...q.steps]}));
  assert.throws(()=>readRelayQuote({...p,destination:'Base_Sepolia'},q));
  for(const change of [{to:sender},{data:tx.data+'00'},{value:'1'},{chainId:1},{from:ethers.ZeroAddress}]){
   const row=structuredClone(q);Object.assign(row.steps[0].items[0].data,change);
   assert.throws(()=>readRelayQuote(p,row));
  }
  const raw=await signer.signTransaction({type:2,nonce:0,chainId:84532,gasLimit:50000,maxFeePerGas:100n,maxPriorityFeePerGas:100n,...call});
  const plan={chainId:84532,transaction:{...call,from:sender,chainId:'0x14a34',nonce:'0x0',gas:'0xc350',gasPrice:'0x64'}};
  assert.equal(signedForward(raw,plan).hash,ethers.keccak256(raw));
  assert.throws(()=>signedForward(raw,{...plan,transaction:{...plan.transaction,value:'0x0'}}));
 }
 const standard={finalityThreshold:2000,minimumFee:0,forwardFee:{med:100000,high:125000}};
 assert.deepEqual(standardFees([standard]),standard.forwardFee);
 for(const rows of [[],[standard,standard],[{...standard,minimumFee:1}],[{...standard,forwardFee:{med:-1,high:12}}]])assert.throws(()=>standardFees(rows));
 const fastRow={...standard,minimumFee:0.325,finalityThreshold:1000};
 assert.deepEqual(fastFees([fastRow,standard],'100000000',150),{med:103250,high:128900});
 assert.throws(()=>fastFees([fastRow],'100000000',50));
 assert.throws(()=>fastFees([standard],'100000000',150));
 const dex=new ethers.Interface(ETH_ABI);
 for(const network of Object.keys(ETH_ROUTES) as (keyof typeof ETH_ROUTES)[]){
  const {usdc}=serverBridgeRoutes[network],sender=operation.sender;
  const q={network,fee:500,sender,input:'USDC' as const,amount:'1000000',minimum:'9900',expected:'10000',deadline:100000,kind:'swap' as const};
  const approval=ethSwapCall(dex,usdc,{...q,kind:'approve'});
  assert.equal(approval.data,dex.encodeFunctionData('approve',[ETH_ROUTES[network].router,q.amount]));
  assert.throws(()=>ethSwapCall(dex,usdc,{...q,minimum:'1'}));
  for(const input of ['ETH','USDC'] as const){
   const tx=ethSwapCall(dex,usdc,{...q,input});
   const [expiry,parts]=dex.decodeFunctionData('multicall',tx.data);
   assert.equal(expiry,100000n);assert.equal(parts.length,2);
   assert.equal(BigInt(tx.value),input==='ETH'?1000000n:0n);
   assert.equal(parts[1],input==='ETH'?dex.encodeFunctionData('refundETH',[]):dex.encodeFunctionData('unwrapWETH9',[9900,sender]));
  }
 }
 const networks=['Base_Sepolia','Ethereum_Sepolia','Arbitrum_Sepolia','Arc_Testnet'] as const;
 for(const source of networks)for(const destination of networks)for(const fast of [false,true]){
 if(source===destination||fast&&source==='Arc_Testnet')continue;
 const target=serverBridgeRoutes[destination];
 const signer=ethers.Wallet.createRandom(),sender=signer.address.toLowerCase(),op={...operation,sender,source},route=serverBridgeRoutes[source],receiver=destination==='Arc_Testnet'?op.recipient:sender,f=bridgeFixture({...op,recipient:receiver});
 const scope=bridgeTransferScope({source,sender,recipient:op.recipient,amountBaseUnits:'1250000',forward:{mode:'email',fee:'125000',...(fast?{fast:true}:{}),...(destination==='Arc_Testnet'?{swapTo:'EURC'}:{destination,swapTo:'ETH'})}});
 assert.throws(()=>bridgeTransferScope({...scope,amountBaseUnits:'125000'}));
 const origin='https://testnet.groupdeal.tech',identity={origin,actorId:'buyer',recipient:op.recipient};
 const draft=newBridgeTransfer(identity.actorId,scope,origin,crypto.randomUUID());
 assert.equal(serverBridgeMessage(readServerBridgeRecord(draft,identity)),bridgeTransferMessage(draft));
 const sig=await signer.signMessage(bridgeTransferMessage(draft));
 assert.throws(()=>authorizeBridgeSource({...draft,scope:{...scope,forward:{mode:'email',fee:'130000'}}},sig));
 let record=authorizeBridgeSource(draft,sig);
 const call=forwardCall(scope,'burn'),approval=forwardCall(scope,'approve');
 assert.equal(classifyServerBridgeTransaction(approval,route.chainId,scope),'approve');
 assert.equal(classifyServerBridgeTransaction(call,route.chainId,scope),'burn');
 for(const attack of [{...call,to:route.usdc},{...call,data:call.data.slice(0,-1)+'1'},{...call,value:'0x1'},forwardCall({...scope,forward:{mode:'email',fee:'125000',...(destination==='Arc_Testnet'?{destination:'Base_Sepolia'}:{})}},'burn'),forwardCall({...scope,forward:{mode:'email',fee:'125001'}},'burn')])assert.throws(()=>classifyServerBridgeTransaction(attack,route.chainId,scope));
 assert.throws(()=>classifyServerBridgeTransaction(call,route.chainId,{...scope,forward:undefined}));
 const transaction={...call,chainId:ethers.toQuantity(route.chainId),gas:'0x50000',gasPrice:'0x1234',nonce:'0x10'};
 const plan=validateForwardPlan(record,{writeId:crypto.randomUUID(),chainId:route.chainId,kind:'burn',transaction,expectedRevision:record.revision});
 const raw=await signer.signTransaction({type:2,nonce:16,chainId:route.chainId,gasLimit:transaction.gas,maxFeePerGas:transaction.gasPrice,maxPriorityFeePerGas:transaction.gasPrice,data:call.data,to:call.to});
 assert.equal(signedForward(raw,plan).hash,ethers.keccak256(raw));
 assert.throws(()=>signedForward(raw,{...plan,transaction:{...transaction,nonce:'0x11'}}));
 assert.throws(()=>validateForwardPlan(record,{...plan,transaction:{...transaction,data:approval.data}}));
 const encode=(msg:string,fee:number)=>msg.slice(0,18)+ethers.toBeHex(target.domain,4).slice(2)+msg.slice(26,2+248*2)+ethers.zeroPadValue(sender,32).slice(2)+ethers.toBeHex(125000,32).slice(2)+ethers.toBeHex(fee,32).slice(2)+'0'.repeat(64)+forwardingHook.slice(2);
 const threshold=(m:string)=>fast?m.slice(0,282)+'000003e8'+m.slice(290):m;
 const sent=threshold(encode(f.message,0)),attested=threshold(encode(f.attested,100000));
 assert.throws(()=>classifyServerBridgeTransaction(call,route.chainId,{...scope,forward:{...scope.forward!,fast:fast?undefined:true}}));
 const {burn,mint}=f.records,relayer='0x6666666666666666666666666666666666666666';
 burn.tx.input=call.data;burn.tx.to=burn.receipt.to=call.to;
 burn.receipt.logs=[log(serverCctp.messageTransmitter,'MessageSent',[sent])];
 mint.tx.from=mint.receipt.from=relayer;mint.chain=destination;mint.tx.chainId=ethers.toQuantity(target.chainId);
 mint.tx.input=abi.encodeFunctionData('receiveMessage',[attested,'0x'+'4'.repeat(130)]);
 const nonce='0x'+'7'.repeat(64);
 mint.receipt.logs=[log(serverCctp.messageTransmitter,'MessageReceived',[relayer,route.domain,nonce,ethers.zeroPadValue(serverCctp.tokenMessenger,32),2000,'0x'+attested.slice(298)]),log(target.usdc,'Transfer',[ethers.ZeroAddress,receiver,1150000])];
 let forwarded:string|undefined,used=1;
 const read:ServerBridgeRead=async<T>(chain,method,args)=>{
  if(method==='eth_getBlockByNumber')return (chain===destination?mint.block:burn.block) as T;
  if(method==='cctp_attestation')return {messages:[{status:'complete',eventNonce:nonce,message:attested,forwardTxHash:forwarded}]} as T;
  if(method==='eth_call')return ethers.toBeHex(used,32) as T;
  return f.read<T>(chain,method,args);
 };
 const write={id:plan.writeId,kind:'burn' as const,chainId:route.chainId,nonce:'16',afterBlock:'15',calldataHash:ethers.keccak256(call.data)};
 record=reserveBridgeTransferWrite(record,write,record.revision);
 record=attachBridgeTransferHash(record,write.id,hashes.burn,record.revision);
 const partial=await inspectServerBridgeTransfer(record,read);assert.equal(partial.state,'BURNED');
 assert.throws(()=>prepareBridgeClosure(record,'complete',partial));
 forwarded=hashes.mint;
 const checked=await inspectServerBridgeTransfer(record,read);
 assert.equal(checked.state,'MINTED');
 const closed=prepareBridgeClosure(record,'complete',checked);
 assert.equal(readServerBridgeRecord(closed,identity).completion?.forwarded?.hash,hashes.mint);
 assert.ok(isFreshClosedBridgeHistory(await inspectServerBridgeTransfer(closed,read),closed));
 used=0;await assert.rejects(inspectServerBridgeTransfer(record,read));used=1;
 mint.receipt.logs[1]=log(target.usdc,'Transfer',[ethers.ZeroAddress,receiver,1250000]);
 await assert.rejects(inspectServerBridgeTransfer(record,read));
 burn.receipt.logs=[log(serverCctp.messageTransmitter,'MessageSent',[sent.slice(0,-2)+'01'])];
 await assert.rejects(verifyServerBridgeReceipt(scope,'burn',hashes.burn,read));
 }
 console.log('PASS forwarding fees, all twelve directed routes, scoped proof, signed payload, attestation, relay receipt, fee and replay guards');
}
main().catch(e=>{console.error(e);process.exitCode=1});
