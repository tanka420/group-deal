import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ethers} from 'ethers';
import {useAuth} from '../context/AuthContext';
import {useExternalWallet} from '../context/ExternalWalletContext';
import {BridgeTimeline,MinimizeBridge} from './BridgeTimeline';
import type {NativeRow} from './NativeBridgeHistory';
import {BridgeEthSwap,NativeTracker} from './BridgeEthSwap';
import {WalletCircleAuth} from './WalletCircleAuth';
import {BridgeServerClient,serverBridgeMessage,type ServerBridgeRecord as RecordRow} from '../services/bridgeServer';
import {assertExternal,broadcastSource,forwardReady,signedForward,validateForwardPlan,type Plan} from '../services/bridgeForward';
import {canonicalBridgeRoute,bridgeExplorer,BridgeSafetyError,isTxHash} from '../services/bridgeRecovery';
import {bridgeSources,parseUsdc,type BridgeSource} from '../services/paymentSafety';
import {signerHoldMessage} from '../services/signerHoldMessage';
import {messageText} from '../utils/uiMessage';

type Asset='USDC'|'EURC'|'cirBTC';
type Mode='email'|'external';
type Balance={usdc:string;native:string};
type Props={startRoute?:{destination:BridgeSource;mode:Mode;ethId?:string;native?:NativeRow};swap?:(from:Asset,to:Asset,route?:{destination:BridgeSource;mode:Mode})=>void;renewRecord?:string;recipient:string;en:boolean;initial:RecordRow|null;required?:string;dialog:React.RefObject<HTMLDialogElement|null>;
 onRecord:(r:RecordRow)=>void;onBusy:(value:boolean)=>void;refresh:()=>Promise<unknown>;manual:()=>void};
const usdc=(n:string|bigint)=>ethers.formatUnits(n,6);
const senderKey=(id:string)=>'gd_forward_hash:'+id;
function waitingForHash(id:string){try{return !!localStorage.getItem(senderKey(id))}catch{return false}}
const short=(address:string)=>address.slice(0,8)+'…'+address.slice(-6);
const validAddress=(x:string)=>ethers.isAddress(x)&&x!==ethers.ZeroAddress;
const humanError=(vi:string,en:string)=>({vi,en});

export function ForwardBridge({startRoute,swap,renewRecord,recipient,en,initial,required,dialog,onRecord,onBusy,refresh,manual}:Props){
 const text=(vi:string,english:string)=>en?english:vi;
 const {user,token,circleCredentials,executeCircleChallenge,executeCircleMessageChallenge,executeCircleTransactionSignature,getSessionEpoch}=useAuth();
 const external=useExternalWallet(),externalRef=useRef(external);externalRef.current=external;
 const eligible=user?.circleWallet?.address.toLowerCase()===recipient;
 const prior=initial?.phase==='RESERVED'?initial:null;
 const [record,setRecord]=useState<RecordRow|null>(prior);
 const [source,setSource]=useState<BridgeSource>(prior?.scope.source??(startRoute?'Arc_Testnet':'Base_Sepolia'));
 const [destination,setDestination]=useState<BridgeSource>(prior?.scope.forward?.destination??(!prior&&startRoute?startRoute.destination:'Arc_Testnet'));
 const [inputToken,setInputToken]=useState<Asset|'ETH'>('USDC'),[outputToken,setOutputToken]=useState<Asset|'ETH'>(prior?.scope.forward?.swapTo??'USDC');
 const [fast,setFast]=useState(!!prior?.scope.forward?.fast);
 const [ethDelivery,setEthDelivery]=useState<RecordRow|null>(null);
 const [ethEstimate,setEthEstimate]=useState('');
 const [progress,setProgress]=useState<{hash:string;block:number;finalized:number;relay?:string}>();
 const [sourceSwap,setSourceSwap]=useState('');
 const [completed,setCompleted]=useState<RecordRow>(),[approvedRecord,setApprovedRecord]=useState('');
 const [ethActive,setEthActive]=useState(false),[proving,setProving]=useState(false);
 const [delivered,setDelivered]=useState(false);
 const arcSource=source==='Arc_Testnet',gasToken=arcSource?'USDC':'ETH';
 const [mode,setMode]=useState<Mode>(prior?.scope.forward?.mode??startRoute?.mode??(eligible?'email':'external'));
 const [amount,setAmount]=useState(prior?usdc(prior.scope.amountBaseUnits):required||'1');
 const [choices,setChoices]=useState<string[]|null>(null),[selected,select]=useState(prior?.scope.sender??'');
 const email=mode==='email',creds=circleCredentials?.userToken;
 const sender=ethDelivery?.scope.sender??record?.scope.sender??(delivered?completed?.scope.sender:undefined)??(email?selected:external.address?.toLowerCase()??'');
 const [balance,setBalance]=useState<Balance|null>(null),[version,bump]=useState(0);
 const [inventoryVersion,refreshInventory]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 const [plan,setPlan]=useState<(Plan&{expires?:number})|null>(null),[hash,setHash]=useState('');
 const [quote,setQuote]=useState<{fee:string;expires:number}|null>(null);
 const [readError,setReadError]=useState(false);
 const alive=useRef(true),flight=useRef(false),epoch=getSessionEpoch();
 const current=()=>{if(!alive.current||getSessionEpoch()!==epoch)throw new Error('AUTH_SESSION_CHANGED')};
 // The server allows one expensive operation per account. Keep that order
 // across renders, including an inventory refresh followed by a balance read.
 const pendingReads=useRef<Promise<void>>(Promise.resolve());
 const transport:typeof fetch=(url,options)=>{
   const task=pendingReads.current.then(()=>{
     current();
     return fetch(url,options);
   });
   pendingReads.current=task.then(()=>{},()=>{});
   return task;
 };
 const api=new BridgeServerClient(token!,user!.id,recipient,current,transport);
 const check=(r:RecordRow)=>{
   current();
   if((r.scope.forward?.destination??'Arc_Testnet')!==destination||(r.scope.forward?.swapTo??'USDC')!==outputToken||r.scope.forward?.mode!==mode||r.scope.source!==source||r.scope.sender!==sender||r.scope.amountBaseUnits!==parseUsdc(amount).toString())throw new BridgeSafetyError('BRIDGE_SESSION_CHANGED');
   setQuote(null);setRecord(r);onRecord(r);
 };
 const fail=(vi:string,english:string):never=>{throw humanError(vi,english)};
 const authNeeded=email&&!creds;
 useEffect(()=>{if(email&&creds&&dialog.current&&!dialog.current.dataset.minimized&&!dialog.current.open&&!flight.current){
   dialog.current.showModal();setBusy(false);onBusy(false);
 }},[creds,email]);
 const outside=(value:boolean)=>{const d=dialog.current;if(value&&d?.open)d.close();else if(!value&&alive.current&&d?.isConnected&&!d.dataset.minimized&&!d.open)d.showModal()};
 const prompt=async<T,>(action:()=>Promise<T>)=>{current();if(dialog.current?.dataset.minimized)fail('Mở lại tiến trình để tiếp tục ký.','Reopen progress to continue signing.');outside(true);try{const result=await action();current();return result}finally{outside(false)}};
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const status=(code:string)=>{
   if(code==='BRIDGE_FAST_UNAVAILABLE')return text('Tuyến nhanh chưa khả dụng. Chọn tiêu chuẩn hoặc thử lại sau.','Fast transfer unavailable. Select standard or try again later.');
   if(code==='BRIDGE_NATIVE_INVALID')return text('Không xác minh được tuyến Relay. Đã chặn yêu cầu.','Relay route could not be verified. Request blocked.');
   if(code==='BRIDGE_DESTINATION_GAS')return text('Tuyến qua USDC cần ETH ở mạng đích để trả gas. Chưa gửi tiền.','The USDC route needs ETH for gas at destination. No funds sent.');
   if(code==='BRIDGE_SWAP_LIQUIDITY')return text('Thanh khoản ETH/USDC không đủ. Thử số lượng nhỏ hơn.','Insufficient ETH/USDC liquidity. Try a smaller amount.');
   if(code==='BRIDGE_SWAP_EXPIRED')return text('Báo giá đổi đã hết hạn. Lấy tỷ giá mới.','Swap quote expired. Review a new rate.');
   if(code==='BRIDGE_SWAP_INVALID')return text('Kiểm tra số lượng, mạng và ví trước khi đổi.','Check the amount, network and wallet before swapping.');
   if(code==='BRIDGE_REQUEST_NATIVE_BALANCE_LOW')return text('Cần thêm token trả gas trên mạng thực hiện bước này.','More gas funds are needed on this network.');
   const hold=signerHoldMessage(code);if(hold)return messageText(hold,en?'en':'vi');
   if(code.includes('NONCE_CHANGED'))return text('Ví đã có giao dịch hoặc đã cấp quyền. Hãy kiểm tra mã giao dịch trước khi tiếp tục.','The wallet has activity or an allowance. Check the transaction hash before continuing.');
   if(code.includes('GAS_CHANGED'))return text('Phí gas đã thay đổi. Kiểm tra lại phí trước khi ký.','Gas changed. Review the fee again before signing.');
   if(code.includes('FEE_CHANGED'))return text('Phí đã đổi. Hãy lấy báo giá mới trước khi gửi.','Fees changed. Refresh your quote before sending.');
   if(code.includes('BALANCE_LOW'))return text('Thiếu USDC hoặc phí gas ở mạng nguồn. Kiểm tra lại số dư.','Check USDC and gas on the source network.');
   if(code.includes('RATE_LIMIT'))return text('Đã đạt giới hạn. Kiểm tra số dư và thử lại sau.','Limit reached. Check balances and retry later.');
   if(code.includes('CIRCLE')||code.includes('SIGNATURE'))return text('Chưa xác nhận được ví email. Kiểm tra yêu cầu trong Circle và đăng nhập lại nếu cần.','Email wallet not confirmed. Check Circle and sign in again if needed.');
   if(code.includes('SESSION'))return text('Ví hoặc phiên đã đổi. Mở lại Wallet và kiểm tra đúng tài khoản.','Wallet or session changed. Reopen Wallet and check the account.');
   return text('Chưa xác nhận được bước này. Kiểm tra trạng thái trước khi thử tiếp.','Could not confirm this step. Check its status before continuing.');
 };
 const run=async(action:()=>Promise<void>)=>{
   if(flight.current)return;
   flight.current=true;setBusy(true);onBusy(true);setError('');setNote('');
   try{await action()}catch(e:any){
     if(!alive.current)return;
     setError(e?.vi?text(e.vi,e.en):status(e instanceof BridgeSafetyError?e.code:String(e?.message??'')));
     try{const latest=await api.current();if(latest?.phase==='RESERVED'&&latest.scope.forward){check(latest);if(e instanceof BridgeSafetyError&&e.code==='BRIDGE_FORWARD_FEE_CHANGED')setRequote(latest.id);wait(!latest.writes.some(w=>w.state==='REQUESTED')&&!!latest.writes.length)}}catch{}
   }finally{flight.current=false;if(alive.current){setBusy(false);onBusy(false)}}
 };
 const reload=(keepSwap=false)=>{if(!keepSwap)setSourceSwap('');setQuote(null);setError('');setPlan(null);if(email&&!record&&!selected)refreshInventory(v=>v+1);else bump(v=>v+1)};
 const reset=()=>{setDelivered(false);setChoices(null);select('');setBalance(null);setNote('');reload()};
 useEffect(()=>{
   let active=true;
   if(email&&creds&&!record&&!ethDelivery&&!delivered&&!startRoute?.native){
     setChoices(null);
     void api.request('/source-wallet',{source,userToken:creds,recipient,create:false}).then((result:any)=>{
       if(!active)return;
       if(!Array.isArray(result.addresses)||!result.addresses.every(validAddress))throw Error();
       setChoices(result.addresses);select(old=>result.addresses.includes(old)?old:result.addresses[0]||'');
     }).catch(()=>{if(active)setError(status('CIRCLE'))});
   }
   return()=>{active=false};
 },[source,email,creds,recipient,inventoryVersion,record?.id,ethDelivery?.id,delivered]);
 useEffect(()=>{
  if(!startRoute?.ethId||prior)return;
  let open=true;
  void api.get(startRoute.ethId).then(r=>{
    if(!open)return;
    const f=r.scope.forward;
    if(r.phase!=='CLOSED'||r.completion?.outcome!=='MINTED'||f?.swapTo!=='ETH'||!f.destination)throw Error();
    setEthDelivery(r);setDelivered(true);setSource(r.scope.source);setDestination(f.destination);setMode(f.mode);
    setOutputToken('ETH');setAmount(usdc(r.scope.amountBaseUnits));setFast(!!f.fast);
  }).catch(()=>{if(open)setError(status('SESSION'))});
  return()=>{open=false};
 },[startRoute?.ethId]);
 useEffect(()=>{
   let active=true;setBalance(null);setReadError(false);setQuote(null);
   if(!startRoute?.native&&sender&&validAddress(sender))void api.request('/source-balance',{source,sender}).then((b:any)=>{
     if(!active)return;
     if(![b.native,b.usdc].every(v=>typeof v==='string'&&/^\d{1,78}$/.test(v)))throw Error();
     setBalance(b);
   }).catch(()=>{if(active)setReadError(true)});
   return()=>{active=false};
 },[sender,source,version]);
 useEffect(()=>{
  if(!quote)return;
  const timer=setTimeout(()=>{setQuote(null);setNote(text('Báo giá đã hết hạn.','Quote expired.'))},Math.max(0,quote.expires-Date.now()));
  return()=>clearTimeout(timer);
 },[quote]);
 const changeNetwork=(from:boolean,next:BridgeSource)=>{
   const a=from?next:next===source?destination:source;
   const b=from?(next===destination?source:destination):next;
   setSource(a);setDestination(b);setFast(false);setEthDelivery(null);
   setInputToken(a!=='Arc_Testnet'&&inputToken==='ETH'?'ETH':'USDC');
   setOutputToken(b!=='Arc_Testnet'&&outputToken==='ETH'?'ETH':'USDC');
   if(a!==source)reset();else{setDelivered(false);setNote('');reload()}
 };
 const pending=record?.writes.find(w=>w.state==='REQUESTED');
 const [unseen,setUnseen]=useState('');
 const retry=email&&pending?.kind==='approve'&&((!hash&&!waitingForHash(pending.id))||unseen===pending.id);
 const [requote,setRequote]=useState<string>();
 const renew=record&&(record.id===renewRecord||record.id===requote);
 const burn=record?.writes.find(w=>w.kind==='burn');
 const [bridgeStage,setBridgeStage]=useState<'checking'|'confirmations'|'forwarding'|'unavailable'>('checking');
 const firstInspection=useRef(true);
 const [waiting,wait]=useState(Boolean(prior?.writes.length));
 const finish=async(r:RecordRow)=>{
   current();setCompleted(r);setApprovedRecord('');onRecord(r);setRecord(null);wait(false);setPlan(null);setHash('');
   setDelivered(r.completion?.outcome==='MINTED');
   if(r.completion?.outcome==='MINTED'&&r.scope.forward?.swapTo==='ETH')setEthDelivery(r);
   setNote(r.completion?.outcome==='MINTED'?text('Đã nhận USDC trên ','USDC received on ')+bridgeSources[destination].label:text('Đã đóng lượt bridge. Kiểm tra hạn mức USDC nếu bạn đã cấp quyền.','Bridge closed. Check your USDC allowance if you approved spending.'));
   bump(v=>v+1);await refresh();
 };
 const inspect=async(r:RecordRow)=>{
   if(r.phase==='CLOSED')return finish(r);
   const w=r.writes.find(w=>w.state==='REQUESTED');
   if(w){
     let h=hash;try{h=h||localStorage.getItem(senderKey(w.id))||''}catch{}
     if(!isTxHash(h)){wait(false);return}
     try{r=await api.attach(r,w.id,h)}catch(e){
       if(e instanceof BridgeSafetyError&&e.code==='BRIDGE_HASH_OBSERVATION_PENDING'){
         if(email&&w.kind==='approve'){
           setHash(h);setUnseen(w.id);wait(false);
           setNote(text('Mạng chưa thấy giao dịch này. Nếu đã gửi, hãy đợi và kiểm tra lại.','The network has not seen this hash. If submitted, wait and check again.'));
         }else wait(true);
         return
       }
       wait(false);throw e
     }
     check(r);setHash('');
     try{localStorage.removeItem(senderKey(w.id))}catch{}
   }
   if(!r.writes.length){wait(false);return}
   try{
     const observation=await api.inspect(r);
     current();
     if(observation.state==='MINTED'||observation.state==='NO_BURN')return finish(await api.close(r,'complete'));
     if(observation.state==='APPROVED'){
       if(observation.proofs.some(p=>p.proof.reverted))return finish(await api.close(r,'stop-before-burn'));
       setApprovedRecord(r.id);wait(false);setNote(text('Đã xác nhận cấp quyền. Kiểm tra phí gửi USDC.','Approval finalized. Review the transfer fee.'));return;
     }
     setBridgeStage(observation.state==='BURNED'?'forwarding':'checking');wait(true);
   }catch(e){
     if(e instanceof BridgeSafetyError&&/PENDING|READ_UNAVAILABLE|SERVER_UNAVAILABLE|RATE_LIMIT/.test(e.code)){
       if(e.code.includes('FINALITY_PENDING')){
        try{
         const p:any=await api.request('/'+r.id+'/progress',{});
         if(p.hash===r.writes[r.writes.length-1]?.hash&&p.block&&[p.block,p.finalized].every(v=>/^0x[0-9a-f]{1,12}$/i.test(v)))
          setProgress({hash:p.hash,block:Number(p.block),finalized:Number(p.finalized),relay:typeof p.relay==='string'&&isTxHash(p.relay)?p.relay:undefined});
        }catch{/* Only verified inspection advances the flow. */}
       }
       setBridgeStage(e.code.includes('FINALITY_PENDING')?'confirmations':e.code.includes('PENDING')?'checking':'unavailable');
       wait(true);return;
     }
     throw e;
   }
 };
 useEffect(()=>{
   if(!record||!waiting||busy||error)return;
   const t=setTimeout(()=>{firstInspection.current=false;void run(()=>inspect(record))},firstInspection.current?300:pending?5000:15000);
   return()=>clearTimeout(t);
 },[record,waiting,busy,error]);
 const fund=async(asset:'USDC'|'ETH')=>{
   const out:any=await api.request('/source-faucet',{userToken:creds,source,sender,recipient,asset});
   if(out?.status!=='REQUESTED'||out.recipient!==sender||out.asset!==asset)throw Error();
   setNote(text('Đã gửi yêu cầu. Đang kiểm tra số dư.','Requested. Checking the balance.'));
   for(let i=0;i<5;i++){
     await new Promise(resolve=>setTimeout(resolve,4000));current();
     const b:any=await api.request('/source-balance',{source,sender});
     if(BigInt(asset==='USDC'?b.usdc:b.native)>BigInt(asset==='USDC'?balance!.usdc:balance!.native)){setNote(text('Đã nhận ','Received ')+asset);break}
   }
   bump(v=>v+1);
 };
 const connect=async()=>{await prompt(()=>external.connect());reload()};
 const create=async()=>{
   const v:any=await api.request('/source-wallet',{userToken:creds,source,recipient,create:true});
   if(v.challengeId)await prompt(()=>executeCircleChallenge(v.challengeId));
   reload();
 };
 const estimate=async()=>{
   let value=0n;try{value=parseUsdc(amount)}catch{fail('Nhập số USDC lớn hơn 0, tối đa 6 số lẻ.','Enter positive USDC with up to six decimal places.')}
   if(arcSource&&balance&&value>=BigInt(balance.usdc))fail('Chừa lại USDC để trả phí gas trên Arc.','Leave some USDC for Arc gas.');
   if(!balance||value>BigInt(balance.usdc)||!BigInt(balance.native))throw new BridgeSafetyError('BALANCE_LOW');
   const {AppKit}=await import('@circle-fin/app-kit');
   canonicalBridgeRoute(new AppKit(),{source,amount,recipient,sender},destination);current();
   const v:any=await api.request('/forward-fees',{source,destination,...(fast?{fastAmount:String(value)}:{})});
   if(!Number.isSafeInteger(v.high)||v.high<=0||v.high>9999999)throw Error();
   if(value<=BigInt(v.high))fail('Số tiền cần lớn hơn phí chuyển tiếp.','The amount must exceed the forwarding fee.');
   if(outputToken==='ETH'){
    const funds:any=await api.request('/source-balance',{source:destination,sender});
    if(!BigInt(funds.native))fail('Cần ETH ở mạng đích để trả gas khi đổi. Bạn vẫn có thể chọn nhận USDC.','Fund destination gas in ETH before swapping, or choose USDC delivery.');
    const rate:any=await api.request('/source-swap-price',{network:destination,input:'USDC',sender,amount:String(value-BigInt(v.high))});
    setEthEstimate(ethers.formatEther(rate.expected));
   }
   setQuote({fee:String(v.high),expires:Date.now()+60000});
 };
 const prove=async()=>{
   if(!quote||Date.now()>=quote.expires)throw Error();
   const provider=email?null:externalRef.current.getProvider();
   if(provider)await prompt(()=>assertExternal(provider,source,sender,true));
   const r=await api.create(crypto.randomUUID(),{source,sender,recipient,amount},{mode,fee:quote.fee,...(fast?{fast:true as const}:{}),...(destination==='Arc_Testnet'?{}:{destination}),...(outputToken==='USDC'?{}:{swapTo:outputToken})});
   const msg=serverBridgeMessage(r);
   let signature:string;
   if(provider){
     signature=String(await prompt(()=>provider.request({method:'personal_sign',params:[ethers.hexlify(ethers.toUtf8Bytes(msg)),sender]})));
   }else{
     const result:any=await api.request('/'+r.id+'/source-proof',{userToken:creds});
     signature=await prompt(()=>executeCircleMessageChallenge(result.challengeId));
   }
   if(ethers.verifyMessage(msg,signature).toLowerCase()!==sender)throw Error();
   const reserved=await api.authorize(r,signature);
   check(reserved);setQuote(null);await preview(reserved);
 };
 const preview=async(r:RecordRow)=>{
   const p=await api.request('/'+r.id+(retry?'/approval-retry':'/preview'),{});
   setPlan({...validateForwardPlan(r,p),expires:Date.now()+60000});
 };
 const dispatch=async(r:RecordRow,review:Plan&{expires?:number})=>{
   const {expires,...p}=review;
   if(!expires||expires<=Date.now()){setPlan(null);fail('Phí gas đã hết hạn. Kiểm tra lại phí.','Gas estimate expired. Review the fee again.')}
   setPlan(null);
   const provider=email?null:externalRef.current.getProvider();
   if(provider)await prompt(()=>assertExternal(provider,source,sender,true));
   if(Date.now()>=(expires??0))fail('Kiểm tra lại phí gas.','Review gas again.');
   setUnseen('');
   const next=await forwardReady(api,r,p,email?creds:undefined);
   check(next.record);
   let txHash:string;
   if(provider){
     if(provider!==externalRef.current.getProvider())throw new Error('SESSION');
     await assertExternal(provider,source,sender);current();
     txHash=String(await prompt(()=>provider.request({method:'eth_sendTransaction',params:[p.transaction]})));
   }else{
     const raw=await prompt(()=>executeCircleTransactionSignature(next.challengeId!));
     let signed;
     try{signed=signedForward(raw,p)}catch{throw new Error('CIRCLE_SIGNATURE_MISMATCH')}
     const latest=await api.get(r.id);
     if(latest.phase!=='RESERVED'||latest.revision!==next.record.revision||latest.writes.find(w=>w.id===p.writeId)?.state!=='REQUESTED')throw new BridgeSafetyError('BRIDGE_SESSION_CHANGED');
     txHash=signed.hash;
     try{localStorage.setItem(senderKey(p.writeId),txHash)}catch{}
     setHash(txHash);await broadcastSource(source,signed,current);
   }
   if(!isTxHash(txHash))throw Error();
   try{localStorage.setItem(senderKey(p.writeId),txHash)}catch{}
   current();setHash(txHash);setBridgeStage('checking');wait(true);
 };
 const f=record?.scope.forward||quote||(delivered?completed?.scope.forward:undefined);
 const canFund=!!balance&&!!sender&&!record;
 const disabled=busy||!!record||!!ethDelivery;
 const label=bridgeSources[source].label;
 const btn=(label:string,fn:()=>Promise<void>,secondary=false,off=false)=><button type="button" className={'btn '+(secondary?'btn-secondary':'btn-primary')} disabled={busy||off} onClick={()=>void run(fn)}>{label}</button>;
 const approved=!!record&&record.id===approvedRecord;
 const skipApproval=!!(burn||delivered||plan?.kind==='burn')&&!(record??completed)?.writes.some(w=>w.kind==='approve');
 const active=delivered?4:burn?pending&&!hash?1:bridgeStage==='forwarding'?3:2:approved||plan?.kind==='burn'?1:0;
 const attention=!!error||!waiting&&!!pending||waiting&&bridgeStage==='unavailable';
 const track=!!record||delivered||proving;
 const setup=!track&&!ethActive;
 const target=bridgeSources[destination].label;
 const details=waiting?<div className="bridge-progress">
   {bridgeStage==='unavailable'?text('Chưa đọc được trạng thái. Wallet sẽ tự kiểm tra lại.','Status unavailable. Wallet will check again.'):
    bridgeStage==='confirmations'?text('Đang chờ mạng xác nhận cuối cùng.','Waiting for network finality.'):
    bridgeStage==='forwarding'?text('Circle đang chuyển USDC.','Circle is forwarding USDC.'):
    text('Đang kiểm tra giao dịch.','Checking the transfer.')}
   {bridgeStage==='confirmations'&&progress&&progress.hash===record?.writes[record.writes.length-1]?.hash&&progress.block>progress.finalized&&
    <span>{text('Đã xác nhận đến block','Finalized through block')} {progress.finalized} / {progress.block}</span>}
   {!arcSource&&bridgeStage==='confirmations'&&(!progress||progress.finalized<progress.block)&&
    <span>{text('Có thể mất 15–19 phút hoặc lâu hơn.','This may take 15–19 minutes or longer.')}</span>}
   {burn&&fast&&<span>{text('Fast có thể chuyển tiền trước khi xác nhận cuối cùng.','Fast delivery can precede final confirmation.')}</span>}
  </div>:pending?text('Đối chiếu mã giao dịch trước khi tiếp tục.','Check the transaction hash before continuing.'):
   plan?text('Kiểm tra phí bên dưới trước khi ký.','Review gas below before signing.'):
   busy?text('Đang kiểm tra yêu cầu…','Checking request…'):text('Kiểm tra phí hoặc kết nối lại ví gửi.','Review gas or reconnect your source wallet.');
 const receipt=completed?.completion?.forwarded?.hash;
 const timeline=track&&!ethDelivery&&<BridgeTimeline from={source} to={destination} send={amount+' USDC'}
   receive={f?text('Tối thiểu ','Min. ')+usdc(parseUsdc(amount)-BigInt(f.fee))+' USDC':'USDC'}
   wallet={destination==='Arc_Testnet'?recipient:sender} provider={fast?'Circle CCTP Fast':'Circle CCTP'}
   steps={[...(sourceSwap?[text('Đổi ','Swapped ')+sourceSwap+' ETH → USDC']:[]),...(skipApproval?[]:[text('Cấp quyền USDC','Approve USDC')]),text('Ký lệnh gửi','Sign transfer'),text('Xác nhận trên ','Confirm on ')+label,text('Nhận USDC trên ','Receive USDC on ')+target,
    ...(outputToken!=='USDC'?[text('Đổi USDC sang ','Swap USDC to ')+outputToken]:[])]}
   active={active-Number(skipApproval)+Number(!!sourceSwap)} waiting={waiting&&!error} attention={attention} detail={delivered?text('Duyệt riêng tỷ giá và ký lệnh đổi.','Review and sign the swap separately.'):details}
   title={delivered?text('Đã nhận USDC','USDC received'):attention?text('Cần kiểm tra giao dịch','Check transfer status'):
    proving?text('Xác nhận ví gửi','Verify source wallet'):waiting?burn?text('Đang chuyển USDC','Transferring USDC'):text('Chờ xác nhận cấp quyền','Confirming approval'):
    active===1?text('Cần ký lệnh gửi','Transfer signature needed'):plan?text('Cần cấp quyền','Approval needed'):text('Kiểm tra phí','Review gas')}
   notice={delivered?text('USDC đã về ','USDC received on ')+target:
    waiting?burn?text('Đã gửi lệnh. Không gửi lại. Xem tiến trình trong Gửi & hoán đổi.','Submitted. Do not resend. Track under Transfers & swaps.'):
    text('Chưa chuyển USDC. Ví tự kiểm tra lại, không cần cấp quyền lần nữa.','No USDC sent. Status refreshes automatically. Do not approve again.'):undefined}
   links={<>{(record??completed)?.writes.map(w=>w.hash&&<a key={w.id} href={bridgeExplorer(w.kind,source,w.hash)} target="_blank" rel="noreferrer">{w.kind==='approve'?text('Cấp quyền','Approval'):text('Gửi','Send')} · {short(w.hash)}</a>)}
    {receipt&&<a href={bridgeExplorer('mint',source,receipt,destination)} target="_blank" rel="noreferrer">{text('Nhận','Receive')} · {short(receipt)}</a>}
    {burn&&progress?.relay&&progress.hash===burn.hash&&<a href={bridgeExplorer('mint',source,progress.relay,destination)} target="_blank" rel="noreferrer">{text('Circle đã chuyển tiếp · kiểm tra mạng đích','Forwarded by Circle · check destination')}</a>}</>}/>;
 if (startRoute?.native)return <section className="funding-panel bridge-forward">
  <NativeTracker key={startRoute.native.hash} initial={startRoute.native} {...{api,en,busy,run,refresh,recipient}}/>
  {error&&<div role="alert">{error}</div>}
 </section>;
 return <section className="funding-panel bridge-forward" aria-label={text('Chuyển tiếp tự động','Automatic forwarding')}>
   {timeline}
   {setup&&<>
   <div className="bridge-modes" role="group" aria-label={text('Ví gửi','Source wallet')}>
     {(['email','external'] as const).map(m=><button key={m} type="button" className="btn btn-secondary" aria-pressed={mode===m} disabled={disabled||m==='email'&&!eligible}
       onClick={()=>{if(mode!==m){setMode(m);reset()}}}>{m==='email'?text('Ví GroupDeal','GroupDeal wallet'):text('Ví bên ngoài','External wallet')}</button>)}
   </div>
   <div className="bridge-route">
    {(['from','to'] as const).map(side=>{
      const from=side==='from',chain=from?source:destination,asset=from?inputToken:outputToken;
      return <div key={side}>
        <label htmlFor={from?'funding-source':'bridge-destination'}>{from?text('Từ mạng','From network'):text('Đến mạng','To network')}</label>
        <select id={from?'funding-source':'bridge-destination'} value={chain} disabled={disabled} onChange={e=>changeNetwork(from,e.target.value as BridgeSource)}>
          {Object.entries(bridgeSources).map(([key,v])=><option key={key} value={key}>{v.label}</option>)}
        </select>
        <select aria-label={from?text('Token gửi','Source token'):text('Token nhận','Destination token')} disabled={disabled} value={asset}
          onChange={e=>{(from?setInputToken:setOutputToken)(e.target.value as Asset|'ETH');if(e.target.value!=='USDC'&&!(e.target.value==='ETH'&&(from?outputToken:inputToken)==='ETH'))(from?setOutputToken:setInputToken)('USDC');setDelivered(false);reload()}}>
          <option>USDC</option>{chain!=='Arc_Testnet'&&<option>ETH</option>}
          {chain==='Arc_Testnet'&&swap&&<><option>EURC</option><option>cirBTC</option></>}
        </select>
      </div>
    })}
   </div>
   {inputToken==='ETH'&&outputToken==='ETH'&&<p>{text('Ưu tiên chuyển ETH trực tiếp qua Relay đến cùng địa chỉ. Nếu không có tuyến, bạn có thể xem phương án qua USDC.','Try native ETH via Relay to the same address first. If unavailable, review a route via USDC.')}</p>}
   {!arcSource&&!(inputToken==='ETH'&&outputToken==='ETH')&&<label className="bridge-speed"><input type="checkbox" checked={fast} disabled={disabled} onChange={e=>{setFast(e.target.checked);setQuote(null);setError('')}}/><span>CCTP Fast<small>{text('Có thể thêm phí. Thời gian cấp quyền giữ nguyên.','Extra fees may apply. Approval time is unchanged.')}</small></span></label>}
   {inputToken==='ETH'&&outputToken!=='ETH'&&<p>{text('Đổi ETH sang USDC trên mạng gửi, sau đó duyệt phí bridge. Chừa ETH trả gas.','Swap ETH for USDC on the source, then review the bridge fee. Reserve ETH for gas.')}</p>}
   {outputToken==='ETH'&&inputToken!=='ETH'&&<p>{text('Nhận USDC trước. Để đổi sang ETH, cần ETH trả gas trên mạng đích và ký riêng.','Receive USDC first. Swapping requires destination ETH for gas and separate signatures.')}</p>}
   {inputToken!=='USDC'&&inputToken!=='ETH'&&<p>{text('Đổi trên Arc trước, sau đó bridge số USDC nhận được.','Swap on Arc first, then bridge the USDC received.')}</p>}
   {outputToken!=='USDC'&&outputToken!=='ETH'&&<p>{text('Nhận USDC trên Arc, sau đó duyệt tỷ giá riêng để đổi sang ','Receive USDC on Arc, then review a separate swap to ')}{outputToken}.</p>}
   {email&&arcSource&&!ethDelivery&&<p>{text('Ví bridge email có địa chỉ riêng. Chuyển USDC trên Arc tới địa chỉ gửi bên dưới trước khi bridge.','The email bridge wallet has its own address. Send Arc USDC to the source address below before bridging.')}</p>}
   </>}
   {authNeeded&&!burn&&<WalletCircleAuth en={en} onBusy={b=>{setBusy(b);onBusy(b);outside(b)}} onReady={()=>reload()}/>}
   {setup&&email&&!authNeeded&&!record&&!ethDelivery&&choices===null&&!error&&<p role="status">{text('Đang tìm ví email…','Looking up your email wallet…')}</p>}
   {setup&&email&&!record&&!ethDelivery&&!authNeeded&&choices?.length===0&&<>
    <p>{text('Một ví email dùng cho các mạng nguồn. Địa chỉ nhận trên Arc vẫn giữ nguyên.','One email wallet works across source networks. Your Arc address stays the same.')}</p>
    {btn(text('Tạo ví nguồn cho ','Create source wallet for ')+label,create)}
   </>}
   {!email&&!external.configured&&<p role="status">{text('Chưa cấu hình ví ngoài. Bạn có thể dùng ví email hoặc Testnet Faucet.','External wallets are unavailable. Use your email wallet or Testnet Faucet.')}</p>}
   {!email&&!external.connected&&!burn&&btn(text('Kết nối ví nguồn','Connect source wallet'),connect,false,!external.configured)}
   {setup&&email&&choices&&choices.length>1&&!record&&!ethDelivery&&<select aria-label={text('Địa chỉ gửi','Source address')} disabled={busy} value={selected} onChange={e=>{select(e.target.value);reload()}}>{choices.map(a=><option key={a}>{a}</option>)}</select>}
   {setup&&sender&&!ethDelivery&&<div className="bridge-source-funds">
     <strong>{text('Ví gửi','Source address')}</strong>
     <div className="funding-address"><span className="font-mono">{sender}</span>{btn(text('Chép','Copy'),async()=>{await navigator.clipboard.writeText(sender);setNote(text('Đã chép địa chỉ gửi.','Source address copied.'))},true)}</div>
     <div className="bridge-figures">{balance?<span>{usdc(balance.usdc)} USDC · {ethers.formatEther(balance.native)} {gasToken}</span>:<span>{readError?text('Chưa đọc được số dư','Balance unavailable'):text('Đang đọc số dư…','Loading balances…')}</span>}
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={()=>reload()}>{text('Cập nhật','Refresh')}</button></div>
     {canFund&&balance&&<>
       {email&&creds&&BigInt(balance.usdc)===0n&&btn(text('Nhận USDC thử nghiệm','Request test USDC'),()=>fund('USDC'),true)}
       {!arcSource&&email&&creds&&BigInt(balance.native)===0n&&btn(text('Nhận ETH thử nghiệm','Request test ETH'),()=>fund('ETH'),true)}
       <p>{text('Phí gas bằng ','Gas in ')}{gasToken} · {label}. <a href="https://faucet.circle.com/" target="_blank" rel="noreferrer">Circle Faucet · {label}</a></p>
     </>}
   </div>}
   {sender&&!authNeeded&&((inputToken==='ETH'&&!arcSource)||(ethDelivery&&destination!=='Arc_Testnet'))&&
     <BridgeEthSwap key={[sender,mode,source,destination,outputToken,fast,ethDelivery?.id].join(':')}
       network={(ethDelivery?destination:source) as Exclude<BridgeSource,'Arc_Testnet'>}
       native={inputToken==='ETH'&&outputToken==='ETH'}
       onTracking={setEthActive} origin={source} {...{api,email,sender,recipient,en,busy,prompt,run,current,destination,fast,refresh}}
       delivery={ethDelivery?{id:ethDelivery.id,amount:String(BigInt(ethDelivery.scope.amountBaseUnits)-BigInt(ethDelivery.scope.forward!.fee))}:undefined}
       onUSDC={(received,eth)=>{setSourceSwap(eth);setAmount(usdc(received));setInputToken('USDC');setNote(text('Đã đổi. Xem phí bridge cho số USDC nhận được.','Swapped. Review bridge fees for the USDC received.'));reload(true)}}/>}
   {setup&&inputToken==='USDC'&&<>
   <label htmlFor="funding-amount">{text('Số USDC cần bridge','USDC amount to bridge')}</label>
   <div className="bridge-figures"><input id="funding-amount" value={amount} disabled={disabled} inputMode="decimal" maxLength={30} onChange={e=>{setSourceSwap('');setAmount(e.target.value);setQuote(null);setError('')}}/>
     <button type="button" className="btn btn-secondary" disabled={disabled||arcSource||!balance||!BigInt(balance.usdc)} onClick={()=>{setSourceSwap('');setAmount(usdc(balance!.usdc));setQuote(null)}}>MAX</button></div>
   <dl><dt>{text('Đến','To')}</dt><dd>{bridgeSources[destination].label} · USDC</dd><dt>{text('Ví nhận','Recipient')}</dt><dd className="font-mono">{destination==='Arc_Testnet'?recipient:sender||'—'}</dd>
    {f&&<><dt>{text('Phí tối đa','Max fee')}</dt><dd>{usdc(f.fee)} USDC</dd>
     <dt>{text('Nhận tối thiểu','Minimum received')}</dt><dd><strong>{usdc(parseUsdc(amount)-BigInt(f.fee))} USDC</strong></dd></>}
   </dl>
   {destination!=='Arc_Testnet'&&<p>{text('USDC sẽ về cùng địa chỉ ví gửi trên mạng đích.','USDC goes to the source wallet address on the destination network.')}</p>}
   {quote&&outputToken==='ETH'&&ethEstimate&&<p>{text('Ước tính sau đổi','Estimated after swap')} · {ethEstimate} ETH · {text('Duyệt tỷ giá mới khi USDC đến.','Review a fresh rate on delivery.')}</p>}
   </>}
   {inputToken!=='USDC'&&inputToken!=='ETH'&&swap&&btn(text('Mở hoán đổi trên Arc','Open Arc swap'),async()=>swap(inputToken,'USDC',{destination,mode}))}
   {delivered&&outputToken!=='USDC'&&outputToken!=='ETH'&&swap&&btn(text('Đổi USDC sang ','Swap USDC to ')+outputToken,async()=>swap('USDC',outputToken))}
   {setup&&inputToken==='USDC'&&!record&&!quote&&!delivered&&!startRoute?.ethId&&btn(text('Xem phí bridge','Review bridge fees'),estimate,false,!balance||authNeeded||!sender)}
   {quote&&!record&&!proving&&<><p>{text('Ký xác nhận ví gửi trước. Bạn sẽ duyệt riêng từng giao dịch.','Sign to verify the source wallet. Review each transaction separately.')}</p>
     {btn(requote?text('Xác nhận ví gửi','Verify source wallet'):text('Xác nhận bridge','Confirm bridge'),async()=>{setProving(true);try{await prove()}finally{setProving(false)}})}</>}
   {record&&<>
    {retry&&!waiting&&!hash&&<p>{text('Chưa có mã giao dịch cấp quyền. Nếu chưa gửi, hãy kiểm tra lại phí để ký cùng lệnh. Bước này chưa chuyển USDC.','No approval hash yet. If you did not submit it, review gas to sign the same approval. This step does not send USDC.')}</p>}
    {pending&&!waiting&&<><label htmlFor="forward-hash">{text('Dán mã giao dịch đã gửi để đối chiếu. Không gửi lại.','Paste the submitted transaction hash to check it. Do not resend.')}</label>
     <input id="forward-hash" value={hash} onChange={e=>{setHash(e.target.value.trim());setUnseen('');setPlan(null);setError('')}}/></>}
    {!!record.writes.length&&btn(text('Kiểm tra giao dịch','Check transfer'),()=>inspect(record),true)}
    {!waiting&&!pending&&!burn&&renew&&<>
     <p>{record.writes.length?text('Đã cấp quyền. Lấy phí mới để tiếp tục với hạn mức hiện có.','Approved. Refresh fees to continue using your allowance.'):text('Phiên đã đổi. Kiểm tra lại phí trước khi ký.','Session changed. Review fees again before signing.')}</p>
     {btn(text('Tiếp tục với phí mới','Continue with updated fees'),async()=>{
       if(!email&&externalRef.current.address?.toLowerCase()!==sender)fail('Kết nối đúng ví gửi.','Connect the original source wallet.');
       const closed=await api.close(record,'stop-before-burn');
       current();setRequote(closed.id);onRecord(closed);setRecord(null);setHash('');setPlan(null);select(sender);
       await estimate();
     },false,authNeeded||!balance)}
    </>}
    {!waiting&&(retry||(!pending&&!renew))&&!burn&&!authNeeded&&<>
     {plan?<div className="funding-quote">
       <strong>{plan.kind==='approve'?text('Cấp quyền USDC cho Circle TokenMessenger','Approve USDC for Circle TokenMessenger'):text('Gửi USDC qua CCTP','Burn USDC via CCTP')}</strong>
       <p>{text('Gas tối đa','Maximum gas')} · {ethers.formatEther(BigInt(plan.transaction.gas)*BigInt(plan.transaction.gasPrice))} {gasToken}</p>
       <p className="font-mono">{plan.transaction.to}</p>
       {btn(plan.kind==='approve'?text('Duyệt cấp quyền','Confirm approval'):text('Xác nhận gửi USDC','Confirm USDC transfer'),()=>dispatch(record,plan))}
     </div>:btn(retry?text('Kiểm tra lại cấp quyền','Review approval again'):text('Kiểm tra phí giao dịch','Review transaction fee'),()=>preview(record))}
    </>}
    {!waiting&&!pending&&!burn&&<>
     {btn(text('Dừng trước khi gửi','Stop before sending'),async()=>finish(await api.close(record,'stop-before-burn')),true)}
    </>}
   </>}
   {delivered&&!ethDelivery&&!startRoute?.ethId&&btn(text('Bridge lần nữa','New bridge'),async()=>{setDelivered(false);setEthDelivery(null);setNote('');setAmount('1');reset()},true)}
   {record&&<MinimizeBridge/>}
   {busy&&!track&&!ethActive&&<p role="status">{text('Đang xử lý…','Working…')}</p>}
   {note&&!delivered&&<p role="status">{note}</p>}
   {error&&<div role="alert">{error}{!record&&<button type="button" className="btn btn-secondary" onClick={()=>reload()}>{text('Thử lại','Try again')}</button>}</div>}
   {setup&&!record&&!delivered&&inputToken==='USDC'&&!fast&&destination==='Arc_Testnet'&&outputToken==='USDC'&&external.configured&&<button type="button" className="btn btn-secondary" disabled={busy} onClick={manual}>{text('Tự nhận trên Arc bằng ví ngoài','Mint manually with an external wallet')}</button>}
 </section>;
}
