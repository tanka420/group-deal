import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ethers} from 'ethers';
import {useAuth} from '../context/AuthContext';
import {useExternalWallet} from '../context/ExternalWalletContext';
import {WalletCircleAuth} from './WalletCircleAuth';
import {BridgeServerClient,serverBridgeMessage,type ServerBridgeRecord as RecordRow} from '../services/bridgeServer';
import {assertExternal,broadcastSource,forwardReady,signedForward,validateForwardPlan,type Plan} from '../services/bridgeForward';
import {canonicalBridgeRoute,bridgeExplorer,BridgeSafetyError,isTxHash} from '../services/bridgeRecovery';
import {bridgeSources,parseUsdc,type BridgeSource} from '../services/paymentSafety';
import {signerHoldMessage} from '../services/signerHoldMessage';
import {messageText} from '../utils/uiMessage';

type Mode='email'|'external';
type Balance={usdc:string;native:string};
type Props={renewRecord?:string;recipient:string;en:boolean;initial:RecordRow|null;required?:string;dialog:React.RefObject<HTMLDialogElement|null>;
 onRecord:(r:RecordRow)=>void;onBusy:(value:boolean)=>void;refresh:()=>Promise<unknown>;manual:()=>void};
const usdc=(n:string|bigint)=>ethers.formatUnits(n,6);
const senderKey=(id:string)=>'gd_forward_hash:'+id;
function waitingForHash(id:string){try{return !!localStorage.getItem(senderKey(id))}catch{return false}}
const short=(address:string)=>address.slice(0,8)+'…'+address.slice(-6);
const validAddress=(x:string)=>ethers.isAddress(x)&&x!==ethers.ZeroAddress;
const humanError=(vi:string,en:string)=>({vi,en});

export function ForwardBridge({renewRecord,recipient,en,initial,required,dialog,onRecord,onBusy,refresh,manual}:Props){
 const text=(vi:string,english:string)=>en?english:vi;
 const {user,token,circleCredentials,executeCircleChallenge,executeCircleMessageChallenge,executeCircleTransactionSignature,getSessionEpoch}=useAuth();
 const external=useExternalWallet(),externalRef=useRef(external);externalRef.current=external;
 const eligible=user?.circleWallet?.address.toLowerCase()===recipient;
 const prior=initial?.phase==='RESERVED'?initial:null;
 const [record,setRecord]=useState<RecordRow|null>(prior);
 const [source,setSource]=useState<BridgeSource>(prior?.scope.source??'Base_Sepolia');
 const [mode,setMode]=useState<Mode>(prior?.scope.forward?.mode??(eligible?'email':'external'));
 const [amount,setAmount]=useState(prior?usdc(prior.scope.amountBaseUnits):required||'1');
 const [choices,setChoices]=useState<string[]|null>(null),[selected,select]=useState('');
 const email=mode==='email',creds=circleCredentials?.userToken;
 const sender=record?.scope.sender??(email?selected:external.address?.toLowerCase()??'');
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
   if(r.scope.forward?.mode!==mode||r.scope.source!==source||r.scope.sender!==sender||r.scope.amountBaseUnits!==parseUsdc(amount).toString())throw new BridgeSafetyError('BRIDGE_SESSION_CHANGED');
   setQuote(null);setRecord(r);onRecord(r);
 };
 const fail=(vi:string,english:string):never=>{throw humanError(vi,english)};
 const authNeeded=email&&!creds;
 useEffect(()=>{if(email&&creds&&dialog.current&&!dialog.current.open&&!flight.current){
   dialog.current.showModal();setBusy(false);onBusy(false);
 }},[creds,email]);
 const outside=(value:boolean)=>{const d=dialog.current;if(value&&d?.open)d.close();else if(!value&&alive.current&&d?.isConnected&&!d.open)d.showModal()};
 const prompt=async<T,>(action:()=>Promise<T>)=>{current();outside(true);try{const result=await action();current();return result}finally{outside(false)}};
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const status=(code:string)=>{
   const hold=signerHoldMessage(code);if(hold)return messageText(hold,en?'en':'vi');
   if(code.includes('NONCE_CHANGED'))return text('Ví đã có giao dịch hoặc đã cấp quyền. Hãy kiểm tra mã giao dịch trước khi tiếp tục.','The wallet has activity or an allowance. Check the transaction hash before continuing.');
   if(code.includes('GAS_CHANGED'))return text('Phí gas đã thay đổi. Kiểm tra lại phí trước khi ký.','Gas changed. Review the fee again before signing.');
   if(code.includes('FEE_CHANGED'))return text('Phí đã đổi. Dừng trước khi gửi và lấy báo giá mới.','Fees changed. Stop before burning and request a new quote.');
   if(code.includes('BALANCE_LOW'))return text('Thiếu USDC hoặc ETH ở mạng nguồn. Kiểm tra lại số dư.','Check your source USDC and ETH balances.');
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
     try{const latest=await api.current();if(latest?.phase==='RESERVED'&&latest.scope.forward){check(latest);wait(!latest.writes.some(w=>w.state==='REQUESTED')&&!!latest.writes.length)}}catch{}
   }finally{flight.current=false;if(alive.current){setBusy(false);onBusy(false)}}
 };
 const reload=()=>{setQuote(null);setError('');setPlan(null);if(email&&!record&&!selected)refreshInventory(v=>v+1);else bump(v=>v+1)};
 const reset=()=>{setChoices(null);select('');setBalance(null);setNote('');reload()};
 useEffect(()=>{
   let active=true;
   if(email&&creds&&!record){
     setChoices(null);
     void api.request('/source-wallet',{source,userToken:creds,recipient,create:false}).then((result:any)=>{
       if(!active)return;
       if(!Array.isArray(result.addresses)||!result.addresses.every(validAddress))throw Error();
       setChoices(result.addresses);select(old=>result.addresses.includes(old)?old:result.addresses[0]||'');
     }).catch(()=>{if(active)setError(status('CIRCLE'))});
   }
   return()=>{active=false};
 },[source,email,creds,recipient,inventoryVersion,record?.id]);
 useEffect(()=>{
   let active=true;setBalance(null);setReadError(false);setQuote(null);
   if(sender&&validAddress(sender))void api.request('/source-balance',{source,sender}).then((b:any)=>{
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
 const pending=record?.writes.find(w=>w.state==='REQUESTED');
 const [unseen,setUnseen]=useState('');
 const retry=email&&pending?.kind==='approve'&&((!hash&&!waitingForHash(pending.id))||unseen===pending.id);
 const renew=record&&record.id===renewRecord;
 const burn=record?.writes.find(w=>w.kind==='burn');
 const [waiting,wait]=useState(Boolean(prior?.writes.length));
 const finish=async(r:RecordRow)=>{
   current();onRecord(r);setRecord(null);wait(false);setPlan(null);setHash('');
   setNote(r.completion?.outcome==='MINTED'?text('Đã xác nhận USDC về Arc.','USDC received on Arc.'):text('Đã đóng lượt bridge. Kiểm tra hạn mức USDC nếu bạn đã cấp quyền.','Bridge closed. Check your USDC allowance if you approved spending.'));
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
       wait(false);setNote(text('Đã xác nhận cấp quyền. Kiểm tra phí gửi USDC.','Approval finalized. Review the transfer fee.'));return;
     }
     wait(true);
   }catch(e){if(e instanceof BridgeSafetyError&&/PENDING|READ_UNAVAILABLE/.test(e.code)){wait(true);return}throw e}
 };
 useEffect(()=>{
   if(!record||!waiting||busy||error)return;
   const t=setTimeout(()=>void run(()=>inspect(record)),pending?2500:18000);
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
   if(!balance||value>BigInt(balance.usdc)||!BigInt(balance.native))throw new BridgeSafetyError('BALANCE_LOW');
   const {AppKit}=await import('@circle-fin/app-kit');
   canonicalBridgeRoute(new AppKit(),{source,amount,recipient,sender});current();
   const v:any=await api.request('/forward-fees',{source});
   if(!Number.isSafeInteger(v.high)||v.high<=0||v.high>9999999)throw Error();
   if(value<=BigInt(v.high))fail('Số tiền cần lớn hơn phí chuyển tiếp.','The amount must exceed the forwarding fee.');
   setQuote({fee:String(v.high),expires:Date.now()+60000});
 };
 const prove=async()=>{
   if(!quote||Date.now()>=quote.expires)throw Error();
   const provider=email?null:externalRef.current.getProvider();
   if(provider)await prompt(()=>assertExternal(provider,source,sender,true));
   const r=await api.create(crypto.randomUUID(),{source,sender,recipient,amount},{mode,fee:quote.fee});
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
   current();setHash(txHash);wait(true);
 };
 const f=record?.scope.forward||quote;
 const canFund=!!balance&&!!sender&&!record;
 const disabled=busy||!!record;
 const label=bridgeSources[source].label;
 const btn=(label:string,fn:()=>Promise<void>,secondary=false,off=false)=><button type="button" className={'btn '+(secondary?'btn-secondary':'btn-primary')} disabled={busy||off} onClick={()=>void run(fn)}>{label}</button>;
 return <section className="funding-panel bridge-forward" aria-label={text('Chuyển tiếp tự động','Automatic forwarding')}>
   <div className="bridge-modes" role="group" aria-label={text('Ví gửi','Source wallet')}>
     {(['email','external'] as const).map(m=><button key={m} type="button" className="btn btn-secondary" aria-pressed={mode===m} disabled={disabled||m==='email'&&!eligible}
       onClick={()=>{if(mode!==m){setMode(m);reset()}}}>{m==='email'?text('Ví GroupDeal','GroupDeal wallet'):text('Ví bên ngoài','External wallet')}</button>)}
   </div>
   <label htmlFor="funding-source">{text('Từ mạng','From network')}</label>
   <select id="funding-source" value={source} disabled={disabled} onChange={e=>{setSource(e.target.value as BridgeSource);reset()}}>
    {Object.entries(bridgeSources).map(([key,v])=><option key={key} value={key}>{v.label}</option>)}
   </select>
   {authNeeded&&!burn&&<WalletCircleAuth en={en} onBusy={b=>{setBusy(b);onBusy(b);outside(b)}} onReady={reload}/>}
   {email&&!authNeeded&&!record&&choices===null&&!error&&<p role="status">{text('Đang tìm ví email…','Looking up your email wallet…')}</p>}
   {email&&!record&&!authNeeded&&choices?.length===0&&<>
    <p>{text('Một ví email dùng cho cả ba mạng nguồn. Địa chỉ nhận trên Arc vẫn giữ nguyên.','One email wallet works across all three source networks. Your Arc address stays the same.')}</p>
    {btn(text('Tạo ví nguồn cho ','Create source wallet for ')+label,create)}
   </>}
   {!email&&!external.configured&&<p role="status">{text('Chưa cấu hình ví ngoài. Bạn có thể dùng ví email hoặc Testnet Faucet.','External wallets are unavailable. Use your email wallet or Testnet Faucet.')}</p>}
   {!email&&!external.connected&&!burn&&btn(text('Kết nối ví nguồn','Connect source wallet'),connect,false,!external.configured)}
   {email&&choices&&choices.length>1&&!record&&<select aria-label={text('Địa chỉ gửi','Source address')} disabled={busy} value={selected} onChange={e=>{select(e.target.value);reload()}}>{choices.map(a=><option key={a}>{a}</option>)}</select>}
   {sender&&<div className="bridge-source-funds">
     <strong>{text('Ví gửi','Source address')}</strong>
     <div className="funding-address"><span className="font-mono">{sender}</span>{btn(text('Chép','Copy'),async()=>{await navigator.clipboard.writeText(sender);setNote(text('Đã chép địa chỉ gửi.','Source address copied.'))},true)}</div>
     <div className="bridge-figures">{balance?<span>{usdc(balance.usdc)} USDC · {ethers.formatEther(balance.native)} ETH</span>:<span>{readError?text('Chưa đọc được số dư','Balance unavailable'):text('Đang đọc số dư…','Loading balances…')}</span>}
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={reload}>{text('Cập nhật','Refresh')}</button></div>
     {canFund&&balance&&<>
       {email&&creds&&BigInt(balance.usdc)===0n&&btn(text('Nhận USDC thử nghiệm','Request test USDC'),()=>fund('USDC'),true)}
       {email&&creds&&BigInt(balance.native)===0n&&btn(text('Nhận ETH thử nghiệm','Request test ETH'),()=>fund('ETH'),true)}
       <p>{text('Gas bằng ETH trên ','Gas in ETH on ')}{label}. <a href="https://faucet.circle.com/" target="_blank" rel="noreferrer">Circle Faucet · {label}</a></p>
     </>}
   </div>}
   <label htmlFor="funding-amount">{text('Số USDC cần bridge','USDC amount to bridge')}</label>
   <div className="bridge-figures"><input id="funding-amount" value={amount} disabled={disabled} inputMode="decimal" maxLength={30} onChange={e=>{setAmount(e.target.value);setQuote(null);setError('')}}/>
     <button type="button" className="btn btn-secondary" disabled={disabled||!balance||!BigInt(balance.usdc)} onClick={()=>{setAmount(usdc(balance!.usdc));setQuote(null)}}>MAX</button></div>
   <dl><dt>{text('Đến','To')}</dt><dd>Arc Testnet</dd><dt>{text('Ví nhận','Recipient')}</dt><dd className="font-mono">{recipient}</dd>
    {f&&<><dt>{text('Phí tối đa','Max fee')}</dt><dd>{usdc(f.fee)} USDC</dd>
     <dt>{text('Nhận tối thiểu','Minimum received')}</dt><dd><strong>{usdc(parseUsdc(amount)-BigInt(f.fee))} USDC</strong></dd></>}
   </dl>
   <p>{text('Circle chuyển USDC về Arc sau khi mạng nguồn xác nhận. Ví nhận không cần có sẵn USDC.','Circle delivers USDC after source finality. The Arc wallet can start empty.')}</p>
   {!record&&!quote&&btn(text('Xem phí bridge','Review bridge fees'),estimate,false,!balance||authNeeded||!sender)}
   {quote&&!record&&<><p>{text('Ký xác nhận ví gửi trước. Bạn sẽ duyệt riêng từng giao dịch.','Sign to verify the source wallet. Review each transaction separately.')}</p>
     {btn(text('Xác nhận ví gửi','Verify source wallet'),prove)}</>}
   {record&&<>
    {record.writes.map(w=><div key={w.id}>{w.kind==='approve'?text('Cấp quyền','Approval'):text('Gửi USDC','Send USDC')} · {w.hash?<a href={bridgeExplorer(w.kind,source,w.hash)} target="_blank" rel="noreferrer">{short(w.hash)}</a>:text('Chưa xác nhận','Unconfirmed')}</div>)}
    {waiting&&<p role="status">{text('Đang kiểm tra giao dịch. Bạn có thể đóng và mở lại Wallet.','Checking the transfer. You can close and reopen Wallet.')}</p>}
    {retry&&!waiting&&!hash&&<p>{text('Chưa có mã giao dịch cấp quyền. Nếu chưa gửi, hãy kiểm tra lại phí để ký cùng lệnh. Bước này chưa chuyển USDC.','No approval hash yet. If you did not submit it, review gas to sign the same approval. This step does not send USDC.')}</p>}
    {pending&&!waiting&&<><label htmlFor="forward-hash">{text('Dán mã giao dịch đã gửi để đối chiếu. Không gửi lại.','Paste the submitted transaction hash to check it. Do not resend.')}</label>
     <input id="forward-hash" value={hash} onChange={e=>{setHash(e.target.value.trim());setUnseen('');setPlan(null);setError('')}}/></>}
    {!!record.writes.length&&btn(text('Kiểm tra giao dịch','Check transfer'),()=>inspect(record),true)}
    {!waiting&&!pending&&!burn&&renew&&<p>{text('Phiên cũ đã kết thúc. Đóng lệnh này rồi tạo bridge mới. Hạn mức đã cấp vẫn dùng được.','The previous session ended. Close this request and start a new bridge. Existing approval remains available.')}</p>}
    {!waiting&&(retry||(!pending&&!renew))&&!burn&&!authNeeded&&<>
     {plan?<div className="funding-quote">
       <strong>{plan.kind==='approve'?text('Cấp quyền USDC cho Circle TokenMessenger','Approve USDC for Circle TokenMessenger'):text('Gửi USDC qua CCTP','Burn USDC via CCTP')}</strong>
       <p>{text('Gas tối đa','Maximum gas')} · {ethers.formatEther(BigInt(plan.transaction.gas)*BigInt(plan.transaction.gasPrice))} ETH</p>
       <p className="font-mono">{plan.transaction.to}</p>
       {btn(plan.kind==='approve'?text('Duyệt cấp quyền','Confirm approval'):text('Xác nhận gửi USDC','Confirm USDC transfer'),()=>dispatch(record,plan))}
     </div>:btn(retry?text('Kiểm tra lại cấp quyền','Review approval again'):text('Kiểm tra phí giao dịch','Review transaction fee'),()=>preview(record))}
    </>}
    {!waiting&&!pending&&!burn&&<>
     {btn(text('Dừng trước khi gửi','Stop before sending'),async()=>finish(await api.close(record,'stop-before-burn')),true)}
    </>}
   </>}
   {busy&&<p role="status">{text('Đang xử lý…','Working…')}</p>}
   {note&&<p role="status">{note}</p>}
   {error&&<div role="alert">{error}{!record&&<button type="button" className="btn btn-secondary" onClick={reload}>{text('Thử lại','Try again')}</button>}</div>}
   {!record&&external.configured&&<button type="button" className="btn btn-secondary" disabled={busy} onClick={manual}>{text('Tự nhận trên Arc bằng ví ngoài','Mint manually with an external wallet')}</button>}
 </section>;
}
