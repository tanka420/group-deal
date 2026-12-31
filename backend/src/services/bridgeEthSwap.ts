import {ethers} from 'ethers';
import {z} from 'zod';
import {ETH_ABI,ETH_ROUTES,ethSwapCall,type EthNetwork,type EthPlan} from '../../../shared/arcWallet.mjs';
import {BridgeTransferError} from '../domain/bridgeTransfer';
import {serverBridgeAbi,serverBridgeRoutes} from '../domain/bridgeReceipt';

export const ethInput=z.object({
 network:z.enum(['Ethereum_Sepolia','Base_Sepolia','Arbitrum_Sepolia']),
 input:z.enum(['ETH','USDC']),amount:z.string().regex(/^[1-9][0-9]{0,35}$/),
 sender:z.string().regex(/^0x[0-9a-f]{40}$/).refine(a=>a!==ethers.ZeroAddress),
}).strict();
type Request=z.infer<typeof ethInput>;
const abi=new ethers.Interface([...ETH_ABI,
 'function quoteExactInputSingle((address,address,uint256,uint24,uint160)) returns(uint256,uint160,uint32,uint256)',
 'event Approval(address indexed owner,address indexed spender,uint256 amount)',
 'event Transfer(address indexed from,address indexed to,uint256 amount)',
 'event Withdrawal(address indexed src,uint256 amount)',
]);
const hashes={
 Ethereum_Sepolia:['0xe7f98ee73dfe6d5c96cbf8936920f496b1b82f24326d6a415b4144a2252271de','0xe4068c0e5f3f2d9980793dd4314d2222dca27d03fd999cb5dca580fd90ceea0e'],
 Base_Sepolia:['0x60e9352f5af4eee63b41456f85bf80c63044e98123ad599d41d87f2d068de0be','0x156c129c09f1c7abd7be44016fc679cd622ca2018484cee6806c213c1f8236b3'],
 Arbitrum_Sepolia:['0xb7f0bed5258473e73513f604660efed135a05124470796b6b9fec9ca12e22367','0xb906edfeaf29492e10fc571af73ce1baa5ae85accc925f8c5037808d6202ba0e'],
};
const bad=(code='BRIDGE_SWAP_INVALID'):never=>{throw new BridgeTransferError(code)};
const uint=(x:unknown)=>typeof x==='string'&&/^0x[0-9a-f]{1,64}$/i.test(x)?BigInt(x):bad();
export async function transport(network:EthNetwork){
 const {rpc,chainId}=serverBridgeRoutes[network];
 const signal=AbortSignal.timeout(18000);
 let id=0;
 async function read<T=string>(method:string,...params:unknown[]):Promise<T>{
  const seq=++id;
  const response=await fetch(rpc,{method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:seq,method,params})});
  if(!response.ok)return bad('BRIDGE_READ_UNAVAILABLE');
  const body=await response.text();
  if(body.length>2000000)return bad('BRIDGE_READ_UNAVAILABLE');
  const item=JSON.parse(body);
  if(item.id!==seq||item.jsonrpc!=='2.0'||item.error||item.result===undefined)return bad('BRIDGE_READ_UNAVAILABLE');
  return item.result;
 }
 if(uint(await read('eth_chainId'))!==BigInt(chainId))return bad();
 return read;
}
export async function ethPrice(p:Request){
 const {network,input,amount}=p,{router,quoter,weth}=ETH_ROUTES[network],{usdc}=serverBridgeRoutes[network];
 const read=await transport(network),block=await read('eth_blockNumber');
 await Promise.all([router,quoter].map(async (to,i)=>{
  if(ethers.keccak256(await read('eth_getCode',to,block))!==hashes[network][i])bad();
 }));
 const [a,b]=input==='ETH'?[weth,usdc]:[usdc,weth];
 const quote=async(fee:number,size:bigint)=>{
  const name='quoteExactInputSingle',data=abi.encodeFunctionData(name,[[a,b,size,fee,0]]);
  const result=await read('eth_call',{to:quoter,data},block);
  return BigInt(abi.decodeFunctionResult(name,result)[0]);
 };
 const size=BigInt(amount);
 if(size<10n)return bad('BRIDGE_SWAP_LIQUIDITY');
 const prices=await Promise.allSettled([100,500,3000,10000].map(async fee=>({fee,out:await quote(fee,size)})));
 const candidates=prices.flatMap(v=>v.status==='fulfilled'&&v.value.out>0n?[v.value]:[]).sort((x,y)=>x.out>y.out?-1:1);
 for(const {out,fee} of candidates){
  // Discard thin pools and partial fills with more than 10% size impact.
  const probe=await quote(fee,size/10n).catch(()=>0n);
  if(!probe||out*(size/10n)*10n<probe*size*9n)continue;
  return {fee,expected:String(out),minimum:String((out*99n+99n)/100n)};
 }
 return bad('BRIDGE_SWAP_LIQUIDITY');
}

export async function ethPlan(p:Request,prior?:EthPlan):Promise<EthPlan>{
 const {network,sender,input,amount}=p,{router}=ETH_ROUTES[network],{chainId,usdc}=serverBridgeRoutes[network];
 const price=prior??await ethPrice(p);
 const read=await transport(network),tag=await read('eth_blockNumber');
 const call=(name:string,args:string[])=>read('eth_call',{to:usdc,data:serverBridgeAbi.encodeFunctionData(name,args)},tag);
 const [native,nonce,pending,base,tokens,limit]=await Promise.all([
  read('eth_getBalance',sender,tag),read('eth_getTransactionCount',sender,tag),read('eth_getTransactionCount',sender,'pending'),
  read('eth_gasPrice'),call('balanceOf',[sender]),call('allowance',[sender,router])]);
 if(uint(nonce)!==uint(pending)||uint(nonce)>BigInt(Number.MAX_SAFE_INTEGER))return bad('BRIDGE_REQUEST_NONCE_CHANGED');
 if(input==='USDC'&&uint(tokens)<BigInt(amount))return bad('BRIDGE_REQUEST_TOKEN_BALANCE_LOW');
 const kind=input==='USDC'&&uint(limit)<BigInt(amount)?'approve' as const:'swap' as const;
 const expires=prior?.expires??Date.now()+60000,deadline=Math.floor(expires/1000)+180;
 const terms={network,sender,input,amount,kind,fee:price.fee,minimum:price.minimum,expected:price.expected,deadline};
 const tx={from:sender,...ethSwapCall(abi,usdc,terms)};
 const cap=prior?uint(prior.transaction.gasPrice):uint(base)*2n;
 if(uint(native)<=uint(tx.value)||!uint(base)||cap<uint(base))return bad('BRIDGE_REQUEST_NATIVE_BALANCE_LOW');
 const estimate=uint(await read('eth_estimateGas',tx)),gas=prior?uint(prior.transaction.gas):(estimate*13n+9n)/10n;
 if(!estimate||gas<estimate||gas*cap>10n**16n||uint(native)<uint(tx.value)+gas*cap)return bad('BRIDGE_REQUEST_GAS_CHANGED');
 const transaction={...tx,chainId:ethers.toQuantity(chainId),gas:ethers.toQuantity(gas),gasPrice:ethers.toQuantity(cap),nonce};
 const plan={...terms,id:prior?.id??crypto.randomUUID(),chainId,transaction,expires};
 if(Date.now()>=expires||prior&&JSON.stringify(plan)!==JSON.stringify(prior))return bad('BRIDGE_SWAP_EXPIRED');
 return plan;
}

// This read never authorizes a bridge or releases a signer. CCTP checks balances independently.
export async function ethReceipt(p:Request,hash:string){
 const {network,sender,input,amount}=p,{router,weth}=ETH_ROUTES[network],{chainId,usdc}=serverBridgeRoutes[network];
 const read=await transport(network);
 const [tx,r]=await Promise.all([read<any>('eth_getTransactionByHash',hash),read<any>('eth_getTransactionReceipt',hash)]);
 if(!tx||!r)return {state:'pending'};
 const same=(a:string,b:string)=>a?.toLowerCase()===b.toLowerCase();
 if(!same(tx.from,sender)||!same(r.from,sender)||!same(tx.to,r.to)||!same(tx.hash,hash)||!same(r.transactionHash,hash)||
    tx.blockHash!==r.blockHash||tx.blockNumber!==r.blockNumber||uint(tx.chainId)!==BigInt(chainId))return bad();
 const approval=same(tx.to,usdc);
 let minimum=0n;
 if(approval){
  if(input!=='USDC'||uint(tx.value)||tx.input!==abi.encodeFunctionData('approve',[router,amount]))return bad();
 }else{
  const [deadline,calls]=abi.decodeFunctionData('multicall',tx.input);
  const [params]=abi.decodeFunctionData('exactInputSingle',calls[0]);
  minimum=BigInt(params[5]);
  const expected=ethSwapCall(abi,usdc,{...p,kind:'swap',fee:Number(params[2]),deadline:Number(deadline),
   expected:String(minimum*100n/99n),minimum:String(minimum)});
  if(!same(tx.to,router)||tx.input!==expected.data||uint(tx.value)!==uint(expected.value))return bad();
 }
 const [block,head]=await Promise.all([read<any>('eth_getBlockByNumber',r.blockNumber,false),read('eth_blockNumber')]);
 if(!block||!ethers.isHexString(r.blockHash,32)||block.hash!==r.blockHash||uint(head)<uint(r.blockNumber)+2n)return {state:'pending'};
 if(uint(r.status)===0n)return {state:'reverted'};
 if(uint(r.status)!==1n||!Array.isArray(r.logs)||r.logs.length>1000)return bad();
 const events=r.logs.flatMap((log:any)=>{
  if(log.removed||log.blockHash!==r.blockHash||!same(log.transactionHash,hash))return [];
  try{const e=abi.parseLog(log);return e?[{name:e.name,args:e.args,token:log.address.toLowerCase()}]:[]}catch{return []}
 });
 const matches=events.filter((e:any)=>approval?
  e.token===usdc.toLowerCase()&&e.name==='Approval'&&same(e.args[0],sender)&&same(e.args[1],router)&&e.args[2]===BigInt(amount):
  input==='ETH'?e.token===usdc.toLowerCase()&&e.name==='Transfer'&&same(e.args[1],sender)&&e.args[2]>=minimum:
  e.token===weth&&e.name==='Withdrawal'&&same(e.args[0],router)&&e.args[1]>=minimum);
 if(matches.length!==1)return bad();
 return approval?{state:'approved'}:{state:'swapped',received:String(matches[0].args[input==='ETH'?2:1])};
}
