import {useEffect,useState} from 'react';
import {useAuth} from '../context/AuthContext';
import {useLanguage} from '../context/LanguageContext';
import {cleanHttpsEvidenceUrl} from '../../../shared/evidence.mjs';
import {parseVietnamDateTimeLocal} from '../utils/dateTime';

type Submission={id:string;status:string;declaration?:string;declarationText?:string;evidenceRefs?:string[];product?:{title?:string;description?:string};};
export function DemoOperationsPanel(){
 const {token,user,demoOperationsReviewer}=useAuth(),{language}=useLanguage(),en=language==='en';
 const [rows,setRows]=useState<Submission[]|null>(null),[error,setError]=useState(false),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setRows(null);setError(false);
  if(token&&demoOperationsReviewer!==false&&user?.loginMethod==='CIRCLE_EMAIL'&&user.email)void fetch('/api/demo-operations/rights',{headers:{Authorization:'Bearer '+token},signal:controller.signal,cache:'no-store'}).then(async response=>{
   if(response.status===403)return;
   if(!response.ok)throw Error();const data=await response.json();
   if(data.scope!=='TESTNET_EMAIL_OPERATIONS'||!Array.isArray(data.rights))throw Error();setRows(data.rights);
  }).catch(()=>{if(!controller.signal.aborted)setError(true);});
  return()=>controller.abort();
 },[token,user?.id,demoOperationsReviewer,revision]);
 if(!rows&&!error)return null;
 return <section className="glass-card ui-stack"><h2>{en?'Testnet demo operations':'Vận hành demo Testnet'}</h2>
  <p>{en?'Review distribution rights and prepare the team demo. Decisions are saved in the audit history.':'Duyệt quyền phân phối và chuẩn bị buổi demo cho team. Quyết định được lưu vào lịch sử kiểm toán.'}</p>
  <a href="/explore">{en?'Open demo deals':'Mở danh sách deal demo'}</a>
  <button className="btn btn-secondary" onClick={()=>setRevision(value=>value+1)}>{en?'Refresh submissions':'Tải lại hồ sơ'}</button>
  {error&&<p role="alert">{en?'Could not load submissions. Retry.':'Chưa tải được hồ sơ. Vui lòng thử lại.'}</p>}
  {rows?.length===0&&<p>{en?'No submissions to review.':'Chưa có hồ sơ cần duyệt.'}</p>}
  {rows?.map(row=><ReviewSubmission key={row.id+':'+row.status+':'+user?.id} row={row} token={token!} en={en} onSaved={()=>setRevision(value=>value+1)}/>)}
 </section>;
}
function ReviewSubmission({row,token,en,onSaved}:{row:Submission;token:string;en:boolean;onSaved:()=>void}){
 const [decision,setDecision]=useState('APPROVED'),[reason,setReason]=useState(''),[expiry,setExpiry]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 async function save(event:React.FormEvent){
  event.preventDefault();if(busy)return;setBusy(true);setError(false);
   try{
    const parsedValidUntil=decision==='APPROVED'&&row.status!=='APPROVED'?parseVietnamDateTimeLocal(expiry):undefined;
    if(decision==='APPROVED'&&row.status!=='APPROVED'&&!parsedValidUntil)throw Error();
    const response=await fetch('/api/demo-operations/rights/'+encodeURIComponent(row.id)+'/review',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({decision:row.status==='APPROVED'?'REVOKED':decision,reason,...(parsedValidUntil!==undefined?{validUntil:parsedValidUntil}:{})})});
   if(!response.ok)throw Error();onSaved();
  }catch{setError(true);}finally{setBusy(false);}
 }
 return <article className="ui-stack"><h3>{row.product?.title??row.id}</h3><p>{row.product?.description}</p><p>{row.status}</p>
  {row.declaration&&<p>{row.declaration}</p>}{row.declarationText&&<p>{row.declarationText}</p>}{row.evidenceRefs?.map((url,index)=>{const safe=cleanHttpsEvidenceUrl(url);return safe?<a key={url+':'+index} href={safe} target="_blank" rel="noreferrer">{en?'View evidence':'Xem bằng chứng'}</a>:<span key={index}>{en?'Legacy evidence link needs review; it has not been opened.':'Link bằng chứng cũ cần kiểm tra; chưa mở liên kết.'}</span>;})}
  <form className="ui-stack" onSubmit={event=>void save(event)}>
   {row.status==='SUBMITTED'?<label>{en?'Decision':'Quyết định'}<select value={decision} onChange={event=>setDecision(event.target.value)} disabled={busy}><option value="APPROVED">{en?'Approve':'Phê duyệt'}</option><option value="REQUESTED_INFO">{en?'Request information':'Yêu cầu bổ sung'}</option><option value="REJECTED">{en?'Reject':'Từ chối'}</option></select></label>:<p>{en?'Revoke this approval':'Thu hồi phê duyệt này'}</p>}
   {row.status==='SUBMITTED'&&decision==='APPROVED'&&<label>{en?'Valid through':'Có hiệu lực đến'}<input type="datetime-local" required value={expiry} onChange={event=>setExpiry(event.target.value)} disabled={busy}/></label>}
   <label>{en?'Reason':'Lý do'}<textarea required maxLength={4000} value={reason} onChange={event=>setReason(event.target.value)} disabled={busy}/></label>
   <button className="btn btn-primary" disabled={busy||!reason.trim()}>{busy?(en?'Saving…':'Đang lưu…'):(en?'Save decision':'Lưu quyết định')}</button>
   {error&&<p role="alert">{en?'Decision was not confirmed. Refresh submissions before retrying.':'Chưa xác nhận được quyết định. Tải lại hồ sơ trước khi thử lại.'}</p>}
  </form>
 </article>;
}
