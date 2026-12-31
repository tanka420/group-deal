import {useEffect,useState} from 'react';
import {ethers} from 'ethers';
import {ETH_ABI,ETH_ROUTES,ethSwapCall,type EthNetwork,type EthPlan} from '../../../shared/arcWallet.mjs';
import {useAuth} from '../context/AuthContext';
import {useExternalWallet} from '../context/ExternalWalletContext';
import {bridgeSources} from '../services/paymentSafety';
import {assertExternal,broadcastSource,signedForward} from '../services/bridgeForward';
import {bridgeExplorer,BridgeSafetyError,isTxHash} from '../services/bridgeRecovery';
import type {BridgeServerClient} from '../services/bridgeServer';

type Props={
 network:EthNetwork;sender:string;recipient:string;email:boolean;en:boolean;busy:boolean;api:BridgeServerClient;
 delivery?:{id:string;amount:string};destination:string;fast:boolean;
 prompt:<T>(fn:()=>Promise<T>)=>Promise<T>;current:()=>void;run:(fn:()=>Promise<void>)=>Promise<void>;
 onUSDC:(value:string)=>void;
};
const abi=new ethers.Interface(ETH_ABI);
const invalid=():never=>{throw new BridgeSafetyError('BRIDGE_SWAP_INVALID')};
const amountString=(x:unknown):x is string=>typeof x==='string'&&/^[1-9][0-9]{0,76}$/.test(x);
function checkPlan(p:EthPlan,request:{network:EthNetwork;sender:string;amount:string;input:string}){
 const chain=bridgeSources[request.network],tx=p.transaction;
 if(p.network!==request.network||p.sender!==request.sender||p.input!==request.input||p.amount!==request.amount||
  p.chainId!==chain.chainId||!amountString(p.minimum)||!amountString(p.expected)||!Number.isSafeInteger(p.expires)||
  p.expires<=Date.now()||p.expires>Date.now()+90000||p.deadline!==Math.floor(p.expires/1000)+180||
  !/^[a-f0-9-]{36}$/.test(p.id)||!tx||tx.from!==request.sender||tx.chainId!==chain.chainIdHex||
  Object.keys(tx).some(k=>!['from','to','data','value','gas','gasPrice','chainId','nonce'].includes(k))||
  ![tx.nonce,tx.gas,tx.gasPrice].every(n=>/^0x[0-9a-f]{1,16}$/.test(n))||BigInt(tx.gas)<21000n||
  !BigInt(tx.gasPrice)||BigInt(tx.gas)*BigInt(tx.gasPrice)>10n**16n)return invalid();
 const call=ethSwapCall(abi,chain.usdc,p);
 if(tx.to!==call.to||tx.data!==call.data||tx.value!==call.value)return invalid();
 return p;
}

export function BridgeEthSwap({network,sender,recipient,email,en,busy,api,delivery,destination,fast,prompt,current,run,onUSDC}:Props){
 const text=(vi:string,eng:string)=>en?eng:vi;
 const {circleCredentials,executeCircleTransactionSignature,user}=useAuth(),external=useExternalWallet();
 const input=delivery?'USDC':'ETH',route=ETH_ROUTES[network],symbol=delivery?'ETH':'USDC';
 const format=(s:string)=>ethers.formatUnits(s,delivery?18:6);
 const storage=['gd_eth_v1',user?.id,recipient,sender,network,delivery?.id??'before'].join(':');
 const recover=()=>{try{
  const row=JSON.parse(localStorage.getItem(storage)??'null');
  return row&&isTxHash(row.hash)&&amountString(row.amount)&&(!delivery||row.amount===delivery.amount)?{hash:String(row.hash),amount:String(row.amount)}:null;
 }catch{return null}};
 const [pending,setPending]=useState(recover),[value,setValue]=useState(pending?ethers.formatUnits(pending.amount,delivery?6:18):delivery?ethers.formatUnits(delivery.amount,6):'0.001');
 const [review,setReview]=useState<EthPlan>(),[result,setResult]=useState(''),[status,setStatus]=useState(''),[fee,setFee]=useState('');
 const parse=()=>{
  if(!/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(value))return invalid();
  const amount=ethers.parseUnits(value,delivery?6:18).toString();
  if(!amountString(amount)||delivery&&amount!==delivery.amount)return invalid();
  return {network,sender,input,amount};
 };
 const preview=async()=>{
  setReview(undefined);setStatus('');
  const p=parse();
  const plan=checkPlan(await api.request('/source-swap-plan',p) as EthPlan,p);
  if(!delivery){
   const fees:any=await api.request('/forward-fees',{source:network,destination,...(fast?{fastAmount:plan.minimum}:{})});
   if(!Number.isSafeInteger(fees.high)||fees.high<1||BigInt(fees.high)>=BigInt(plan.minimum))throw new BridgeSafetyError('BRIDGE_SWAP_LIQUIDITY');
   setFee(String(fees.high));
  }
  setReview(checkPlan(plan,p));
 };
 useEffect(()=>{
  if(!review)return;
  const timer=setTimeout(()=>{setReview(undefined);setStatus(text('Báo giá đã hết hạn.','Quote expired.'))},Math.max(0,review.expires-Date.now()));
  return()=>clearTimeout(timer);
 },[review]);
 const remember=(hash:string,amount:string)=>{
  if(!isTxHash(hash))return invalid();
  const row={hash,amount};setPending(row);
  try{localStorage.setItem(storage,JSON.stringify(row))}catch{}
 };
 const submit=async()=>{
  const p=parse(),plan=checkPlan(review!,p),provider=email?null:external.getProvider();
  const previous=recover();if(previous){setPending(previous);setReview(undefined);return}
  if(provider)await prompt(()=>assertExternal(provider,network,sender,true));
  const ready:any=await api.request('/source-swap-ready',{id:plan.id,recipient,...(email?{userToken:circleCredentials?.userToken}:{})});
  if(ready.id!==plan.id||Boolean(ready.challengeId)!==email)return invalid();
  checkPlan(plan,p);setReview(undefined);
  if(provider){
   await assertExternal(provider,network,sender);current();
   const hash=await prompt(()=>provider.request({method:'eth_sendTransaction',params:[plan.transaction]}));
   remember(String(hash),p.amount);
  }else{
   const raw=await prompt(()=>executeCircleTransactionSignature(ready.challengeId));
   const signed=signedForward(raw,plan);
   if(Date.now()>=plan.expires)throw new BridgeSafetyError('BRIDGE_SWAP_EXPIRED');
   remember(signed.hash,p.amount);
   await broadcastSource(network,signed,current);
  }
 };
 const inspect=async()=>{
  if(!pending)return;
  const r:any=await api.request('/source-swap-receipt',{network,sender,input,...pending});
  if(r.state==='pending'){setStatus(text('Đang chờ xác nhận. Đừng gửi lại.','Awaiting confirmations. Do not resend.'));return}
  if(r.state==='swapped'&&amountString(r.received)){
   setResult(r.received);setStatus('');
   if(delivery)return;
   onUSDC(r.received);
  }else if(r.state==='approved')setStatus(text('Đã cấp quyền. Lấy tỷ giá mới để đổi.','Approved. Refresh the rate to swap.'));
  else if(r.state==='reverted')setStatus(text('Giao dịch thất bại. Kiểm tra lại số dư.','Transaction reverted. Check balances.'));
  else return invalid();
  setPending(null);try{localStorage.removeItem(storage)}catch{}
 };
 useEffect(()=>{
  if(!pending||busy||result)return;
  const timer=setTimeout(()=>void run(inspect),12000);return()=>clearTimeout(timer);
 },[pending,busy,result,status]);
 const action=(label:string,fn:()=>Promise<void>)=><button type="button" disabled={busy} className="btn btn-primary" onClick={()=>void run(fn)}>{label}</button>;
 return <section className="funding-panel eth-leg" aria-label="Uniswap V3">
  <strong>Uniswap V3 · {bridgeSources[network].label}</strong>
  <label htmlFor="eth-swap-input">{text('Số lượng đổi','Amount to swap')} ({input})</label>
  <input id="eth-swap-input" inputMode="decimal" maxLength={36} disabled={!!delivery||busy||!!pending} value={value} onChange={e=>{setValue(e.target.value);setReview(undefined);setStatus('')}}/>
  {review&&<>
   <dl>
    <dt>{text('Nhận dự kiến','Estimated output')}</dt><dd>{format(review.expected)} {symbol}</dd>
    <dt>{text('Tối thiểu sau đổi','Swap minimum')} (1%)</dt><dd>{format(review.minimum)} {symbol}</dd>
    <dt>{text('Phí pool đã tính','Pool fee included')}</dt><dd>{review.fee/10000}%</dd>
    {!delivery&&fee&&<><dt>{text('Phí bridge dự kiến','Estimated bridge fee')}</dt><dd>{format(fee)} USDC</dd>
    <dt>{text('Ước tính sau bridge','Estimated after bridge')}</dt><dd>{format(String(BigInt(review.expected)-BigInt(fee)))} USDC</dd></>}
    <dt>{text('Gas tối đa bước này','Gas cap this step')}</dt><dd>{ethers.formatEther(BigInt(review.transaction.gas)*BigInt(review.transaction.gasPrice))} ETH</dd>
    <dt>{delivery?text('Hợp đồng nhận quyền','Spender'):'Router'}</dt><dd className="font-mono">{route.router}</dd>
   </dl>
   <p>{text('Tỷ giá thử nghiệm. Các bước sau cần duyệt phí và ký riêng.','Testnet rates. Review fees and sign each subsequent step separately.')}</p>
   {action(review.kind==='approve'?text('Cấp quyền đúng ','Approve exactly ')+value+' USDC':text('Xác nhận đổi sang ','Confirm swap to ')+symbol,submit)}
  </>}
  {pending&&<a href={bridgeExplorer('approve',network,pending.hash)} target="_blank" rel="noreferrer">{pending.hash.slice(0,10)}…{pending.hash.slice(-6)}</a>}
  {result?<strong>{text('Đã nhận ','Received ')}{format(result)} {symbol}</strong>:pending?action(text('Kiểm tra giao dịch đổi','Check swap'),inspect):!review&&action(text('Xem tỷ giá','Review swap rate'),preview)}
  {status&&<p role="status">{status}</p>}
 </section>;
}
