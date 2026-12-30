import {ethers} from 'ethers';
import {ARC_DEX_ROUTER,ARC_DEX_SWAP_ABI,ARC_WALLET_CHAIN_ID,arcWalletToken,arcDexMinimum,arcDexArguments,type ArcWalletToken} from '../../../shared/arcWallet.mjs';
import {WalletFlowError,dexPools,dexPoolIndex,swapServiceRequest,walletErc20,type WalletIntent,type WalletSwapQuote} from '../domain/walletQuote';

// ArcSwap V2, Arc Testnet only. Addresses and runtime bytecode pinned to the
// verified Router02, factory and three pairs on testnet.arcscan.app.
export const dexFactory='0x7483847d46db2920dd64efa676cf72dcf765814f';
const routerHash='0x89d2a48fdd7c83e9d3ac29e55fe6dcb71884a41ce6c6649bb1d54e131ff4fe4f';
const factoryHash='0xbab145d02e7005f0d84c6c1639d39b799b0ea16df99ebbdaf5a14d9da820b4e0';
const pairHash='0x5b83bdbcc56b2e630f2807bbadd2b0c21619108066b92a58de081261089e9ce5';
const abi=new ethers.Interface([ARC_DEX_SWAP_ABI,'function getAmountsOut(uint256,address[]) view returns(uint256[])',
 'function getReserves() view returns(uint112,uint112,uint32)','function factory() view returns(address)','function getPair(address,address) view returns(address)']);
type Rpc={send:(method:string,params:unknown[])=>Promise<unknown>};
type Reserves=readonly [bigint,bigint];
const invalid=()=>new WalletFlowError('WALLET_SWAP_CONTRACT_UNAVAILABLE',503);
export function selectDexRoute(input:ArcWalletToken,output:ArcWalletToken,amount:bigint,reserves:Reserves[]){
 const via=dexPools.flatMap(([a,b])=>[a,b]).find(t=>t!==input&&t!==output)!;
 let best:{path:ArcWalletToken[];amounts:bigint[];out:bigint}|undefined;
 for(const path of [[input,output],[input,via,output]]){
  let out=amount;
  const amounts=[amount];
  for(let i=1;i<path.length;i++){
   const index=dexPoolIndex(path[i-1],path[i]),[a,b]=reserves[index];
   const [x,y]=dexPools[index][0]===path[i-1]?[a,b]:[b,a];
   const net=out*997n;
   // Reject a leg above 10% curve impact, independently of post-quote slippage.
   if(net*9n>x*1000n||x===0n||y===0n){out=0n;break;}
   out=net*y/(x*1000n+net);
   if(!out)break;
   amounts.push(out);
  }
  if(out>0n&&(!best||out>best.out))best={path,amounts,out};
 }
 if(!best)throw new WalletFlowError('WALLET_DEX_LIQUIDITY_LOW');
 return best;
}
async function checkCode(rpc:Rpc,tag:string,to:string,hash:string){
 const code=await rpc.send('eth_getCode',[to,tag]);
 if(typeof code!=='string'||!ethers.isHexString(code,true)||ethers.keccak256(code)!==hash)throw invalid();
}
export const checkDexRouter=(rpc:Rpc,tag:string)=>checkCode(rpc,tag,ARC_DEX_ROUTER,routerHash);

// The caller has checked chainId and selected a single block for balances and pricing.
export async function quoteArcDex(rpc:Rpc,tag:string,intent:Extract<WalletIntent,{kind:'SWAP'}>,principal:string):Promise<WalletSwapQuote>{
 const {amount,fromAddress,tokenInAddress}=swapServiceRequest(intent,principal);
 async function read(to:string,name:string,args:unknown[]=[]){
  const data=abi.encodeFunctionData(name,args),result=await rpc.send('eth_call',[{to,data},tag]);
  if(typeof result!=='string')throw invalid();
  return abi.decodeFunctionResult(name,result);
 }
 const pools=dexPools.map(async ([a,b,pair]):Promise<Reserves>=>{
  const [mapped,reserves]=await Promise.all([
   read(dexFactory,'getPair',[arcWalletToken(a).address,arcWalletToken(b).address]),
   read(pair,'getReserves'),checkCode(rpc,tag,pair,pairHash),
  ]);
  if(mapped[0].toLowerCase()!==pair)throw invalid();
  return [reserves[0],reserves[1]];
 });
 const [reserves,factory]=await Promise.all([Promise.all(pools),read(ARC_DEX_ROUTER,'factory'),checkDexRouter(rpc,tag),checkCode(rpc,tag,dexFactory,factoryHash)]);
 if(factory[0].toLowerCase()!==dexFactory)throw invalid();
 const {tokenIn,tokenOut,slippageBps}=intent;
 const {path,amounts,out}=selectDexRoute(tokenIn,tokenOut,BigInt(amount),reserves);
 const [onchain]=await read(ARC_DEX_ROUTER,'getAmountsOut',[amount,path.map(t=>arcWalletToken(t).address)]);
 if(onchain.length!==amounts.length||amounts.some((n,i)=>n!==onchain[i]))throw invalid();
 const requestedAt=Date.now(),deadline=Math.floor(requestedAt/1000)+300;
 const price={principal:fromAddress,tokenIn,tokenOut,amount,slippageBps,requestedAt,dexPath:path,estimatedOut:String(out),minimumOut:String(arcDexMinimum(out,slippageBps))};
 return {...price,chainId:ARC_WALLET_CHAIN_ID,deadline,expiresAt:requestedAt+60000,fees:[],gasFloor:path.length===2?'300000':'450000',
  approval:{kind:'APPROVE',to:tokenInAddress,data:walletErc20.encodeFunctionData('approve',[ARC_DEX_ROUTER,amount]),value:'0'},
  swap:{kind:'SWAP',to:ARC_DEX_ROUTER,data:abi.encodeFunctionData('swapExactTokensForTokens',arcDexArguments({...price,providerDeadline:deadline})),value:'0'}};
}
