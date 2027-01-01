import {OperatorAuditLog} from './OperatorAuditLog';
import {OrderReference} from './OrderReference';
import '../styles/orders.css';
import {OperatorDealDisputes} from './OperatorDealDisputes';
import type {DealDispute} from '../services/operatorDealDisputes';
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { DealDeadline, DealKeyFacts, LicenseSummary, PriceDisplay, PriceTierRail, useDealLanguage } from "./DealPresentation";
import { focusPageElement } from "../utils/focus";
import type { OperatorDealSelection, OperatorDealView } from "../utils/appRoute";

type View = OperatorDealView;
export function OperatorDealDetail({selection,onSelectionChange,onReconcile,onDisputes,onAudit,onReviewDispute}:{selection?:OperatorDealSelection|null;onSelectionChange?:(selection:OperatorDealSelection|null)=>void;onReconcile:()=>void;onDisputes:()=>void;onAudit:()=>void;onReviewDispute:(order:DealDispute)=>void}) {
  const {token,user}=useAuth(),{text}=useDealLanguage();
  const [deals,setDeals]=useState<any[]>([]),[listCursor,setListCursor]=useState<string|null>(null),[localSelected,setLocalSelected]=useState<string|null>(null),[detail,setDetail]=useState<any|null>(null);
  const [localView,setLocalView]=useState<View>("OVERVIEW"),[readLoading,setLoading]=useState(false),[readError,setError]=useState<string|null>(null),[revision,setRevision]=useState(0),[loadedRequestScope,setLoadedScope]=useState<string|null>(null);
  const selected=selection===undefined?localSelected:selection?.id??null,view=selection===undefined?localView:selection?.view??"OVERVIEW";
  const setSelected=(id:string|null)=>{if(selection===undefined){setLocalSelected(id);setLocalView("OVERVIEW");}else onSelectionChange?.(id?{id,view:"OVERVIEW"}:null);};
  const sections=useRef<HTMLElement>(null);
  useEffect(()=>{
    const rail=sections.current,active=rail?.querySelector<HTMLElement>('[aria-current=page]');
    if(!rail||!active)return;
    const reveal=()=>{
      if(rail.scrollWidth<=rail.clientWidth)return;
      const x=active.getBoundingClientRect().left-rail.getBoundingClientRect().left;
      if(x<0||x+active.offsetWidth>rail.clientWidth)rail.scrollLeft+=x-(rail.clientWidth-active.offsetWidth)/2;
    };
    reveal();
    const resize=new ResizeObserver(reveal);
    resize.observe(rail);
    for(const button of Array.from(rail.children))resize.observe(button);
    return()=>resize.disconnect();
  },[view,detail,selected]);
  const setView=(next:View)=>{if(selection===undefined)setLocalView(next);else if(selected)onSelectionChange?.({id:selected,view:next});};
  const requestScope=JSON.stringify([user?.id,token,selected,revision]),loading=loadedRequestScope!==requestScope||readLoading,error=loadedRequestScope===requestScope?readError:null;
  const scopedDetail=loadedRequestScope===requestScope?detail:null;
  const heading=useRef<HTMLHeadingElement>(null),requests=useRef(0);
  const [now,setNow]=useState(()=>Math.floor(Date.now()/1000));
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Math.floor(Date.now()/1000)),15000);return()=>window.clearInterval(timer);},[]);
  const read=async(path:string,signal?:AbortSignal)=>{
    const response=await fetch(path,{headers:{Authorization:`Bearer ${token}`},signal});
    if(!response.ok)throw new Error(text("Không tải được dữ liệu deal operator. Thử lại khi kết nối ổn định.","Unable to load operator deal data. Retry when the connection is stable."));
    try{return await response.json();}catch{throw new Error(text("Không tải được dữ liệu deal operator. Thử lại khi kết nối ổn định.","Unable to load operator deal data. Retry when the connection is stable."));}
  };
  useEffect(()=>{
    const controller=new AbortController(),generation=++requests.current;setLoading(true);setError(null);setDeals([]);setListCursor(null);setDetail(null);setLoadedScope(requestScope);
    const path=selected?'/api/operator/deals/'+encodeURIComponent(selected):'/api/operator/deals';
    void read(path,controller.signal).then(data=>{if(controller.signal.aborted||generation!==requests.current)return;
      if(selected){if(data?.campaign?.id!==selected||!Array.isArray(data.orders)||!data.pagination||!data.projection)throw new Error(text("Phạm vi deal đã đổi. Làm mới dữ liệu.","Deal scope changed. Refresh the data."));setDetail(data);}
      else{if(!Array.isArray(data?.campaigns)||!data.pagination)throw new Error(text("Không tải được danh sách deal.","Unable to load the deal list."));setDeals(data.campaigns);setListCursor(data.pagination.nextCursor);}
    }).catch(e=>{if(!controller.signal.aborted&&generation===requests.current)setError(e.message);}).finally(()=>{if(!controller.signal.aborted&&generation===requests.current)setLoading(false);});
    return()=>{controller.abort();requests.current++;};
  },[requestScope]);
  useEffect(()=>{if(scopedDetail)focusPageElement(heading.current);},[scopedDetail?.campaign.id]);
  const more=async(kind:"list"|"orders")=>{
    if(loading)return;const generation=++requests.current;setLoading(true);setError(null);
    try {
      const path=kind==="list"?`/api/operator/deals?after=${encodeURIComponent(listCursor!)}`:`/api/operator/deals/${encodeURIComponent(selected!)}?after=${encodeURIComponent(detail.pagination.nextCursor)}`;
      const data=await read(path);if(generation!==requests.current)return;
      if(kind==="list"){setDeals(old=>[...old,...data.campaigns.filter((c:any)=>!old.some(row=>row.id===c.id))]);setListCursor(data.pagination.nextCursor);}
      else {
        if(data?.campaign?.id!==selected)throw new Error(text("Phạm vi deal đã đổi. Làm mới dữ liệu.","Deal scope changed. Refresh the data."));
        if(data.projection.blockNumber!==detail.projection.blockNumber||data.projection.blockHash!==detail.projection.blockHash)throw new Error(text("Projection đã đổi. Làm mới deal trước khi tải thêm order.","Projection changed. Refresh this deal before loading more orders."));
        setDetail((old:any)=>({...data,orders:[...old.orders,...data.orders.filter((order:any)=>!old.orders.some((row:any)=>row.id===order.id))]}));
      }
    }catch(e){if(generation===requests.current)setError(e instanceof Error?e.message:"Request failed");}finally{if(generation===requests.current)setLoading(false);}
  };
  const campaign=scopedDetail?.campaign,accounting=scopedDetail?.accounting,orders=scopedDetail?.orders||[];
  const tabs:{id:View;label:string}[]=[{id:"OVERVIEW",label:text("Tổng quan","Overview")},{id:"ORDERS",label:text("Đơn và địa chỉ người mua","Orders and principals")},{id:"TRANSACTIONS",label:text("Giao dịch","Transactions")},{id:"SETTLEMENT",label:text("Phân bổ và rút tiền","Allocations and claims")},{id:"REFUNDS",label:text("Hoàn tiền","Refunds")},{id:"DISPUTES",label:text("Tranh chấp","Disputes")},{id:"AUDIT",label:text("Nhật ký","Audit")}];
  const metrics=[...["OVERVIEW","SETTLEMENT"].includes(view)?[["grossCommitted",text("Tổng cam kết theo đơn","Gross committed by order")],["rebatesAllocated",text("Rebate đã phân bổ","Allocated rebates")],["sellerAllocated",text("Phân bổ cho người bán","Seller allocations")],["buyerClaimed",text("Người mua đã rút","Cumulative buyer claims")],["sellerClaimed",text("Người bán đã rút","Cumulative seller claims")],["buyerClaimable",text("Buyer còn được claim","Remaining buyer claims")],["sellerClaimable",text("Seller còn được claim","Remaining seller claims")]]:[],["refundsAllocated",text("Hoàn tiền đã phân bổ","Allocated refunds")]];
  const pendingDelivery=orders.filter((order:any)=>["PENDING","PREPARED","FAILED"].includes(order.deliveryStatus)).length;
  const disputes=orders.filter((order:any)=>order.deliveryStatus==="DISPUTED").length;
  const missingAccounting=orders.filter((order:any)=>order.accountingVerified!==true).length;
  const loadedScope=text("Chỉ tính các đơn đã tải, không phải tổng toàn deal.","Across loaded orders; these are not deal-wide totals.");
  return <section className="operator-deal" aria-label={text("Kiểm tra deal","Deal inspection")}>
    <div className="action-row"><button className="btn btn-secondary" disabled={loading} onClick={()=>setRevision(r=>r+1)}>{text("Làm mới deal","Refresh deals")}</button>{selected&&<button className="btn btn-secondary" onClick={()=>{setSelected(null);setDetail(null);}}>{text("Quay lại danh sách deal","Back to deal list")}</button>}</div>
    {error&&<p className="notice notice-error" role="alert">{error}</p>}{loading&&<p role="status">{text("Đang tải deal…","Loading deals…")}</p>}
    {!selected&&!loading&&!error&&<><h2>{text("Deal đã xuất bản","Published deals")}</h2><ul className="operator-order-list">{deals.map(deal=><li key={deal.id}><h3>{deal.title}</h3><p>{deal.status} · {deal.id}</p><button className="btn btn-primary" onClick={()=>setSelected(deal.id)}>{text("Kiểm tra deal","Inspect deal")}</button></li>)}</ul>{deals.length===0&&<p>{text("Chưa có deal trong dữ liệu vừa tải.","No deals in the loaded data.")}</p>}{listCursor&&<button className="btn btn-secondary" onClick={()=>void more("list")}>{text("Tải thêm deal","Load more deals")}</button>}</>}
    {campaign&&!error&&<div className="operator-deal-grid"><div>
      <nav ref={sections} className="operator-view-nav deal-sections" aria-label={text("Các phần dữ liệu deal","Deal data sections")}>{tabs.map(tab=><button className={`btn ${view===tab.id?"btn-primary":"btn-secondary"}`} aria-current={view===tab.id?"page":undefined} key={tab.id} onClick={()=>setView(tab.id)}>{tab.label}</button>)}</nav>
      <header className="operator-deal-card glass-card">{campaign.thumbnailUrl&&<img src={campaign.thumbnailUrl} alt=""/>}<div><p className="eyebrow">Arc Testnet · #{campaign.onchainCampaignId ?? "—"}</p><h2 ref={heading} tabIndex={-1}>{campaign.title}</h2><p><span className="badge">{campaign.status}</span></p><details className="operator-description"><summary>{text("Mô tả deal","Deal description")}</summary><p className="muted">{campaign.description}</p></details><a className="btn btn-secondary" href={`#campaign-${campaign.id}`}>{text("Xem trang người mua","View buyer page")}</a></div><dl className="operator-deal-facts"><div><dt>{campaign.status==="FINALIZED"?text("Giá cuối","Final price"):text("Giá hiện tại","Current price")}</dt><dd><PriceDisplay amount={campaign.status==="FINALIZED"?campaign.finalClearingPrice||"":campaign.tiers[campaign.currentUnlockedTier]?.price||""}/></dd></div><div><dt>{text("Tài khoản đủ điều kiện","Eligible accounts")}</dt><dd>{campaign.totalBuyerCount}</dd></div><div><dt>{text("Đơn vị cam kết","Committed units")}</dt><dd>{campaign.totalUnitsCommitted}</dd></div></dl><DealDeadline startTime={campaign.startTime} endTime={campaign.endTime} now={now} status={campaign.status}/></header>
      <p className="notice notice-warning">{text("Số liệu dưới đây là projection cục bộ, chưa phải xác minh chain tại block này. Kiểm tra đối soát trước quyết định tài chính.","These figures are a local projection, not chain verification at this block. Check reconciliation before financial decisions.")}<br/>{text("Block projection","Projection block")}: {detail.projection.blockNumber} · <span className="address-value">{detail.projection.blockHash || "—"}</span><br/>{text("Provenance triển khai","Deployment provenance")}: {detail.projection.provenanceVerified&&detail.projection.currentDeploymentScope?text("Khớp phạm vi","Scope matches"):text("Chưa xác minh","Unverified")}</p>
      {campaign.termsPolicyReviewRequired&&<p className="notice notice-error">{text("Đang chặn mua mới: cần rà soát binding product/license của điều khoản đã đổi.","New purchases are on hold pending a reviewed product/license binding for changed terms.")}</p>}
      <div className="deal-work-actions">
      <nav className="operator-view-nav operator-context-actions" aria-label={text("Vận hành deal","Deal operations")}> <button className="btn btn-secondary" onClick={onReconcile}>{text("Đối soát chain","Chain reconciliation")}</button><button className="btn btn-secondary" onClick={onDisputes}>{text("Xử lý tranh chấp","Manage disputes")}</button><button className="btn btn-secondary" onClick={onAudit}>{text("Nhật ký kiểm toán","Audit logs")}</button></nav>
      </div>
      {view==="OVERVIEW"&&<section className="operator-exceptions glass-card"><h3>{text("Cần kiểm tra","Needs review")}</h3><p className="muted">{loadedScope}</p><div className="operator-exception-grid"><button type="button" className="btn btn-secondary" onClick={()=>setView("ORDERS")}><strong>{pendingDelivery}</strong>{text("Chờ giao / lỗi giao hàng","Awaiting / failed delivery")}</button><button type="button" className="btn btn-secondary" onClick={()=>setView("DISPUTES")}><strong>{disputes}</strong>{text("Đang tranh chấp","Disputed orders")}</button><button type="button" className="btn btn-secondary" onClick={onReconcile}><strong>{missingAccounting}</strong>{text("Accounting chưa đủ bằng chứng","Accounting evidence incomplete")}</button></div></section>}
      {["OVERVIEW","SETTLEMENT","REFUNDS"].includes(view)&&<><p>{text("Tổng theo","Totals across")} {accounting.orderCount} order · {accounting.accountingKnown?text("cumulative đầy đủ trong projection","cumulative data complete in projection"):text("thiếu cumulative hoặc scope; không hiển thị tổng giả bằng 0","missing cumulative or scope; totals are not shown as zero")}</p><div className="operator-metrics">{metrics.map(([key,label])=><dl key={key}><dt>{label}</dt><dd>{accounting[key]===null?text("Chưa xác minh","Unverified"):<PriceDisplay amount={accounting[key]}/>}</dd></dl>)}</div></>}
      {view==="OVERVIEW"&&<><div className="operator-overview-grid"><section className="glass-card"><PriceTierRail tiers={campaign.tiers} current={campaign.currentUnlockedTier} metric={campaign.metric} count={campaign.metric==="BUYER_COUNT"?campaign.totalBuyerCount:campaign.totalUnitsCommitted} finalized={campaign.status==="FINALIZED"} canUnlock={["ACTIVE","PUBLISHED"].includes(campaign.status)&&campaign.endTime>now&&!campaign.termsPolicyReviewRequired&&(campaign.inventoryLimit===0||campaign.totalUnitsCommitted<campaign.inventoryLimit)}/><DealKeyFacts product={campaign.product} slaSeconds={campaign.deliverySlaSeconds}/></section><section className="glass-card"><h3>{text("Các order đã tải","Loaded orders")}</h3><p className="muted">{orders.length}/{accounting.orderCount} · {loadedScope}</p>{orders.length===0?<p>{text("Chưa có order trong trang dữ liệu này.","No orders in this data page.")}</p>:<ul className="operator-loaded-orders">{orders.slice(0,3).map((order:any)=><li key={order.id}><OrderReference id={order.id}/><span>{order.deliveryStatus}</span><PriceDisplay amount={order.committedGross}/></li>)}</ul>}<button className="btn btn-secondary" onClick={()=>setView("ORDERS")}>{text("Xem order và principal","View orders and principals")}</button></section></div><details className="operator-terms"><summary>{text("License, ví nhận và điều khoản đã ghim","Pinned license, payout wallet and terms")}</summary><LicenseSummary product={campaign.product} rights={campaign.rights}/><dl className="detail-list"><dt>{text("Ví nhận tiền seller","Seller payout wallet")}</dt><dd className="address-value">{campaign.sellerPayoutWallet}</dd><dt>{text("Hash điều khoản","Terms hash")}</dt><dd className="address-value">{campaign.termsHash}</dd><dt>{text("Fee nền tảng","Platform fee")}</dt><dd>{campaign.platformFeeBps===0?"0 USDC":text("Chưa xác minh","Unverified")}</dd></dl></details></>}
      {view==="DISPUTES"&&token&&user&&<OperatorDealDisputes key={'disputes:'+campaign.id+':'+user.id} token={token} userId={user.id} dealId={campaign.id} onReview={onReviewDispute}/>}
      {view==="AUDIT"&&token&&user&&<OperatorAuditLog key={'audit:'+campaign.id+':'+user.id} token={token} userId={user.id} dealId={campaign.id}/>}
      {view==="ORDERS"&&<ul className="operator-order-list">{orders.map((order:any)=><li key={order.id}><h3><OrderReference id={order.id}/></h3><p>{order.deliveryStatus}</p><p className="address-value">{order.buyerPrincipal}</p><p>{text("Cam kết","Commitment")}: <PriceDisplay amount={order.committedGross}/></p><p>{text("Số lượng","Quantity")}: {order.quantity}</p></li>)}</ul>}
      {view==="TRANSACTIONS"&&<>{orders.every((order:any)=>!order.transactionHistory?.length)&&<p>{text("Chưa có giao dịch trong các order đã tải.","No transactions in the loaded orders.")}</p>}<ul className="operator-order-list">{orders.flatMap((order:any)=>(order.transactionHistory||[]).map((entry:any)=><li key={`${order.id}:${entry.txHash}:${entry.logIndex}`}><h3>{entry.action}</h3><p><OrderReference id={order.id}/> · Block {entry.blockNumber}</p><p className="address-value">{entry.txHash}</p></li>))}</ul></>}
      {["ORDERS","TRANSACTIONS"].includes(view)&&<><p className="muted">{text("Đang hiển thị","Showing")} {orders.length}/{accounting.orderCount} order.</p>{detail.pagination.nextCursor&&<button className="btn btn-secondary" disabled={loading} onClick={()=>void more("orders")}>{text("Tải thêm order","Load more orders")}</button>}</>}
    </div></div>}
  </section>;
}
