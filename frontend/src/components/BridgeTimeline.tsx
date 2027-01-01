import {useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowRight,Check,AlertCircle,Clock3} from 'lucide-react';
import {ProgressContext} from '../context/BridgeHost';
import {useLanguage} from '../context/LanguageContext';
import {bridgeSources,type BridgeSource} from '../services/paymentSafety';
import '../styles/bridge-progress.css';

type Props={
 from:BridgeSource;to:BridgeSource;send:string;receive:string;wallet:string;provider:string;
 title:string;steps:string[];active:number;waiting?:boolean;attention?:boolean;terminal?:boolean;
 detail?:ReactNode;notice?:ReactNode;links?:ReactNode;
};
function Elapsed(){
 const [since]=useState(Date.now),[seconds,setSeconds]=useState(0);
 useEffect(()=>{
  const t=setInterval(()=>setSeconds(Math.floor((Date.now()-since)/1000)),1000);
  return()=>clearInterval(t);
 },[since]);
 return <time aria-hidden="true">{String(Math.floor(seconds/60)).padStart(2,'0')}:{String(seconds%60).padStart(2,'0')}</time>
}
function Token({eth}:{eth:boolean}){
 return <svg aria-hidden="true" width="36" height="36" viewBox="0 0 40 40">
  <circle cx="20" cy="20" r="20" fill={eth?'#627eea':'#2775ca'}/>
  {eth?<><path fill="white" d="M20 4 10 20l10 6 10-6zM10 22l10 14 10-14-10 6z"/><path fill="#b6c5fa" d="M20 4v22l10-6zM20 28v8l10-14z"/></>:
   <path stroke="white" strokeLinecap="round" strokeWidth="2" fill="none" d="M14 32a13.4 13.4 0 0 1 0-24m12 0a13.4 13.4 0 0 1 0 24m-1.5-16.4c-.6-4.9-9-4.4-9 .4 0 5.5 9.4 1.8 9.4 7.5 0 4.9-9.1 5.2-9.9.1m5-13.4v2.6m0 14.4v2.6"/>}
 </svg>
}
export function BridgeTimeline({from,to,send,receive,wallet,provider,title,steps,active,waiting,attention,terminal,detail,notice,links}:Props){
 const host=useContext(ProgressContext),report=host?.report,root=useRef<HTMLElement>(null);
 const en=useLanguage().language==='en',complete=active===steps.length;
 const state=complete?'complete':attention?'attention':waiting?'waiting':'action';
 useLayoutEffect(()=>{
  const d=root.current?.closest('dialog');
  if(d?.open){d.scrollTop=0;d.querySelector('h2')?.focus({preventScroll:true})}
  return()=>report?.(undefined);
 },[report]);
 useLayoutEffect(()=>{report?.({title,state:terminal?'complete':state})},[title,state,report,terminal]);
 const endpoint=(network:BridgeSource,amount:string)=><div>
  <Token eth={amount.endsWith('ETH')}/><strong>{amount}</strong><span>{bridgeSources[network].label}</span>
 </div>;
 return <section ref={root} className="bridge-track" data-state={state} aria-label={en?'Bridge progress':'Tiến trình bridge'}>
  <div className="bt-route">{endpoint(from,send)}<ArrowRight aria-hidden="true" size={19}/>{endpoint(to,receive)}</div>
  <div className="bt-meta"><span title={wallet}>{wallet.slice(0,8)}…{wallet.slice(-6)}</span><span>{provider}</span></div>
  <div className="bt-title" role="status"><h3>{title}</h3><span>{complete?(en?'Complete':'Hoàn tất'):(en?'Step ':'Bước ')+(active+1)+' / '+steps.length}</span></div>
  <ol>{steps.map((step,i)=><li key={i} aria-current={i===active?'step':undefined} className={i<active?'bt-done':i===active?'bt-current':'bt-next'}>
   <span className="bt-node" aria-hidden="true">{i<active?<Check size={15} strokeWidth={3}/>:i!==active||state==='action'?i+1:attention?'!':null}</span>
   <div><strong>{step}</strong>{i===active&&detail&&<small>{detail}</small>}</div>
   {i===active&&state==='waiting'&&<Elapsed/>}
  </li>)}</ol>
  {notice&&<div className="bt-notice">{attention?<AlertCircle size={16}/>:complete?<Check size={16}/>:<Clock3 size={16}/>}<div>{notice}</div></div>}
  {links&&<div className="bt-links">{links}</div>}
 </section>
}
export function MinimizeBridge(){
 const host=useContext(ProgressContext),en=useLanguage().language==='en';
 return host?<button className="btn btn-secondary bt-minimize" type="button" onClick={host.close}>{en?'Minimize':'Thu gọn'}</button>:null
}
