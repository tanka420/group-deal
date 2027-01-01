import {useEffect,useLayoutEffect,useState} from 'react';
import {ethers} from 'ethers';
import {ETH_ABI,ETH_ROUTES,ethSwapCall,nativeCall,type NativePlan,type EthNetwork,type EthPlan} from '../../../shared/arcWallet.mjs';
import {nativeRows,saveNative,trackingKey,nativeLabel,checkNative,NativeLinks,type NativeRow} from './NativeBridgeHistory';
import {useAuth} from '../context/AuthContext';
import {useExternalWallet} from '../context/ExternalWalletContext';
import {BridgeTimeline,MinimizeBridge} from './BridgeTimeline';
import {bridgeSources,type BridgeSource} from '../services/paymentSafety';
import {assertExternal,broadcastSource,signedForward} from '../services/bridgeForward';
import {bridgeExplorer,BridgeSafetyError,isTxHash} from '../services/bridgeRecovery';
import type {BridgeServerClient} from '../services/bridgeServer';

type Props={
 network:EthNetwork;sender:string;recipient:string;email:boolean;en:boolean;busy:boolean;api:BridgeServerClient;
 delivery?:{id:string;amount:string};destination:string;fast:boolean;native:boolean;
 prompt:<T>(fn:()=>Promise<T>)=>Promise<T>;current:()=>void;run:(fn:()=>Promise<void>)=>Promise<void>;
 onUSDC:(value:string,eth:string)=>void;onTracking:(active:boolean)=>void;refresh:()=>Promise<unknown>;origin:BridgeSource;
};
const abi=new ethers.Interface(ETH_ABI);
const invalid=():never=>{throw new BridgeSafetyError('BRIDGE_SWAP_INVALID')};
const amountString=(x:unknown):x is string=>typeof x==='string'&&/^[1-9][0-9]{0,76}$/.test(x);
function checkPlan<T extends EthPlan|NativePlan>(p:T,request:{network:EthNetwork;sender:string;amount:string;input:string},destination?:string){
 const chain=bridgeSources[request.network],tx=p.transaction;
 if(p.network!==request.network||p.sender!==request.sender||p.input!==request.input||p.amount!==request.amount||
  p.chainId!==chain.chainId||!amountString(p.minimum)||!amountString(p.expected)||!Number.isSafeInteger(p.expires)||
  p.expires<=Date.now()||p.expires>Date.now()+90000||p.kind!=='native'&&p.deadline!==Math.floor(p.expires/1000)+180||
  !/^[a-f0-9-]{36}$/.test(p.id)||!tx||tx.from!==request.sender||tx.chainId!==chain.chainIdHex||
  Object.keys(tx).some(k=>!['from','to','data','value','gas','gasPrice','chainId','nonce'].includes(k))||
  ![tx.nonce,tx.gas,tx.gasPrice].every(n=>/^0x[0-9a-f]{1,16}$/.test(n))||BigInt(tx.gas)<21000n||
  !BigInt(tx.gasPrice)||BigInt(tx.gas)*BigInt(tx.gasPrice)>10n**16n)return invalid();
 if(p.kind==='native'&&(p.destination!==destination||p.input!=='ETH'||!isTxHash(p.requestId)||!isTxHash(p.orderId)||
   BigInt(p.minimum)>BigInt(p.expected)||BigInt(p.expected)>BigInt(p.amount)||BigInt(p.minimum)<BigInt(p.expected)*99n/100n))return invalid();
 const call=p.kind==='native'?nativeCall(p):ethSwapCall(abi,chain.usdc,p);
 if(tx.to!==call.to||tx.data!==call.data||tx.value!==call.value)return invalid();
 return p;
}

type TrackerProps=Pick<Props,'api'|'en'|'busy'|'run'|'refresh'|'recipient'>&{
 initial:NativeRow;unsaved?:boolean;restart?:()=>void;
};
export function NativeTracker({initial,unsaved=false,api,en,busy,run,refresh,recipient,restart}:TrackerProps){
 const {user}=useAuth(),[transfer,setTransfer]=useState(initial),[lost,setLost]=useState(unsaved);
 const key=trackingKey(user!.id,recipient),text=(vi:string,eng:string)=>en?eng:vi;
 const {state,network,destination,amount,sender,expected}=transfer;
 const waiting=state==='pending'||state==='forwarding';
 const updateNative=async()=>{
  const row=await checkNative(api,transfer);
  setTransfer(row);setLost(!saveNative(key,row));
  if(row.state==='delivered'||row.state==='refund')await refresh();
 };
 useEffect(()=>{
  if(!waiting||busy)return;
  const timer=setTimeout(()=>void run(updateNative),15000);
  return()=>clearTimeout(timer);
 },[transfer,busy]);
 return <section className="funding-panel eth-leg" aria-label="Relay">
  <BridgeTimeline from={network} to={destination} send={ethers.formatEther(amount)+' ETH'} wallet={sender} provider="Relay"
   receive={expected?text('Dự kiến ','Est. ')+ethers.formatEther(expected)+' ETH':'ETH'}
   title={nativeLabel(transfer,en)} active={state==='delivered'?3:state==='pending'||state==='reverted'?1:2}
   steps={[text('Ký lệnh gửi ETH','Sign ETH transfer'),text('Xác nhận trên ','Confirm on ')+bridgeSources[network].label,text('Nhận ETH trên ','Receive ETH on ')+bridgeSources[destination].label]}
   waiting={waiting} attention={!waiting&&state!=='delivered'} terminal={!waiting&&state!=='review'} links={<NativeLinks row={transfer} en={en}/>}
   notice={waiting?text('Không gửi lại. Kiểm tra trong Gửi & hoán đổi trên thiết bị này.','Do not resend. Check Transfers & swaps on this device.'):undefined}/>
  {lost&&<p role="alert">{text('Không lưu được trên thiết bị. Hãy giữ mã gửi.','Device storage unavailable. Save the transaction hash.')} {transfer.hash}</p>}
  {waiting||state==='review'?<>
   <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>void run(updateNative)}>{text('Kiểm tra giao dịch','Check transfer')}</button>
   <MinimizeBridge/>
  </>:restart&&<button type="button" className="btn btn-primary" onClick={restart}>{text('Bridge lần nữa','New bridge')}</button>}
 </section>;
}

export function BridgeEthSwap({origin,onTracking,refresh,network,sender,recipient,email,en,busy,api,delivery,destination,fast,native,prompt,current,run,onUSDC}:Props){
 const text=(vi:string,eng:string)=>en?eng:vi;
 const {circleCredentials,executeCircleTransactionSignature,user}=useAuth(),external=useExternalWallet();
 const input=delivery?'USDC':'ETH',route=ETH_ROUTES[network],symbol=delivery?'ETH':'USDC';
 const format=(s:string)=>ethers.formatUnits(s,delivery?18:6);
 const storage=['gd_eth_v1',user?.id,recipient,sender,network,delivery?.id??'before'].join(':');
 const recover=()=>{try{
  const row=JSON.parse(localStorage.getItem(storage)??'null');
  return row&&isTxHash(row.hash)&&amountString(row.amount)&&(!delivery||row.amount===delivery.amount)?{hash:String(row.hash),amount:String(row.amount)}:null;
 }catch{return null}};
 const key=trackingKey(user!.id,recipient);
 const outstanding=()=>nativeRows(key).find(r=>r.network===network&&r.sender===sender&&['pending','forwarding','review'].includes(r.state));
 const [transfer,setTransfer]=useState<NativeRow|undefined>(()=>!delivery?outstanding():undefined);
 const [signing,setSigning]=useState<NativePlan|EthPlan>();
 const [via,setVia]=useState(''),[unsaved,setUnsaved]=useState(false);
 const [pending,setPending]=useState(recover),[value,setValue]=useState(pending?ethers.formatUnits(pending.amount,delivery?6:18):delivery?ethers.formatUnits(delivery.amount,6):'0.001');
 const [review,setReview]=useState<EthPlan|NativePlan>(),[result,setResult]=useState(''),[status,setStatus]=useState(''),[fee,setFee]=useState('');
 const parse=()=>{
  if(!/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(value))return invalid();
  const amount=ethers.parseUnits(value,delivery?6:18).toString();
  if(!amountString(amount)||delivery&&amount!==delivery.amount)return invalid();
  return {network,sender,input,amount};
 };
 const preview=async()=>{
  setReview(undefined);setStatus('');
  const p=parse();
  if(native&&network!=='Arbitrum_Sepolia'&&destination!=='Arbitrum_Sepolia'){
   const reply:any=await api.request('/source-native-plan',{...p,destination});
   if(reply?.available===true){
    if(reply.plan?.kind!=='native')return invalid();
    setReview(checkPlan(reply.plan as NativePlan,p,destination));return;
   }
   if(reply?.available!==false)return invalid();
  }
  if(native){
   const funds:any=await api.request('/source-balance',{source:destination,sender});
   if(!amountString(funds.native))throw new BridgeSafetyError('BRIDGE_DESTINATION_GAS');
  }
  const plan=checkPlan(await api.request('/source-swap-plan',p) as EthPlan,p);
  if(plan.kind!=='swap'&&plan.kind!=='approve')return invalid();
  if(!delivery){
   const fees:any=await api.request('/forward-fees',{source:network,destination,...(fast?{fastAmount:plan.minimum}:{})});
   if(!Number.isSafeInteger(fees.high)||fees.high<1||BigInt(fees.high)>=BigInt(plan.minimum))throw new BridgeSafetyError('BRIDGE_SWAP_LIQUIDITY');
   setFee(String(fees.high));
   if(native){
    const net=String(BigInt(plan.expected)-BigInt(fees.high));
    const rate:any=await api.request('/source-swap-price',{network:destination,input:'USDC',sender,amount:net});
    if(!amountString(rate.expected))return invalid();
    setVia(ethers.formatEther(rate.expected));
   }
  }
  setReview(checkPlan(plan,p));
 };
 useEffect(()=>{
  if(!review)return;
  const timer=setTimeout(()=>{setReview(undefined);setStatus(text('Báo giá đã hết hạn.','Quote expired.'))},Math.max(0,review.expires-Date.now()));
  return()=>clearTimeout(timer);
 },[review]);
 const remember=(hash:string,amount:string,plan:NativePlan|EthPlan)=>{
  if(!isTxHash(hash))return invalid();
  if(plan.kind==='native'){
   const row:NativeRow={expected:plan.expected,hash,amount,network:plan.network,destination:plan.destination,sender,requestId:plan.requestId,orderId:plan.orderId,state:'pending'};
   setTransfer(row);setUnsaved(!saveNative(key,row));return;
  }
  const row={hash,amount};setPending(row);
  try{localStorage.setItem(storage,JSON.stringify(row))}catch{}
 };
 const submit=async()=>{setSigning(review);try{await sign()}finally{setSigning(undefined)}};
 const sign=async()=>{
  const p=parse(),plan=checkPlan(review!,p,destination),provider=email?null:external.getProvider();
  const sent=!delivery&&outstanding();if(sent){setTransfer(sent);setReview(undefined);return}
  const previous=recover();if(previous){setPending(previous);setReview(undefined);return}
  if(provider)await prompt(()=>assertExternal(provider,network,sender,true));
  const ready:any=await api.request('/source-swap-ready',{id:plan.id,recipient,...(email?{userToken:circleCredentials?.userToken}:{})});
  if(ready.id!==plan.id||Boolean(ready.challengeId)!==email)return invalid();
  checkPlan(plan,p,destination);setReview(undefined);
  if(provider){
   await assertExternal(provider,network,sender);current();
   const hash=await prompt(()=>provider.request({method:'eth_sendTransaction',params:[plan.transaction]}));
   remember(String(hash),p.amount,plan);
  }else{
   const raw=await prompt(()=>executeCircleTransactionSignature(ready.challengeId));
   const signed=signedForward(raw,plan);
   if(Date.now()>=plan.expires)throw new BridgeSafetyError('BRIDGE_SWAP_EXPIRED');
   remember(signed.hash,p.amount,plan);
   await broadcastSource(network,signed,current);
  }
 };
 const inspect=async()=>{
  if(!pending)return;
  const r:any=await api.request('/source-swap-receipt',{network,sender,input,...pending});
  if(r.state==='pending'){setStatus(text('Đang chờ xác nhận. Đừng gửi lại.','Awaiting confirmations. Do not resend.'));return}
  if(r.state==='swapped'&&amountString(r.received)){
   setResult(r.received);setStatus('');
   if(delivery){await refresh();return}
   onUSDC(r.received,ethers.formatEther(pending.amount));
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
 const tracking=!!(transfer||pending||delivery||signing);
 useLayoutEffect(()=>{onTracking(tracking);return()=>onTracking(false)},[tracking,onTracking]);
 if(signing&&!delivery&&!transfer&&!pending)return <BridgeTimeline from={origin} to={destination as BridgeSource}
   send={value+' ETH'} receive={native?'ETH':'USDC'} wallet={sender} provider={signing.kind==='native'?'Relay':'Uniswap V3 · CCTP'}
   title={text('Xác nhận trong ví','Confirm in wallet')} active={0}
   steps={signing.kind==='native'?[text('Ký lệnh gửi ETH','Sign ETH transfer'),text('Xác nhận trên ','Confirm on ')+bridgeSources[network].label,text('Nhận ETH trên ','Receive ETH on ')+bridgeSources[signing.destination].label]:
    [text('Đổi ETH sang USDC','Swap ETH to USDC'),text('Bridge USDC qua Circle','Bridge USDC via Circle')]}/>;
 if(transfer)return <NativeTracker initial={transfer} {...{unsaved,api,en,busy,run,refresh,recipient}}
   restart={()=>{setTransfer(undefined);setValue('0.001')}}/>;
 return <section className="funding-panel eth-leg" aria-label={native?'ETH bridge':'Uniswap V3'}>
  {tracking?<BridgeTimeline from={origin} to={destination as BridgeSource} wallet={sender} provider="Uniswap V3 · CCTP"
    send={delivery?ethers.formatUnits(delivery.amount,6)+' USDC':value+' ETH'}
    receive={result?format(result)+' ETH':native||delivery?'ETH':'USDC'}
    title={result?text('Đã nhận ETH','ETH received'):pending?text('Đang xác nhận giao dịch đổi','Confirming swap transaction'):text('Đổi USDC sang ETH','Swap USDC to ETH')}
    steps={delivery?[text('Đã nhận USDC','USDC received'),text('Đổi sang ETH trên ','Swap to ETH on ')+bridgeSources[network].label]:
     [text('Đổi ETH sang USDC','Swap ETH to USDC'),text('Bridge USDC qua Circle','Bridge USDC via Circle'),...(native?[text('Đổi USDC sang ETH','Swap USDC to ETH')]:[])]}
    active={delivery?result?2:1:0} waiting={!!pending}
    notice={pending?text('Đang kiểm tra giao dịch. Đừng gửi lại.','Checking transaction. Do not resend.'):undefined}/>:<>
  <strong>{native?'ETH → ETH · '+bridgeSources[destination as EthNetwork].label:'Uniswap V3 · '+bridgeSources[network].label}</strong>
  <label htmlFor="eth-swap-input">{native?text('Số ETH gửi','Send amount'):text('Số lượng đổi','Amount to swap')} ({input})</label>
  <input id="eth-swap-input" inputMode="decimal" maxLength={36} disabled={!!delivery||busy||!!pending} value={value} onChange={e=>{setValue(e.target.value);setReview(undefined);setStatus('')}}/>
  </>}
  {review?.kind==='native'&&<>
   <strong>{text('Chuyển ETH trực tiếp qua Relay','Native ETH via Relay')}</strong>
   <dl>
    <dt>{text('Nhận dự kiến','Estimated output')}</dt><dd>{ethers.formatEther(review.expected)} ETH</dd>
    <dt>{text('Tối thiểu theo báo giá','Quoted minimum')}</dt><dd>{ethers.formatEther(review.minimum)} ETH</dd>
    <dt>{text('Chênh lệch đã tính','Included difference')}</dt><dd>{ethers.formatEther(BigInt(review.amount)-BigInt(review.expected))} ETH</dd>
    <dt>{text('Gas tối đa','Gas cap')}</dt><dd>{ethers.formatEther(BigInt(review.transaction.gas)*BigInt(review.transaction.gasPrice))} ETH</dd>
    <dt>{text('Ví nhận','Recipient')}</dt><dd className="font-mono">{sender}</dd>
   </dl>
   {BigInt(review.expected)*10n<BigInt(review.amount)*9n&&<p className="notice">{text('Chênh lệch hơn 10%. Kiểm tra số ETH nhận trước khi ký.','Over 10% difference. Check the ETH output before signing.')}</p>}
   {action(text('Xác nhận gửi ETH qua Relay','Confirm ETH via Relay'),submit)}
  </>}
  {review&&review.kind!=='native'&&<>
   {native&&<><strong>ETH → USDC → ETH</strong>
    <p>{text('Không có tuyến trực tiếp. Đổi hai lần qua Uniswap V3 và bridge USDC qua Circle. Cần ETH trả gas ở cả hai mạng.','No direct route. Swap twice via Uniswap V3 and bridge USDC via Circle. ETH for gas is needed on both networks.')}</p>
    <p>{text('Ước tính cuối tuyến','Estimated final amount')} · {via} ETH</p>
    <p>{text('Tỷ giá đích sẽ cập nhật sau khi nhận USDC. Phí gas các bước sau chưa bao gồm.','The destination rate refreshes after USDC delivery. Later gas fees are excluded.')}</p>
   </>}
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
  {result?<strong>{text('Đã nhận ','Received ')}{format(result)} {symbol}</strong>:pending?action(text('Kiểm tra giao dịch đổi','Check swap'),inspect):!review&&action(native?text('Tìm tuyến ETH','Find ETH route'):text('Xem tỷ giá','Review swap rate'),preview)}
  {pending&&<MinimizeBridge/>}
  {status&&<p role="status">{status}</p>}
 </section>;
}
