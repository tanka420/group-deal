import {ethers} from 'ethers';
import {bridgeSources, type BridgeSource} from './paymentSafety';
import {CCTP_TOKEN_MESSENGER,BridgeSafetyError} from './bridgeRecovery';
import {BridgeServerClient,readServerBridgeRecord,type ServerBridgeRecord} from './bridgeServer';
import type {Eip1193Provider} from '../context/ExternalWalletContext';

const rpc:Record<BridgeSource,string>={
 Arc_Testnet:'https://rpc.testnet.arc.network',Base_Sepolia:'https://sepolia.base.org',Ethereum_Sepolia:'https://ethereum-sepolia-rpc.publicnode.com',Arbitrum_Sepolia:'https://sepolia-rollup.arbitrum.io/rpc'
};
const abi=new ethers.Interface([
 'function approve(address,uint256)',
 'function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)'
]);
const hook='0x636374702d666f72776172640000000000000000000000000000000000000000';
const reject=():never=>{throw new BridgeSafetyError('BRIDGE_SERVER_REQUEST_CHANGED')};
export type Plan={kind:'approve'|'burn';writeId:string;expectedRevision:number;chainId:number;transaction:{to:string;from:string;data:string;value:string;gas:string;gasPrice:string;nonce:string;chainId:string}};
export function validateForwardPlan(r:ServerBridgeRecord,value:unknown):Plan {
 const p=value as Plan,s=r.scope,route=bridgeSources[s.source],tx=p?.transaction;
 if(!s.forward||!tx||!['approve','burn'].includes(p.kind)||p.expectedRevision!==r.revision||p.chainId!==route.chainId||tx.chainId!==route.chainIdHex||
    !/^[0-9a-f-]{36}$/.test(p.writeId)||tx.from!==s.sender||tx.value!=='0x0'||Object.keys(tx).some(k=>!['to','from','data','gas','gasPrice','value','nonce','chainId'].includes(k)))return reject();
 for(const x of [tx.gas,tx.gasPrice,tx.nonce])if(typeof x!=='string'||!/^0x[0-9a-f]{1,16}$/.test(x))return reject();
 const cost=BigInt(tx.gas)*BigInt(tx.gasPrice);
 if(cost<=0n||cost>10n**16n||!Number.isSafeInteger(Number(tx.nonce)))return reject();
 const approve=p.kind==='approve',expected=approve?abi.encodeFunctionData('approve',[CCTP_TOKEN_MESSENGER,s.amountBaseUnits]):
  abi.encodeFunctionData('depositForBurnWithHook',[s.amountBaseUnits,({Ethereum_Sepolia:0,Base_Sepolia:6,Arbitrum_Sepolia:3,Arc_Testnet:26})[s.forward.destination??'Arc_Testnet'],ethers.zeroPadValue(s.forward.destination?s.sender:s.recipient,32),route.usdc,ethers.ZeroHash,s.forward.fee,s.forward.fast?1000:2000,hook]);
 if(tx.data!==expected||tx.to!==(approve?route.usdc:CCTP_TOKEN_MESSENGER).toLowerCase())return reject();
 return p;
}
export async function assertExternal(provider:Eip1193Provider,source:BridgeSource,sender:string,switchNetwork=false){
 const chain=bridgeSources[source].chainIdHex;
 if(switchNetwork&&await provider.request({method:'eth_chainId'})!==chain)await provider.request({method:'wallet_switchEthereumChain',params:[{chainId:chain}]});
 const accounts=await provider.request({method:'eth_accounts'});
 if(!Array.isArray(accounts)||accounts[0]?.toLowerCase()!==sender||await provider.request({method:'eth_chainId'})!==chain)throw new BridgeSafetyError('BRIDGE_SESSION_CHANGED');
}
export function signedForward(raw:string,plan:Pick<Plan,'chainId'|'transaction'>){
 const t=plan.transaction;
 const signed=ethers.Transaction.from(raw.startsWith('0x')?raw:'0x'+raw);
 const cap=BigInt(t.gasPrice);
 const expected=ethers.Transaction.from({type:2,chainId:plan.chainId,nonce:Number(t.nonce),gasLimit:BigInt(t.gas),
   maxFeePerGas:cap,maxPriorityFeePerGas:cap<1000000000n?cap:1000000000n,value:BigInt(t.value),to:t.to,data:t.data});
 if(signed.from?.toLowerCase()!==t.from||!signed.hash||signed.unsignedSerialized!==expected.unsignedSerialized)return reject();
 return {raw:signed.serialized,hash:signed.hash};
}
export async function broadcastSource(source:BridgeSource,tx:{raw:string;hash:string},current:()=>void){
 const call=async(method:string,params:string[])=>{
  current();
  const res=await fetch(rpc[source],{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(12000),redirect:'error',credentials:'omit'});
  const value=await res.json();
  if(!res.ok||value.error||value.id!==1||value.jsonrpc!=='2.0')return reject();
  return value.result;
 };
 if(await call('eth_chainId',[])!==bridgeSources[source].chainIdHex)return reject();
 if(await call('eth_sendRawTransaction',[tx.raw])!==tx.hash)return reject();
}
export async function forwardReady(api:BridgeServerClient,r:ServerBridgeRecord,plan:Plan,userToken?:string){
 const {kind,...request}=validateForwardPlan(r,plan);
 const pending=r.writes.find(w=>w.state==='REQUESTED');
 if(pending&&(!userToken||r.scope.forward?.mode!=='email'||r.writes.length!==1||kind!=='approve'||pending.kind!==kind||
    pending.id!==plan.writeId||pending.nonce!==BigInt(plan.transaction.nonce).toString()||pending.calldataHash!==ethers.keccak256(plan.transaction.data)))return reject();
 const result=await api.request('/'+r.id+(pending?'/approval-retry':'/forward'),{request,userToken}) as {record:unknown;challengeId?:string};
 const record=readServerBridgeRecord(result?.record,api.identity),write=record.writes[record.writes.length-1];
 if(record.id!==r.id||record.phase!=='RESERVED'||record.revision!==r.revision+(pending?0:1)||pending&&JSON.stringify(record)!==JSON.stringify(r)||record.sourceAuthorization?.messageHash!==r.sourceAuthorization?.messageHash||
    !write||write.id!==plan.writeId||write.state!=='REQUESTED'||write.kind!==kind||write.chainId!==plan.chainId||
    write.calldataHash!==ethers.keccak256(plan.transaction.data)||write.nonce!==BigInt(plan.transaction.nonce).toString()||
    (!!userToken!==!!result.challengeId))return reject();
 return {record,challengeId:result.challengeId};
}
