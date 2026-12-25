import {strict as assert} from 'node:assert';
import express from 'express';
import {ethers} from 'ethers';
import {store} from '../src/db/store';
import {config} from '../src/config';
import {WalletFlowService} from '../src/services/walletFlowService';
import {SessionRegistry} from '../src/services/sessionService';
import {AuthService} from '../src/services/authService';
import {CircleWalletService} from '../src/services/circleWalletService';
import {createBridgeRouter} from '../src/routes/bridgeRoutes';
import {serverBridgeAbi as abi,type ServerBridgeRead} from '../src/domain/bridgeReceipt';
import {BridgeServerClient,serverBridgeMessage} from '../../frontend/src/services/bridgeServer';
import {validateForwardPlan,forwardReady,signedForward} from '../../frontend/src/services/bridgeForward';

async function main(){
 assert.ok(store.isIsolated);
 const original=config.arcChainId;config.arcChainId=5042002;
 const origin='https://testnet.groupdeal.tech',source='Base_Sepolia',signer=ethers.Wallet.createRandom(),sender=signer.address.toLowerCase(),recipient=ethers.Wallet.createRandom().address.toLowerCase();
 const actor=AuthService.createCircleSession(null,'circle-bridge-test',{walletId:'buyer-wallet',address:recipient,blockchain:'ARC-TESTNET'});
 const userToken='isolated-user-token-for-bridge-test',client=CircleWalletService as unknown as {client:any},old=client.client;
 let observed=false,nonce='0x1',available=false,created=0,raw='',count=0,ownership='',drips=0;
 client.client={
   getUserStatus:async(p:any)=>({data:{id:p.userToken===userToken?'circle-bridge-test':'foreign',status:'ENABLED'}}),
   listWallets:async(p:any)=>{assert.equal(p.blockchain,'EVM-TESTNET');return{data:{wallets:available?[{id:'source',address:sender,blockchain:'EVM-TESTNET',state:'LIVE',accountType:'EOA',userId:'circle-bridge-test'}]:[]}}},
   createWallet:async(p:any)=>{assert.deepEqual(p.blockchains,['EVM-TESTNET']);created++;return{data:{challengeId:'create'}}},
   requestTestnetTokens:async(p:any)=>{assert.equal(p.blockchain,'BASE-SEPOLIA');assert.equal(p.usdc,true);assert.equal(p.native,false);assert.equal(p.address.toLowerCase(),sender);drips++},
   signMessage:async(p:any)=>{assert.equal(p.walletId,'source');ownership=p.message;return{data:{challengeId:'proof'}}},
   signTransaction:async(p:any)=>{assert.equal(p.walletId,'source');assert.equal(p.rawTransaction,undefined);const {gas,...tx}=JSON.parse(p.transaction);
     raw=ethers.Transaction.from({...tx,gasLimit:gas,type:2}).unsignedSerialized;count++;return{data:{challengeId:'transaction'}}},
 };
 const read:ServerBridgeRead=async<T>(chain,method,args)=>{
   assert.equal(chain,source);
   if(method==='eth_getTransactionByHash'){
     if(!observed)return null as T;
     const tx=ethers.Transaction.from(raw);
     return {hash:args[0],from:sender,to:tx.to,input:tx.data,chainId:'0x14a34',nonce:'0x1',value:'0x0'} as T;
   }
   if(method==='eth_getBlockByNumber')return {number:'0x20',hash:ethers.id('head')} as T;
   if(method==='eth_call')return ethers.toBeHex(abi.parseTransaction({data:(args[0] as any).data})!.name==='balanceOf'?20000000:0,32) as T;
   return ({eth_getBalance:'0x10000000000000',eth_getTransactionCount:nonce,eth_gasPrice:'0x50',eth_estimateGas:'0x10000'} as any)[method] as T;
 };
 const app=express();app.use('/api/bridge',createBridgeRouter({database:store,origins:[origin],read}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const realFetch=globalThis.fetch;
 globalThis.fetch=async(url,opt)=>{assert.equal(url,'https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/6/26?forward=true');return Response.json([{minimumFee:0,finalityThreshold:2000,forwardFee:{med:90000,high:125000}}])};
 const transport:typeof fetch=(url,opt)=>realFetch('http://127.0.0.1:'+(server.address() as any).port+url,{...opt,headers:{...opt?.headers,Origin:origin}});
 try{
   const api=new BridgeServerClient(actor.token,actor.user.id,recipient,()=>{},transport,origin);
   assert.equal(await api.current(),null);assert.equal(api.forwarding,true);
   const info={recipient,source,userToken};
   await assert.rejects(api.request('/source-wallet',{...info,create:true,userToken:'foreign-test-credentials'}));
   assert.equal(created,0);
   assert.deepEqual(await api.request('/source-wallet',{...info,create:true}),{addresses:[],challengeId:'create'});
   available=true;
   assert.deepEqual(await api.request('/source-wallet',{...info,create:true}),{addresses:[sender]});assert.equal(created,1);
   await assert.rejects(api.request('/source-faucet',{...info,sender:recipient,asset:'USDC'}));
   await api.request('/source-faucet',{...info,sender,asset:'USDC'});assert.equal(drips,1);
   await assert.rejects(api.request('/source-faucet',{...info,sender,asset:'USDC'}));assert.equal(drips,1);
   const draft=await api.create(crypto.randomUUID(),{recipient,sender,source,amount:'1'},{mode:'email',fee:'125000'});
   assert.deepEqual(await api.request('/'+draft.id+'/source-proof',{userToken}),{challengeId:'proof'});assert.equal(ownership,serverBridgeMessage(draft));
   const record=await api.authorize(draft,await signer.signMessage(ownership));
   const plan=validateForwardPlan(record,await api.request('/'+record.id+'/preview',{}));assert.equal(plan.kind,'approve');
   const {kind,...request}=plan;
   await assert.rejects(api.request('/'+record.id+'/ready',request));
   await assert.rejects(api.request('/'+record.id+'/forward',{userToken,request:{...request,transaction:{...plan.transaction,to:recipient}}}));
   assert.equal(count,0);
   const result=await forwardReady(api,record,plan,userToken);assert.equal(result.challengeId,'transaction');
   assert.equal(count,1);
   const signed=await signer.signTransaction(ethers.Transaction.from(raw));
   assert.equal(signedForward(signed,plan).hash,ethers.keccak256(signed));
   await assert.rejects(forwardReady(api,record,plan,userToken));assert.equal(count,1);
   const pending=(await api.current())!;
   assert.equal(pending.writes[0].state,'REQUESTED');
   const path='/'+record.id+'/approval-retry';
   const again=validateForwardPlan(pending,await api.request(path,{}));
   assert.equal(again.writeId,plan.writeId);assert.deepEqual(again.transaction,plan.transaction);
   const {kind:approval,...retry}=again;
   await assert.rejects(api.request(path,{request:retry,userToken:'foreign-test-credentials'}));
   await assert.rejects(api.request(path,{userToken,request:{...retry,transaction:{...retry.transaction,nonce:'0x2'}}}));
   await assert.rejects(api.request(path,{userToken,request:{...retry,transaction:{...retry.transaction,data:'0x12'}}}));
   nonce='0x2';await assert.rejects(forwardReady(api,pending,again,userToken));assert.equal(count,1);
   nonce='0x1';const updated=await forwardReady(api,pending,again,userToken);
   assert.equal(count,2);assert.deepEqual(updated.record,pending);assert.equal(updated.challengeId,'transaction');
   assert.equal(signedForward(await signer.signTransaction(ethers.Transaction.from(raw)),again).hash,ethers.keccak256(signed));
   const flow=new WalletFlowService(store),proof=new SessionRegistry(store).authenticate(actor.token);
   const list=(query:object)=>flow.list(proof,query).operations;
   assert.deepEqual(list({}),[]);assert.deepEqual(list({principal:sender,includeBridge:'1'}),[]);
   const rows=list({principal:recipient,includeBridge:'1'});
   assert.equal(rows.length,1);assert.equal(rows[0].id,record.id);assert.equal((rows[0] as any).outcome,'APPROVING');
   assert.ok(!JSON.stringify(rows).includes('authRecoveryContext'));assert.ok(!JSON.stringify(rows).includes(sender));
   await assert.rejects(api.attach(pending,plan.writeId,ethers.keccak256(signed)));
   assert.deepEqual(await api.current(),pending);
   observed=true;
   await api.attach(pending,plan.writeId,ethers.keccak256(signed));
   await assert.rejects(api.request(path,{}));assert.equal(count,2);
   assert.equal(store.db.users[actor.user.id].activeWallet?.toLowerCase(),recipient);
   console.log('PASS authenticated email bridge HTTP: identity, source creation, faucet, source proof, gas review, one signed payload, reload and replay guard');
 }finally{globalThis.fetch=realFetch;client.client=old;server.close();config.arcChainId=original;}
}
main().catch(e=>{console.error(e);process.exitCode=1});
