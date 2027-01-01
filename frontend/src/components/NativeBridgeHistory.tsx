import {useState} from 'react';
import {ethers} from 'ethers';
import type {NativeNetwork} from '../../../shared/arcWallet.mjs';
import {BridgeServerClient} from '../services/bridgeServer';
import {bridgeExplorer,isTxHash} from '../services/bridgeRecovery';
import {bridgeSources} from '../services/paymentSafety';

export type NativeRow={expected?:string;hash:string;amount:string;sender:string;network:NativeNetwork;destination:NativeNetwork;
 requestId:string;orderId:string;state:'pending'|'forwarding'|'delivered'|'refund'|'review'|'reverted';out?:string};
const labels={
 pending:['Chờ xác nhận mạng gửi','Confirming deposit'],forwarding:['Relay đang chuyển ETH','Relay is transferring ETH'],
 delivered:['Relay báo đã giao ETH','Relay reports delivery'],refund:['Relay báo đã hoàn tiền','Relay reports refund'],
 review:['Kiểm tra yêu cầu với Relay','Check request with Relay'],reverted:['Giao dịch mạng gửi thất bại','Source transaction reverted'],
};
export const nativeLabel=(row:NativeRow,en:boolean)=>labels[row.state][en?1:0];
export const trackingKey=(id:string,address:string)=>'gd_native_v1:'+id+':'+address.toLowerCase();
export function nativeRows(key:string):NativeRow[]{
 try{
  const rows=JSON.parse(localStorage.getItem(key)??'[]');
  const networks=['Base_Sepolia','Ethereum_Sepolia'];
  return Array.isArray(rows)?rows.filter(r=>r&&networks.includes(r.network)&&networks.includes(r.destination)&&r.network!==r.destination&&
    Object.prototype.hasOwnProperty.call(labels,r.state)&&/^[1-9][0-9]{0,35}$/.test(r.amount)&&/^0x[0-9a-f]{40}$/.test(r.sender)&&
    [r.hash,r.requestId,r.orderId].every(isTxHash)&&(!r.out||isTxHash(r.out))&&(!r.expected||typeof r.expected==='string'&&/^[1-9][0-9]{0,35}$/.test(r.expected))).slice(0,50):[];
 }catch{return []}
}
export function saveNative(key:string,row:NativeRow){
 try{
  const rows=nativeRows(key).filter(v=>v.hash!==row.hash);
  localStorage.setItem(key,JSON.stringify([row,...rows].slice(0,50)));
  return true;
 }catch{return false}
}
export async function checkNative(api:BridgeServerClient,row:NativeRow):Promise<NativeRow>{
 const {hash,amount,sender,network,destination,requestId,orderId}=row;
 const r:any=await api.request('/source-native-status',{hash,amount,sender,network,destination,requestId,orderId,input:'ETH'});
 if(!r||!Object.prototype.hasOwnProperty.call(labels,r.state)||(['delivered','refund'].includes(r.state)&&!isTxHash(r.out)))throw Error();
 return {...row,state:r.state,out:r.out};
}
export function NativeLinks({row,en}:{row:NativeRow;en:boolean}){
 return <>
  <a target="_blank" rel="noreferrer" href={bridgeExplorer('burn',row.network,row.hash)}>{en?'Send':'Gửi'} · {row.hash.slice(0,8)}…</a>{' '}
  {row.out&&<a target="_blank" rel="noreferrer" href={bridgeExplorer('mint',row.network,row.out,row.state==='refund'?row.network:row.destination)}>
   {row.state==='refund'?(en?'Refund':'Hoàn tiền'):(en?'Receive':'Nhận')} · {row.out.slice(0,8)}…</a>}
 </>;
}
export function NativeBridgeHistory({token,account,userId,en,onOpen}:{onOpen:(row:NativeRow)=>void;token:string;account:string;userId:string;en:boolean}){
 const key=trackingKey(userId,account),[rows,setRows]=useState(()=>nativeRows(key)),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const refresh=async(row:NativeRow)=>{
  setBusy(true);setError('');
  try{
   const updated=await checkNative(new BridgeServerClient(token,userId,account.toLowerCase(),()=>{}),row);
   saveNative(key,updated);setRows(nativeRows(key));
  }catch{setError(en?'Status unavailable. Do not resend.':'Chưa đọc được trạng thái. Đừng gửi lại.')}
  finally{setBusy(false)}
 };
 if(!rows.length)return null;
 return <section>
  <h3>{en?'ETH bridges on this device':'Bridge ETH trên thiết bị này'}</h3>
  {rows.map(row=><article className="wallet-activity" key={row.hash}>
    <div><strong>{bridgeSources[row.network].label} → {bridgeSources[row.destination].label}</strong>
     <p className="font-mono">{row.sender.slice(0,8)}…{row.sender.slice(-6)}</p></div>
    <div>{ethers.formatEther(row.amount)} ETH<p>{nativeLabel(row,en)}</p></div>
    <div><NativeLinks row={row} en={en}/><button className="btn btn-secondary" type="button" onClick={()=>onOpen(row)}>{en?'View progress':'Xem tiến trình'}</button>{['pending','forwarding','review'].includes(row.state)&&
     <button className="btn btn-secondary" disabled={busy} type="button" onClick={()=>void refresh(row)}>{en?'Check transfer':'Kiểm tra giao dịch'}</button>}</div>
  </article>)}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
