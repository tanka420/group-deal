import {WalletActivity} from '../components/WalletActivity';
import {TransactionHistory} from '../components/TransactionHistory';
import {useCursorPage} from '../hooks/useCursorPage';
import {ListPagination} from '../components/ListPagination';
import {dateTime} from '../utils/dateTime';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ethers} from 'ethers';
import {ArrowDownLeft,ArrowUpRight,RefreshCw,Check,Copy,Eye,EyeOff,ArrowLeftRight,Repeat2,ChevronRight,Info} from 'lucide-react';
import {useAuth} from '../context/AuthContext';
import {useWeb3} from '../context/Web3Context';
import {useLanguage} from '../context/LanguageContext';
import {WalletManager} from '../components/WalletManager';
import {WalletSwap} from '../components/WalletSwap';
import {useWalletBridge} from '../context/BridgeHost';
import {FundingModal, type FundingMethod} from '../components/FundingModal';
import {DialogSurface} from '../components/DialogSurface';
import {WalletFlowReview} from '../components/WalletFlowReview';
import {SignedOutPage} from '../components/SignedOutPage';
import {WalletReceive} from '../components/WalletReceive';
import {ARC_WALLET_TOKENS,parseWalletAmount,formatWalletAmount,type ArcWalletToken} from '../../../shared/arcWallet.mjs';
import {WalletUiError,readWalletOperation,walletRequest,walletError,walletState,type WalletOperation,type WalletBalances} from '../services/walletFlow';
import '../styles/wallet.css';

import {bridgeExplorer,isTxHash} from '../services/bridgeRecovery';
import {NativeBridgeHistory,nativeRows,trackingKey} from '../components/NativeBridgeHistory';
import {BridgeServerClient} from '../services/bridgeServer';
import {bridgeSources,type BridgeSource} from '../services/paymentSafety';

type BridgeActivity={kind:'BRIDGE';id:string;principal:string;createdAt:number;amount:string;source:BridgeSource;destination?:BridgeSource;swapTo?:'EURC'|'cirBTC'|'ETH';
 outcome:'APPROVING'|'TRANSFERRING'|'MINTED'|'CANCELLED'|'NO_BURN';approval?:string;burn?:string;mint?:string};
function activity(item:unknown,userId:string):WalletOperation|BridgeActivity{
 if(!item||typeof item!=='object'||!('kind' in item)||item.kind!=='BRIDGE')return readWalletOperation(item,userId);
 const r=item as BridgeActivity&{accountId:string};
 if(r.accountId!==userId||!/^([a-f0-9-]{36})$/.test(r.id)||!ethers.isAddress(r.principal)||!Number.isSafeInteger(r.createdAt)||r.createdAt<0||
    r.destination!==undefined&&(!Object.prototype.hasOwnProperty.call(bridgeSources,r.destination)||r.destination===r.source)||r.swapTo!==undefined&&!['EURC','cirBTC','ETH'].includes(r.swapTo)||!Object.prototype.hasOwnProperty.call(bridgeSources,r.source)||typeof r.amount!=='string'||!/^[1-9]\d{0,77}$/.test(r.amount)||BigInt(r.amount)>=2n**256n||
    !['APPROVING','TRANSFERRING','MINTED','CANCELLED','NO_BURN'].includes(r.outcome)||
    [r.approval,r.burn,r.mint].some(h=>h!==undefined&&!isTxHash(h)))throw new WalletUiError('WALLET_RESPONSE_INVALID');
 return r;
}
type History={operations:unknown[];pagination:{nextCursor:string|null}};
export function WalletPage({onOpenAuth}:{onOpenAuth:()=>void}){
 const {user,token,getSessionEpoch}=useAuth(),{account,walletMode}=useWeb3(),{language}=useLanguage(),en=language==='en',text=(vi:string,eng:string)=>en?eng:vi;
 const [activityView,setActivityView]=useState<'TRADES'|'TRANSFERS'|'RECOVERY'>('TRADES'),[allWallets,setAllWallets]=useState(false),pager=useCursorPage(JSON.stringify([user?.id,token,account,allWallets]));
 const [swap,setSwap]=useState(false),[receive,setReceive]=useState(false),[send,setSend]=useState(false);
 const [pair,setPair]=useState<[ArcWalletToken,ArcWalletToken]>();
 const bridge=useWalletBridge();
 type ReturnRoute={destination:BridgeSource;ethId?:string;mode:'email'|'external'};
 const [returnRoute,setReturnRoute]=useState<ReturnRoute>();
 const openBridge=(route?:React.ComponentProps<typeof FundingModal>['startRoute'])=>{setReturnRoute(undefined);bridge.open(FundingModal,route)};
 const bridgeSwap=(from:ArcWalletToken,to:ArcWalletToken,route?:ReturnRoute)=>{setReturnRoute(route);setFunding(null);setPair([from,to]);setSwap(true);void load()};
 const [funding,setFunding]=useState<FundingMethod|null>(null);
 useEffect(()=>{setFunding(null);setReturnRoute(undefined);setPair(undefined)},[token,user?.id,account]);
 const [balances,setBalances]=useState<WalletBalances|null>(null),[history,setHistory]=useState<Array<WalletOperation|BridgeActivity>>([]),[cursor,setCursor]=useState<string|null>(null),[loading,setLoading]=useState(false),[loadingMore,setLoadingMore]=useState(false),[readError,setReadError]=useState(''),[balanceError,setBalanceError]=useState('');
 const [sendAmount,setSendAmount]=useState(''),[recipient,setRecipient]=useState(''),[sendError,setSendError]=useState('');
 const [sendFields,setSendFields]=useState<{recipient?:'REQUIRED'|'INVALID'|'SELF';amount?:boolean}>({}),sendButton=useRef<HTMLButtonElement>(null),receiveButton=useRef<HTMLButtonElement>(null),recipientInput=useRef<HTMLInputElement>(null),sendAmountInput=useRef<HTMLInputElement>(null);
 const recipientError=sendFields.recipient==='REQUIRED'?text('Nhập địa chỉ người nhận.','Enter a recipient address.'):sendFields.recipient==='SELF'?text('Chọn địa chỉ khác với ví đang gửi.','Choose an address other than the sending wallet.'):sendFields.recipient?text('Nhập địa chỉ ví EVM hợp lệ, khác địa chỉ 0.','Enter a valid EVM wallet address other than the zero address.'):'';
 const amountError=sendFields.amount?text('Nhập số lượng USDC lớn hơn 0, dùng dấu chấm và tối đa 6 số thập phân.','Enter a positive USDC amount using a decimal point and up to 6 decimals.'):'';
 const [reviewPreview,setReviewPreview]=useState(false),[review,setReview]=useState<WalletOperation|null>(null),[quoting,setQuoting]=useState(false),locked=useRef(false),readSequence=useRef(0),alive=useRef(true),generation=useRef(0),scope=useRef({token,userId:user?.id,account,epoch:getSessionEpoch()});
 if(scope.current.token!==token||scope.current.userId!==user?.id||scope.current.account!==account||scope.current.epoch!==getSessionEpoch())generation.current++;scope.current={token,userId:user?.id,account,epoch:getSessionEpoch()};
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
 const capture=()=>{const own=generation.current;return()=>alive.current&&own===generation.current;};
 const usable=Boolean(user&&token&&account&&ethers.isAddress(account));
 const remember=(r:WalletOperation)=>setHistory(rows=>rows.map(v=>v.id===r.id?r:v));
 const load=async(more=false)=>{if(!user||!token||!account)return;const current=capture(),sequence=++readSequence.current,next=pager.cursor;const params=new URLSearchParams({includeBridge:"1"});if(next)params.set('cursor',next);if(!allWallets)params.set('principal',account);setHistory([]);setCursor(null);more?setLoadingMore(true):setLoading(true);setReadError('');
  const results=await Promise.allSettled([walletRequest<History>(token,'/?'+params),...(more?[]:[walletRequest<WalletBalances>(token,'/balances')])]);if(!current()||sequence!==readSequence.current)return;
  try{const result=results[0];if(result.status==='rejected')throw result.reason;const page=result.value as History;if(!Array.isArray(page.operations)||!page.pagination||page.pagination.nextCursor!==null&&typeof page.pagination.nextCursor!=='string')throw new WalletUiError('WALLET_RESPONSE_INVALID');const rows=page.operations.map(r=>activity(r,user.id));if(rows.length>20||!allWallets&&rows.some(r=>r.principal!==account.toLowerCase()))throw new WalletUiError('WALLET_RESPONSE_INVALID');setHistory(rows);setCursor(page.pagination.nextCursor);}catch(e){setReadError(walletError(e,en));}
  if(!more){const result=results[1];try{if(result?.status!=='fulfilled')throw result?.status==='rejected'?result.reason:new Error();const b=result.value as WalletBalances;if(b.chainId!==5042002||b.principal!==account.toLowerCase()||!Array.isArray(b.tokens)||b.tokens.length!==3||b.tokens.some((t,i)=>{const expected=Object.values(ARC_WALLET_TOKENS)[i];return t.symbol!==expected.symbol||t.address!==expected.address||t.decimals!==expected.decimals||!/^\d{1,78}$/.test(t.balance)||BigInt(t.balance)>=2n**256n;}))throw new WalletUiError('WALLET_RESPONSE_INVALID');setBalances(b);setBalanceError('');}catch{setBalances(null);setBalanceError(text('Chưa đọc được số dư. Tải lại để cập nhật.','Balances unavailable. Refresh to update.'));}}
  setLoading(false);setLoadingMore(false);
 };
 useEffect(()=>{setLoading(false);setLoadingMore(false);setBalances(null);setHistory([]);setCursor(null);setReview(null);setReceive(false);setSend(false);setSwap(false);setSendAmount('');setRecipient('');setSendError('');setSendFields({});setReadError('');setBalanceError('');return()=>{generation.current++;};},[token,user?.id,account]);
 useLayoutEffect(()=>usable?bridge.bind({refresh:load,swap:bridgeSwap}):undefined);
 useEffect(()=>{if(usable)void load();},[token,user?.id,account,pager.cursor,allWallets]);
 // Only reconcile a broadcast, automatically forwarded burn. The server
 // rechecks both receipts on close. No signer or transaction retry is involved.
 const inFlight=history.find((r):r is BridgeActivity=>'kind' in r&&r.outcome==='TRANSFERRING'&&!!r.burn&&r.principal===account?.toLowerCase());
 useEffect(()=>{
  if(!inFlight||!usable||!token||!user||!account||funding||bridge.active)return;
  const pending=inFlight,current=capture(),controller=new AbortController();
  const active=()=>current()&&!controller.signal.aborted;
  const api=new BridgeServerClient(token,user.id,account,()=>{if(!active())throw Error('Session changed')},
   (url,options)=>fetch(url,{...options,signal:AbortSignal.any([controller.signal,...(options?.signal?[options.signal]:[])])}));
  let timer:ReturnType<typeof setTimeout>;
  async function check(){
   if(!active())return;
   try{
    if(document.hidden)return;
    const record=await api.get(pending.id);
    if(!record.scope.forward||record.writes.find(w=>w.kind==='burn')?.hash!==pending.burn)return;
    if(record.phase==='RESERVED'){
     const result=await api.inspect(record);
     if(result.state!=='MINTED'&&result.state!=='NO_BURN')return;
     await api.close(record,'complete');
    }else if(record.phase!=='CLOSED')return;
    if(active())await load();
   }catch{/* Leave the pending row intact on finality delays or RPC outages. */}
   finally{if(active())timer=setTimeout(check,30000)}
  }
  timer=setTimeout(check,750);
  return()=>{controller.abort();clearTimeout(timer)};
 },[inFlight,usable,token,user?.id,account,funding,bridge.active]);
 const quote=async()=>{if(locked.current||!user||!token||!account)return;
  const fields:typeof sendFields={};
  if(!recipient)fields.recipient='REQUIRED';else if(!ethers.isAddress(recipient)||recipient.toLowerCase()===ethers.ZeroAddress)fields.recipient='INVALID';else if(recipient.toLowerCase()===account.toLowerCase())fields.recipient='SELF';
  try{if(parseWalletAmount(sendAmount,'USDC')<=0n)fields.amount=true;}catch{fields.amount=true;}
  setSendFields(fields);setSendError('');if(fields.recipient||fields.amount){(fields.recipient?recipientInput:sendAmountInput).current?.focus();return;}
  locked.current=true;setQuoting(true);const current=capture();try{const operation=readWalletOperation(await walletRequest(token,'/preview',{requestId:crypto.randomUUID(),intent:{kind:'SEND',recipient:recipient.toLowerCase(),amount:sendAmount}}),user.id);if(!current())return;if(operation.principal!==account.toLowerCase())throw new WalletUiError('WALLET_SCOPE_CHANGED');setReviewPreview(true);setSend(false);setReview(operation);}catch(e){if(current())setSendError(walletError(e,en));}finally{locked.current=false;if(alive.current)setQuoting(false);}};
 const balance=(symbol:ArcWalletToken)=>{const token=balances?.tokens.find(t=>t.symbol===symbol);return token?formatWalletAmount(BigInt(token.balance),symbol):'—';};
 const stateLabel=(r:WalletOperation)=>{if(r.quote.kind==='SWAP'&&r.steps.some(s=>s.state==='CONFIRMED')&&r.steps.some(s=>s.state==='PLANNED')&&r.steps.every(s=>s.state==='CONFIRMED'||s.state==='PLANNED'))return text('Đã cấp quyền · chưa hoán đổi','Approved · swap not started');const state=walletState(r);return state==='CONFIRMED'?text('Đã xác minh','Verified'):state==='REVERTED'?text('Thất bại trên chain','Reverted on chain'):state==='QUOTED'?text('Chưa ký','Unsigned'):state==='SUBMITTED'?text('Chờ biên nhận','Receipt pending'):text('Cần kiểm tra kết quả','Result needs checking');};
 const [hidden,setHidden]=useState(false),[copyState,setCopyState]=useState<'copied'|'manual'>();
 useEffect(()=>setCopyState(undefined),[account,user?.id]);
 useEffect(()=>{
  if(copyState!=='copied')return;
  const timer=setTimeout(()=>setCopyState(undefined),2400);
  return()=>clearTimeout(timer);
 },[copyState]);
 const copyWallet=async()=>{
  if(!account)return;
  const current=capture();
  try{await navigator.clipboard.writeText(account);if(current())setCopyState('copied')}
  catch{if(current())setCopyState('manual')}
 };
 const visibilityLabel=hidden?text('Hiện số dư','Show balances'):text('Ẩn số dư','Hide balances');
 const refreshLabel=loading?text('Đang cập nhật…','Updating…'):text('Cập nhật số dư và hoạt động','Refresh balances and activity');
 const shown=(symbol:ArcWalletToken)=>hidden?'••••••':balance(symbol);
 const emptyUsdc=balances?.principal===account?.toLowerCase() && balances?.tokens.some(t=>t.symbol==='USDC'&&BigInt(t.balance)===0n);
 if(!user||!token)return <SignedOutPage title={text('Ví của tôi','My wallet')} description={text('Đăng nhập để xem và quản lý ví của bạn.','Sign in to view and manage your wallet.')} onOpenAuth={onOpenAuth}/>;
 return <section className="wallet-page">
  <header className="catalog-heading buyer-page-heading wallet-heading">
   <h1>{text('Ví của tôi','My wallet')}</h1>
   <span className="wallet-network"><span aria-hidden="true">A</span>Arc Testnet · {text('Tiền thử nghiệm','Test tokens')}</span>
  </header>
  <div className="wallet-workspace">
   <section className="glass-card wallet-summary" data-balances-hidden={hidden||undefined} aria-labelledby="wallet-balance-title">
    <div className="wallet-overview">
     <div className="wallet-payment">
      <div className="wallet-card-heading">
       <h2 id="wallet-balance-title">{text('Số dư thanh toán','Payment balance')}</h2>
       <button type="button" className="wallet-tool" aria-label={visibilityLabel} title={visibilityLabel} onClick={()=>setHidden(v=>!v)}>
        {hidden?<EyeOff size={17} aria-hidden="true"/>:<Eye size={17} aria-hidden="true"/>}
       </button>
       {usable&&<button type="button" className="wallet-tool" aria-label={refreshLabel} title={refreshLabel} disabled={loading} onClick={()=>void load()}>
        <RefreshCw size={16} aria-hidden="true"/>
       </button>}
      </div>
      <div className="wallet-balance">{shown('USDC')} <span>USDC</span></div>
      <div className="wallet-address">
       {!account?text('Chưa chọn ví','No wallet selected'):<>
        <span>{walletMode==='CIRCLE_EMBEDDED'?text('Ví email','Email wallet'):text('Ví ngoài','External wallet')} ·</span>
        <button type="button" className="wallet-tool" title={account} aria-label={text('Sao chép địa chỉ ví','Copy wallet address')+' '+account} onClick={copyWallet}>
         {account.slice(0,6)}…{account.slice(-4)}
         {copyState==='copied'?<Check size={16} aria-hidden="true"/>:<Copy size={15} aria-hidden="true"/>}
        </button>
       </>}
      </div>
      {copyState&&<p role="status" className="wallet-copy-message">{copyState==='copied'?text('Đã chép địa chỉ ví.','Wallet address copied.'):text('Hãy chọn và sao chép địa chỉ này','Select and copy this address')+' '+account}</p>}
      {balanceError&&<p role="status" className="wallet-error">{balanceError}</p>}
     </div>
     <div className="wallet-actions">
      <div className="wallet-shortcuts">
       <button type="button" className="btn btn-secondary" ref={receiveButton} disabled={!usable} onClick={()=>setReceive(true)}>
        <span><ArrowDownLeft size={25} aria-hidden="true"/></span>{text('Nhận','Receive')}
       </button>
       <button type="button" className="btn btn-secondary" ref={sendButton} disabled={!usable} onClick={()=>setSend(true)}>
        <span><ArrowUpRight size={25} aria-hidden="true"/></span>{text('Gửi','Send')}
       </button>
       <button type="button" className="btn btn-secondary" disabled={!usable} onClick={()=>{setReturnRoute(undefined);setPair(undefined);setSwap(true)}}>
        <span><ArrowLeftRight size={23} aria-hidden="true"/></span>{text('Hoán đổi','Swap')}
       </button>
       <button type="button" className="btn btn-secondary" aria-label="Bridge USDC" disabled={!usable} onClick={()=>openBridge()}>
        <span><Repeat2 size={25} aria-hidden="true"/></span>Bridge
       </button>
      </div>
      <div className="wallet-funding">
       {emptyUsdc?<p role="status">{text('Ví chưa có USDC. Nhận USDC thử nghiệm từ faucet để trả phí trên Arc.','Your wallet has no USDC. Get test USDC from the faucet to pay Arc network fees.')}</p>:
        <span>{text('Cần USDC thử nghiệm?','Need test USDC?')}</span>}
       <button type="button" className={emptyUsdc?'btn btn-primary':'wallet-tool'} disabled={!usable} onClick={()=>setFunding('FAUCET')}>
        Testnet Faucet <ChevronRight size={14} aria-hidden="true"/>
       </button>
      </div>
     </div>
    </div>
    <dl className="wallet-assets">
     {Object.values(ARC_WALLET_TOKENS).map(({symbol})=><div key={symbol}>
      <dt><span aria-hidden="true" data-token={symbol}>{symbol==='USDC'?'$':symbol==='EURC'?'€':'₿'}</span>{symbol}</dt>
      <dd>{shown(symbol)}</dd>
     </div>)}
    </dl>
   </section>
   <p className="wallet-payment-note"><Info size={16} aria-hidden="true"/>{text('USDC dùng để mua deal và trả phí trên Arc.','USDC pays for deals and network fees on Arc.')}</p>
  <section className="glass-card wallet-history"><h2 id="wallet-history-title">{text('Hoạt động ví','Wallet activity')}</h2><label className="wallet-scope">{text('Phạm vi hoạt động','Activity scope')}<select className="form-input" value={allWallets?'ALL':'SELECTED'} onChange={e=>setAllWallets(e.target.value==='ALL')}><option value="SELECTED">{text('Ví đang chọn','Selected wallet')}</option><option value="ALL">{text('Tất cả ví thuộc tài khoản','All account wallets')}</option></select></label><div className="wallet-activity-tabs" role="group" aria-label={text('Loại hoạt động','Activity type')}>{([['TRADES','Mua bán GroupDeal','GroupDeal trades'],['TRANSFERS','Gửi & hoán đổi','Transfers & swaps'],['RECOVERY','Lịch sử & phục hồi deal','Deal history & recovery']] as const).map(([id,vi,en])=><button type="button" className={'btn '+(activityView===id?'btn-primary':'btn-secondary')} aria-pressed={activityView===id} key={id} onClick={()=>setActivityView(id)}>{text(vi,en)}</button>)}</div>{activityView==='TRADES'&&user&&<WalletActivity principal={allWallets?undefined:account??undefined}/>} {activityView==='RECOVERY'&&<TransactionHistory principal={allWallets?undefined:account??undefined}/>} {activityView==='TRANSFERS'&&<><p className="muted">{text('Các lệnh gửi, hoán đổi và bridge bạn đã tạo trên GroupDeal.','Transfers, swaps and bridges started on GroupDeal.')}</p>{loading&&<p role="status">{text('Đang tải…','Loading…')}</p>}{readError&&<p role="alert" className="wallet-error">{readError}</p>}{!usable&&<p>{text('Đăng nhập và chọn ví để xem hoạt động.','Sign in and select a wallet to view activity.')}</p>}{usable&&token&&user&&account&&!funding&&!bridge.active&&<NativeBridgeHistory onOpen={native=>openBridge({native,destination:native.destination,mode:'external'})} key={user.id+':'+account} userId={user.id} token={token} account={account} en={en}/>}{bridge.minimized&&<button className="btn btn-secondary" type="button" onClick={()=>openBridge()}>Bridge · {bridge.status?.title} · {text('Xem tiến trình','View progress')}</button>}{usable&&!bridge.active&&!loading&&!readError&&!history.length&&(!user||!account||!nativeRows(trackingKey(user.id,account)).length)&&<p>{text('Chưa có lệnh gửi, hoán đổi hoặc bridge.','No transfers, swaps or bridges yet.')}</p>}
   <div className="wallet-activity-list" role="region" aria-label={text('Danh sách gửi và hoán đổi','Transfers and swaps list')} tabIndex={0}>{history.map(r=>'kind' in r?<article key={r.id} className="wallet-activity">
     <div><strong>Bridge · {bridgeSources[r.source].label} → {bridgeSources[r.destination??'Arc_Testnet'].label}</strong><p className="muted">{dateTime(r.createdAt,language)}</p></div>
     <div><strong>{formatWalletAmount(BigInt(r.amount),'USDC')} USDC</strong>
       <p>{{APPROVING:text('Chờ cấp quyền','Awaiting approval'),TRANSFERRING:text('Đang chuyển','In progress'),MINTED:text('Đã nhận','Received'),NO_BURN:text('Chưa chuyển','Not sent'),CANCELLED:text('Đã dừng','Stopped')}[r.outcome]}</p></div>
     <div>{(r.outcome==='APPROVING'||r.outcome==='TRANSFERRING')&&r.principal===account?.toLowerCase()&&
       <button type="button" className="btn btn-secondary" onClick={()=>openBridge()}>{text('Xem bridge','View bridge')}</button>}
       {r.approval&&<a href={bridgeExplorer('approve',r.source,r.approval)} target="_blank" rel="noreferrer">{text('Cấp quyền','Approval')}</a>}{' '}
       {r.burn&&<a href={bridgeExplorer('burn',r.source,r.burn)} target="_blank" rel="noreferrer">{text('Gửi','Send')}</a>}{' '}
       {r.mint&&<a href={bridgeExplorer('mint',r.source,r.mint,r.destination)} target="_blank" rel="noreferrer">{text('Nhận','Receive')}</a>}
       {r.swapTo&&r.outcome==='MINTED'&&r.principal===account?.toLowerCase()&&<button type="button" className="btn btn-secondary" onClick={()=>{if(r.swapTo==='ETH'&&r.destination){openBridge({destination:r.destination,ethId:r.id,mode:'external'})}else if(r.swapTo&&r.swapTo!=='ETH')bridgeSwap('USDC',r.swapTo)}}>USDC → {r.swapTo}</button>}
     </div>
   </article>:<article key={r.id} className="wallet-activity"><div><strong>{r.quote.kind==='SEND'?text('Gửi USDC','Send USDC'):r.quote.tokenIn+' → '+r.quote.tokenOut}</strong><p className="muted">{dateTime(r.createdAt,language)}</p></div><div><strong>{formatWalletAmount(BigInt(r.quote.amount),r.quote.tokenIn)} {r.quote.tokenIn}</strong><p>{stateLabel(r)}</p></div><button type="button" className="btn btn-secondary" onClick={()=>{setReviewPreview(false);setReview(r);}}>{text('Xem yêu cầu','View request')}</button></article>)}</div><ListPagination page={pager.page} nextCursor={cursor} pending={loading||loadingMore} onPrevious={pager.previous} onNext={()=>pager.next(cursor)}/>

  </>}</section></div>
  {user&&token&&<details className="glass-card wallet-management"><summary>{text('Ví liên kết và ví đang chọn','Linked and selected wallets')}</summary><WalletManager key={user.id} token={token} userId={user.id} embedded/></details>}
  {receive&&account&&<WalletReceive key={account} account={account} returnFocus={()=>receiveButton.current} onClose={()=>setReceive(false)}/>}
  {send&&<DialogSurface label={text('Gửi USDC','Send USDC')} returnFocus={()=>sendButton.current} onClose={()=>{if(!quoting)setSend(false);}}><h2>{text('Gửi USDC','Send USDC')}</h2><p className="muted">Arc Testnet</p><form className="wallet-send-form" noValidate onSubmit={e=>{e.preventDefault();void quote();}}><label className="wallet-field" htmlFor="wallet-send-recipient">{text('Địa chỉ người nhận','Recipient address')}<input className="form-input font-mono" ref={recipientInput} id="wallet-send-recipient" value={recipient} aria-invalid={!!recipientError} aria-describedby={recipientError?"wallet-send-recipient-error":undefined} onChange={e=>{setRecipient(e.target.value);setSendFields(v=>({...v,recipient:undefined}));setSendError('');}} maxLength={42} autoComplete="off" spellCheck={false} disabled={quoting} required/></label>{recipientError&&<p role="alert" id="wallet-send-recipient-error" className="wallet-error">{recipientError}</p>}<label className="wallet-field" htmlFor="wallet-send-amount">{text('Số lượng USDC','USDC amount')}<input className="form-input" ref={sendAmountInput} id="wallet-send-amount" value={sendAmount} aria-invalid={!!amountError} aria-describedby={amountError?"wallet-send-amount-hint wallet-send-amount-error":"wallet-send-amount-hint"} onChange={e=>{setSendAmount(e.target.value);setSendFields(v=>({...v,amount:undefined}));setSendError('');}} inputMode="decimal" placeholder="0.00" maxLength={80} autoComplete="off" disabled={quoting} required/></label>{amountError&&<p role="alert" id="wallet-send-amount-error" className="wallet-error">{amountError}</p>}<p className="muted" id="wallet-send-amount-hint">{text('Tối đa 6 số thập phân; dùng dấu chấm. Xem lại địa chỉ, số tiền và phí trước khi ký.','Up to 6 decimals; use a decimal point. Review the address, amount and fee before signing.')}</p>{sendError&&<p role="alert" className="wallet-error">{sendError}</p>}<button className="btn btn-primary" type="submit" disabled={quoting}>{quoting?text('Đang kiểm tra…','Checking…'):text('Kiểm tra giao dịch','Review transfer')}</button></form></DialogSurface>}
  {review&&<WalletFlowReview key={review.id+':'+user?.id+':'+account} initial={review} preview={reviewPreview} returnFocus={reviewPreview?()=>sendButton.current:undefined} onChange={remember} onOpenAuth={onOpenAuth} onClose={()=>{setReview(null);if(usable)void load();}}/>}
  {usable&&<WalletSwap initialPair={pair} key={user!.id+':'+account+':'+token+':'+pair?.join('-')} open={swap} balance={balance} onClose={()=>{setSwap(false);if(returnRoute)openBridge(returnRoute)}} onChange={remember}/>}
  {usable&&funding&&<FundingModal key={funding} isOpen standalone startRoute={returnRoute} onSwap={bridgeSwap} initialTab={funding}
   walletSnapshot={balances && balances.principal===account?.toLowerCase() ? {usdc:balance('USDC'),refresh:load} : undefined}
   onClose={()=>{setReturnRoute(undefined);setFunding(null);void load();}}/>}
 </section>;
}
