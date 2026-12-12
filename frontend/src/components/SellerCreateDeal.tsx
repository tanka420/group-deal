import {ProviderCampaignSetup} from "./ProviderCampaignSetup";
import {confirmedProbePublication} from '../services/confirmedProbePublication';
import {Eye} from 'lucide-react';
import {DialogSurface} from './DialogSurface';
import { useDealLanguage, ProductGallery, DealKeyFacts, PriceDisplay, PriceTierRail } from "./DealPresentation";
import { UiMessage, UiError, uiMessage, messageText, errorMessage } from "../utils/uiMessage";
import { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";
import { useAuth } from "../context/AuthContext";
import { useWeb3,CampaignDraftForChain } from "../context/Web3Context";
import {ProductItem} from "./ProductStudio";
import {WalletCircleAuth} from "./WalletCircleAuth";
import {observeBroadcast, TransactionOperation,operationRequest,broadcastCheckpoint,checkpointKey,localBroadcast } from "../services/transactionOperations";

import { validateCampaignPricing,earlyRebateDraftFields,earlyRebateFormFromDraft,earlyRebateDescription,type EarlyRebateMode } from "../services/campaignDraftValidation";
import { SavedCampaignDrafts } from "./SavedCampaignDrafts";
import {readReplacementFor,type ReplacementFor} from "./CampaignReplacementControl";
import { campaignDraftFingerprint } from "../services/campaignDraftFingerprint";
import { CampaignDraftAutosave, DraftWriteError, DraftSaveState, DraftInput } from "../services/campaignDraftAutosave";
import deployment from "../../../shared/contracts.json";
import { focusPageElement } from "../utils/focus";
import {useOperationScope} from '../hooks/useOperationScope';
import {type ResourceItem,productRequest,productDigest,readResources,readOwnedProducts,ProductRequestFailure} from '../services/productStudio';
import {type ProbePending,type ProbeCheckpoint,readProbeCheckpoint,saveProbeCheckpoint,clearProbeCheckpoint,readProbeAck,readProbeResult,readProbeTerminalReceipt,probeUnconfirmed,probePreparationUnfinished,probeChanged,ProbeDraftConflict} from '../services/campaignProbe';
import {managedOperationError} from '../services/transactionOperations';

type EditorForm={replacementFor?:ReplacementFor;product:ProductItem;title:string;tiers:{threshold:number;priceUSDC:string}[];metric:string;maxPerAccount:string;inventory:string;duration:string;sla:string;early:boolean;earlySlots:string;earlyAmount:string;earlyMode?:EarlyRebateMode;earlyPercent?:string;visibility:string;method:string;resource:string;metadata:{productVersionId:string;description:string;category:string;thumbnailUrl:string}|null};
type EditorCheckpoint={schemaVersion:1;form:EditorForm;save:DraftSaveState};
function publicProduct(p:ProductItem):ProductItem{
  const v=p.version,l=p.license;
  return {id:p.id,latestVersionId:p.latestVersionId,status:p.status,version:{id:v.id,title:v.title,description:v.description,category:v.category,vendor:v.vendor,thumbnailUrl:v.thumbnailUrl,media:(v.media??[]).map(m=>({url:m.url,alt:m.alt})),requirements:v.requirements,supportPolicy:v.supportPolicy},license:{edition:l.edition,seatsPerUnit:l.seatsPerUnit,usageScope:l.usageScope,durationDays:l.durationDays,activationWindowDays:l.activationWindowDays,regions:l.regions,transferable:l.transferable,supportDays:l.supportDays,usageTerms:l.usageTerms},rights:p.rights.map(r=>({id:r.id,status:r.status,validUntil:r.validUntil}))};
}
function readCheckpoint(key:string,protocolVersion:1|2):EditorCheckpoint|null{
  try{const raw=sessionStorage.getItem(key);if(!raw||raw.length>256000)return null;const c=JSON.parse(raw),f=c.form,st=c.save;
    if(c.schemaVersion!==1||!f||!st||typeof f.product?.version?.id!=="string"||!Array.isArray(f.product.rights)||!Array.isArray(f.product.version.requirements)||!Array.isArray(f.product.license?.regions)||!Array.isArray(f.tiers)||f.tiers.length<2||f.tiers.length>5||f.tiers.some((t:any)=>typeof t.threshold!=="number"||typeof t.priceUSDC!=="string")||typeof f.early!=="boolean"||["title","metric","maxPerAccount","inventory","duration","sla","earlySlots","earlyAmount","visibility","method","resource"].some(k=>typeof f[k]!=="string")||typeof st.blocked!=="boolean")return null;
    if(f.earlyMode!==undefined&&!['FIXED','PERCENTAGE'].includes(f.earlyMode)||f.earlyPercent!==undefined&&typeof f.earlyPercent!=='string'||f.earlyMode==='PERCENTAGE'&&protocolVersion!==2)return null;
    if(f.replacementFor!==undefined&&!readReplacementFor(f.replacementFor))return null;
    const validSaved=(v:any)=>v===null||typeof v?.id==="string"&&Number.isSafeInteger(v.version)&&v.version>0&&typeof v.payload==="string";
    const p=f.product,v=p.version,l=p.license;
    if(["id","latestVersionId","status"].some(k=>typeof p[k]!=="string")||["id","title","description","category","vendor","thumbnailUrl","supportPolicy"].some(k=>typeof v[k]!=="string")||v.requirements.some((s:any)=>typeof s!=="string")||["edition","usageScope","usageTerms"].some(k=>typeof l[k]!=="string")||l.regions.some((s:any)=>typeof s!=="string")||typeof l.transferable!=="boolean"||["seatsPerUnit","supportDays"].some(k=>!Number.isSafeInteger(l[k]))||["durationDays","activationWindowDays"].some(k=>l[k]!==null&&!Number.isSafeInteger(l[k]))||p.rights.some((r:any)=>typeof r?.id!=="string"||typeof r.status!=="string"||r.validUntil!==undefined&&!Number.isFinite(r.validUntil))||f.metadata!==null&&["productVersionId","description","category","thumbnailUrl"].some(k=>typeof f.metadata?.[k]!=="string"))return null;
    if(v.media!==undefined&&(!Array.isArray(v.media)||v.media.length>8||v.media.some((m:any)=>typeof m?.url!=='string'||m.url.length>2000||typeof m.alt!=='string'||!m.alt.trim()||m.alt.length>180)))return null;
    if(!validSaved(st.saved)||st.pending&&(!/^draft-write:[a-zA-Z0-9-]+$/.test(st.pending.key)||!validSaved(st.pending.saved)||typeof st.pending.input!=="object"||st.pending.input===null||st.pending.payload!==campaignDraftFingerprint(st.pending.input)))return null;
    return c;
  }catch{return null;}
}

export function SellerCreateDeal({onCreated,initialDraftId}:{onCreated:()=>void;initialDraftId?:string}) {
  const {language,text}=useDealLanguage();
  const steps=[text("Sản phẩm","Product"),text("Quyền phân phối","Distribution rights"),text("Giá và số lượng","Pricing and quantity"),text("Giao hàng","Delivery"),text("Kiểm tra và xuất bản","Review and publish")];
  const {token,user,circleCredentials}=useAuth(),{account,walletMode,broadcastPreparedOperation,preflightPreparedOperation}=useWeb3();
  const [circleAuthBusy,setCircleAuthBusy]=useState(false);
  const [previewOpen,setPreviewOpen]=useState(false);
  const [step,setStep]=useState(0),[product,setProduct]=useState<ProductItem|null>(null),[title,setTitle]=useState("");
  const [replacementFor,setReplacementFor]=useState<ReplacementFor|null>(null),initialOpened=useRef(false);
  const [previewMode,setPreviewMode]=useState<"desktop"|"mobile">("desktop");
  const [tiers,setTiers]=useState([{threshold:1,priceUSDC:"105"},{threshold:10,priceUSDC:"89"}]),[metric,setMetric]=useState("BUYER_COUNT"),[maxPerAccount,setMaxPerAccount]=useState("3"),[inventory,setInventory]=useState("0"),[duration,setDuration]=useState("7"),[sla,setSla]=useState("24");
  const [early,setEarly]=useState(false),[earlySlots,setEarlySlots]=useState("1"),[earlyAmount,setEarlyAmount]=useState("0"),[visibility,setVisibility]=useState("PUBLIC"),[method,setMethod]=useState("FILE_LINK");
  const [resources,setResources]=useState<ResourceItem[]>([]),[resource,setResource]=useState("");
  const [error,setError]=useState<UiMessage|null>(null),[busy,setBusy]=useState(false),[prepared,setPrepared]=useState<{campaign:CampaignDraftForChain&{title:string};operation:TransactionOperation}|null>(null),[operationKey,setOperationKey]=useState(()=>`publish:${crypto.randomUUID()}`);
  const [savedDraft,setSavedDraft]=useState<{id:string;version:number;payload:string}|null>(null);
  const protocolVersion=((deployment as {protocolVersion?:number}).protocolVersion===2?2:1) as 1|2;
  const [earlyMode,setEarlyMode]=useState<EarlyRebateMode>('FIXED'),[earlyPercent,setEarlyPercent]=useState('0');
  const deploymentScope=`${deployment.chainId}:${deployment.contracts.GroupDealHub.address.toLowerCase()}:${(deployment as {protocolVersion?:number}).protocolVersion||1}`;
  const checkpointStorageKey=`groupdeal_draft_editor:v1:${location.origin}:${deploymentScope}:${user?.id||"anonymous"}`;
  const probeStorageKey=`groupdeal_campaign_probe:v1:${location.origin}:${deploymentScope}:${user?.id||'anonymous'}`;
  const probeScope=useOperationScope([user?.id,token,user?.roles.join(','),deploymentScope].join('\u0000'));
  const [probeConfirmed,setProbeConfirmed]=useState(false);
  const [probePending,setProbePending]=useState<ProbeCheckpoint|null>(()=>readProbeCheckpoint(probeStorageKey,user?.id||'anonymous',deploymentScope));
  const probePendingRef=useRef(probePending),busyGuard=useRef(false);probePendingRef.current=probePending;
  const [resumeCheckpoint,setResumeCheckpoint]=useState(()=>readCheckpoint(checkpointStorageKey,protocolVersion));
  const editorForm=useRef<EditorForm|null>(null),alive=useRef(true),credential=useRef(token);credential.current=token;
  const [saveStatus,setSaveStatus]=useState<UiMessage>(""),[savePaused,setSavePaused]=useState(false),[syncing,setSyncing]=useState(false);
  const [conflictView,setConflictView]=useState<{id:string;version:number;input:ReturnType<typeof draftInput>}|null>(null);
  const saverRef=useRef<CampaignDraftAutosave|null>(null);
  if(!saverRef.current)saverRef.current=new CampaignDraftAutosave(()=>{
    const state=saverRef.current!.state;
    // Only public deal fields and opaque IDs are checkpointed; never credentials, resources or entitlements.
    if(editorForm.current)sessionStorage.setItem(checkpointStorageKey,JSON.stringify({schemaVersion:1,form:editorForm.current,save:state}));
    if(alive.current){setSavedDraft(state.saved);setSavePaused(state.blocked);}
  },async write=>{
    if(!credential.current)throw new DraftWriteError(uiMessage("Đăng nhập lại để kiểm tra lần lưu chưa xác nhận.","Sign in again to recover the unconfirmed save."),401);
    const response=await fetch(write.saved?`/api/campaigns/${encodeURIComponent(write.saved.id)}`:"/api/campaigns/draft",{method:write.saved?"PUT":"POST",headers:{Authorization:`Bearer ${credential.current}`,"Content-Type":"application/json","Idempotency-Key":write.key,"X-GroupDeal-Deployment":deploymentScope},body:JSON.stringify({...write.input,...(write.saved?{expectedVersion:write.saved.version}:{})}),signal:AbortSignal.timeout(10000)});
    const data=await response.json();if(!response.ok)throw new DraftWriteError(data.error||uiMessage("Lần lưu chưa hoàn tất","The save has not completed"),response.status);return data.campaign;
  });
  useEffect(()=>{alive.current=true;saverRef.current?.activate();return()=>{alive.current=false;saverRef.current?.close();};},[]);
  const restoredResource=useRef<string|null>(null);
  const restoredMetadata=useRef<{productVersionId:string;description:string;category:string;thumbnailUrl:string}|null>(null);
  const stepHeading=useRef<HTMLHeadingElement>(null);
  const stepNav=useRef<HTMLOListElement>(null);
  const [touched,setTouched]=useState<Record<string,boolean>>({}),[attemptedPricing,setAttemptedPricing]=useState(false);
  const pricingErrors=validateCampaignPricing({title,tiers,maxPerAccount,inventory,duration,early,earlySlots,earlyAmount,earlyMode,earlyPercent,protocolVersion},language);
  const fieldError=(id:string)=>(touched[id]||attemptedPricing)?pricingErrors[id]:undefined;
  // Reveal errors while editing, so blur cannot move the next pointer target before click.
  const validationProps=(id:string)=>({...(busy||probePending?{disabled:true}:{}),"aria-invalid":fieldError(id)?true:undefined,"aria-describedby":fieldError(id)?`${id}-error`:undefined,onFocus:()=>setTouched(old=>({...old,[id]:true}))});
  const errorLabel=(id:string)=>fieldError(id)?<span className="field-error" id={`${id}-error`}>{fieldError(id)}</span>:null;
  const focusField=(id:string)=>focusPageElement(document.getElementById(id));
  const continuePricing=()=>{
    setAttemptedPricing(true);const first=["deal-title",...tiers.flatMap((_,index)=>[`tier-threshold-${index}`,`tier-price-${index}`]),"deal-max","deal-inventory","deal-duration","deal-early-mode","deal-early-slots","deal-early-amount","deal-early-percent"].find(id=>pricingErrors[id]);
    if(first){focusField(first);return;}setStep(3);
  };
  useEffect(()=>{stepNav.current?.querySelector<HTMLElement>('[aria-current="step"]')?.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});focusPageElement(stepHeading.current);},[step]);
  const request=async(path:string,body?:unknown,method?:"PUT")=>{
    const response=await fetch(path,{method:method||(body===undefined?"GET":"POST"),headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json",...(path==="/api/campaigns/draft"?{"Idempotency-Key":operationKey}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
    const data=await response.json();if(!response.ok)throw new UiError(data.error||uiMessage("Thao tác chưa hoàn tất","The action has not completed"));return data;
  };
  useEffect(()=>{
    const controller=new AbortController();setResources([]);setResource("");
    if(product&&user)void productRequest(token,`/api/delivery/resources?productVersionId=${encodeURIComponent(product.version.id)}`,{signal:controller.signal}).then(data=>{if(controller.signal.aborted)return;const rows=readResources(data,user.id,product.version.id);setResources(rows);if(restoredResource.current&&rows.some(item=>item.id===restoredResource.current)){setResource(restoredResource.current);restoredResource.current=null;}}).catch(()=>{if(!controller.signal.aborted)setError(uiMessage('Chưa xác nhận tài nguyên của phiên bản này. Tải lại bản nháp để kiểm tra.','Resources for this version could not be confirmed. Reload the draft to check.'));});
    return()=>controller.abort();
  },[product,token]);
  const run=async(action:()=>Promise<void>)=>{if(busyGuard.current)return;busyGuard.current=true;setBusy(true);setError(null);try{await action();}catch(e){if(alive.current)setError(errorMessage(e,uiMessage("Thao tác chưa hoàn tất","The action has not completed")));}finally{busyGuard.current=false;if(alive.current)setBusy(false);}};
  const draftInput=()=>({title:(title||product?.version.title||"").trim(),description:restoredMetadata.current?.description??product?.version.description,category:restoredMetadata.current?.category??product?.version.category,thumbnailUrl:restoredMetadata.current?.thumbnailUrl??product?.version.thumbnailUrl,productVersionId:product?.version.id,metric,tiers,maxPerAccount:Number(maxPerAccount),inventoryLimit:Number(inventory),durationDays:Number(duration),deliverySlaHours:Number(sla),...earlyRebateDraftFields({early,earlySlots,earlyAmount,earlyMode,earlyPercent}),visibility,deliveryMethod:method,deliveryContentTemplate:""});
  const inputFingerprint=campaignDraftFingerprint(draftInput());
  const probeEditorRef=useRef({inputFingerprint,versionId:product?.version.id,resource,method});probeEditorRef.current={inputFingerprint,versionId:product?.version.id,resource,method};
  const form:EditorForm|null=product?{...(replacementFor?{replacementFor}:{}),product:publicProduct(product),title,tiers,metric,maxPerAccount,inventory,duration,sla,early,earlySlots,earlyAmount,earlyMode,earlyPercent,visibility,method,resource,metadata:restoredMetadata.current}:null;
  const formFingerprint=JSON.stringify(form);
  editorForm.current=form;
  useEffect(()=>{
    if(!form||prepared)return;
    try{sessionStorage.setItem(checkpointStorageKey,JSON.stringify({schemaVersion:1,form,save:saverRef.current!.state}));}
    catch{setSavePaused(true);setSaveStatus(uiMessage("Không lưu được checkpoint trình duyệt. Autosave dừng; giữ trang mở để bảo toàn nội dung.","The browser checkpoint could not be saved. Autosave is paused; keep this page open to preserve your edits."));}
  },[formFingerprint,prepared,checkpointStorageKey]);
  const performSave=async(input:DraftInput=draftInput())=>{
    if(probePendingRef.current)throw probeUnconfirmed();
    setSyncing(true);setSaveStatus(uiMessage("Đang đồng bộ bản nháp…","Syncing the draft…"));
    try{const saved=await saverRef.current!.save(input);if(alive.current){setSaveStatus(uiMessage("Đã đồng bộ bản nháp trên server.","The draft is synced with the server."));setSavePaused(false);}return saved;}
    catch(e){if(alive.current){setSavePaused(true);setSaveStatus(errorMessage(e,uiMessage("Chưa xác nhận lần lưu; giữ yêu cầu để thử lại.","The save is unconfirmed; keep this request for recovery.")));}throw e;}
    finally{if(alive.current)setSyncing(false);}
  };
  useEffect(()=>{
    if(!form||prepared||probePending||busy||syncing||savePaused||Object.keys(pricingErrors).length||savedDraft?.payload===inputFingerprint&&!saverRef.current!.state.pending)return;
    const timer=window.setTimeout(()=>{void performSave().catch(()=>{});},900);
    return()=>window.clearTimeout(timer);
  },[inputFingerprint,formFingerprint,prepared,probePending,busy,syncing,savePaused]);
  const saveDraft=async(isCurrent=()=>alive.current)=>{
    if(!isCurrent())throw probeChanged();
    if(!product||Object.keys(pricingErrors).length){setAttemptedPricing(true);setStep(2);throw new UiError(uiMessage("Kiểm tra lại các trường giá và số lượng trước khi lưu draft.","Review the pricing and quantity fields before saving the draft."));}
    const saved=await performSave();
    if(!isCurrent())throw probeChanged();
    // Acknowledged local equality cannot bypass a remote writer or publication pin.
    const current=await request(`/api/seller/campaign-drafts/${encodeURIComponent(saved.id)}`);
    if(current.draft.version!==saved.version||current.publication)throw new ProbeDraftConflict();
    return saved;
  };
  const compareConflict=()=>run(async()=>{
    const saved=saverRef.current!.state.saved;if(!saved)throw new UiError(uiMessage("Lần tạo draft bị từ chối; kiểm tra hồ sơ sản phẩm và đăng nhập trước khi phục hồi.","Draft creation was rejected; review the product profile and sign in before recovering."));
    const current=await request(`/api/seller/campaign-drafts/${encodeURIComponent(saved.id)}`);
    if(current.publication)throw new UiError(uiMessage("Draft đã có publish intent. Giữ nội dung local; phục hồi intent qua lịch sử giao dịch.","The draft has a publish intent. Keep your local edits and recover the intent through transaction history."));
    if(current.draft.input.productVersionId!==product?.version.id)throw new UiError(uiMessage("Phiên bản sản phẩm đã khác. Giữ nội dung local và mở riêng draft server để kiểm tra license.","The product version has changed. Keep your local edits and open the server draft separately to review its license."));
    setConflictView({id:current.draft.id,version:current.draft.version,input:current.draft.input});
  });
  const adoptServerVersion=()=>{
    if(!conflictView)return;
    saverRef.current!.restore({saved:{id:conflictView.id,version:conflictView.version,payload:campaignDraftFingerprint(conflictView.input)},pending:null,blocked:false});setConflictView(null);setSavePaused(true);setSaveStatus(uiMessage("Giữ nguyên nội dung local và dùng version server làm mốc. Kiểm tra rồi lưu để áp dụng; nếu server đổi tiếp sẽ dừng lần nữa.","Local edits are preserved with the server version as their base. Review and save to apply them; another server change will pause saving again."));
  };
  const applyForm=(f:EditorForm)=>{
    setReplacementFor(f.replacementFor??null);restoredMetadata.current=f.metadata;restoredResource.current=f.resource;setProduct(f.product);setTitle(f.title);setTiers(f.tiers);setMetric(f.metric);setMaxPerAccount(f.maxPerAccount);setInventory(f.inventory);setDuration(f.duration);setSla(f.sla);setEarly(f.early);setEarlySlots(f.earlySlots);setEarlyAmount(f.earlyAmount);setEarlyMode(f.earlyMode??"FIXED");setEarlyPercent(f.earlyPercent??"0");setVisibility(f.visibility);setMethod(f.method);setTouched({});setAttemptedPricing(false);setResource("");
  };
  const resumeLocal=()=>{
    if(!resumeCheckpoint||saverRef.current!.writing)return;
    editorForm.current=resumeCheckpoint.form;saverRef.current!.restore(resumeCheckpoint.save);applyForm(resumeCheckpoint.form);setResumeCheckpoint(null);setOperationKey(resumeCheckpoint.save.saved?`publish:${resumeCheckpoint.save.saved.id}`:`publish:${crypto.randomUUID()}`);setStep(2);setSavePaused(true);setSaveStatus(resumeCheckpoint.save.blocked?uiMessage("CONFLICT: giữ nội dung local để đối chiếu bản server; không tự ghi đè.","CONFLICT: local edits are preserved for comparison with the server draft; saving remains paused."):uiMessage("Đã khôi phục nội dung trên trình duyệt. Kiểm tra rồi tiếp tục đồng bộ đúng lần lưu chưa xác nhận.","Browser edits have been restored. Review them, then resume the exact unconfirmed save."));
  };
  const openDraft=(id:string)=>run(async()=>{
    if(probePendingRef.current&&('unverified' in probePendingRef.current||probePendingRef.current.campaignId!==id))throw probeChanged();
    if(saverRef.current!.writing||saverRef.current!.state.pending||resumeCheckpoint?.save.pending)throw new UiError(uiMessage("Phục hồi lần lưu chưa xác nhận trước khi mở draft khác.","Recover the unconfirmed save before opening another draft."));
    const data=await request(`/api/seller/campaign-drafts/${encodeURIComponent(id)}`),input=data.draft.input;
    if((data.draft.protocolVersion??1)!==protocolVersion||!["FILE_LINK","LICENSE_KEY","WEBHOOK"].includes(input.deliveryMethod))throw new UiError(uiMessage("Bản nháp này cần editor/provider phù hợp; chưa chuyển đổi điều khoản tự động.","This draft needs a compatible editor or provider. Its terms have been preserved."));
    const earlyForm=earlyRebateFormFromDraft(input,protocolVersion);
    if(data.draft.replacementFor&&!readReplacementFor(data.draft.replacementFor))throw new UiError(uiMessage('Liên kết campaign gốc cần kiểm tra lại.','The original campaign link needs review.'));setReplacementFor(readReplacementFor(data.draft.replacementFor));
    restoredMetadata.current={productVersionId:input.productVersionId,description:input.description,category:input.category,thumbnailUrl:input.thumbnailUrl};restoredResource.current=data.draft.resourceId;setProduct(data.product);setTitle(input.title);setMetric(input.metric);setTiers(input.tiers);setMaxPerAccount(String(input.maxPerAccount));setInventory(String(input.inventoryLimit));setDuration(String(input.durationDays));setSla(String(input.deliverySlaHours));setEarly(input.earlyRebateEnabled);setEarlySlots(String(input.earlySlotsCount||1));setEarlyAmount(earlyForm.earlyAmount);setEarlyMode(earlyForm.earlyMode);setEarlyPercent(earlyForm.earlyPercent);setVisibility(input.visibility);setMethod(input.deliveryMethod);setTouched({});setAttemptedPricing(false);
    editorForm.current=null;saverRef.current!.restore({saved:{id:data.draft.id,version:data.draft.version,payload:campaignDraftFingerprint(input)},pending:null,blocked:false});setResumeCheckpoint(null);setConflictView(null);setSavePaused(false);setSaveStatus("");setOperationKey(data.publication?.operation.idempotencyKey||`publish:${data.draft.id}`);setPrepared(data.publication);setStep(data.publication?4:2);
  });
  const prepare=async(recover=false)=>{
    if(busyGuard.current||syncing||saverRef.current!.writing||!user||!token||!user.roles.includes('seller'))return;
    const ticket=probeScope.start();if(!ticket)return;busyGuard.current=true;setBusy(true);setError(null);let sent=false,receiptVerified=false,display:UiMessage|null=null;
    try{
      let retained=probePendingRef.current;
      if(retained&&'unverified' in retained)throw probeUnconfirmed();
      if(recover){
        if(!retained)throw probeUnconfirmed();
        const data=await productRequest(token,'/api/delivery/resource-commands/'+encodeURIComponent(retained.commandId));if(!ticket.current())return;const receipt=readProbeResult(data,retained);if(receipt.status==='CANCELED'){clearProbeCheckpoint(probeStorageKey);probePendingRef.current=null;setProbePending(null);setError(uiMessage('Lần kiểm tra trước đã được hủy. Bản nháp được giữ; kiểm tra lại trước khi tiếp tục.','The previous delivery check was canceled. The draft is retained; review it before continuing.'));return;}receiptVerified=true;setProbeConfirmed(true);
      }else{
        if(retained)throw probeUnconfirmed();
        if(Object.keys(pricingErrors).length){setAttemptedPricing(true);setStep(2);display=uiMessage('Kiểm tra lại các trường giá và số lượng trước khi lưu draft.','Review the pricing and quantity fields before saving the draft.');throw Error('PROBE_PRICING_INVALID')}
        const selected=resources.find(r=>r.id===resource);
        if(!product||!selected||!['FILE_LINK','LICENSE_KEY'].includes(method)){display=uiMessage('Chọn phiên bản sản phẩm và tài nguyên giao hàng trước','Select a product version and a delivery resource first');throw Error('PROBE_RESOURCE_REQUIRED')}
        const snapshot=probeEditorRef.current,inputDigest=await productDigest(snapshot.inputFingerprint);if(!ticket.current())return;
        const saved=await saveDraft(ticket.current);if(!ticket.current())return;
        if(probeEditorRef.current.inputFingerprint!==snapshot.inputFingerprint||probeEditorRef.current.resource!==snapshot.resource||probeEditorRef.current.method!==snapshot.method)throw probeChanged();
        const pending:ProbePending={schema:1,actorId:user.id,scope:deploymentScope,commandId:crypto.randomUUID(),campaignId:saved.id,draftVersion:saved.version,productVersionId:product.version.id,resourceId:selected.id,method:method as ProbePending['method'],sha256:selected.sha256,inputDigest,publishKey:operationKey};
        try{saveProbeCheckpoint(probeStorageKey,pending)}catch(e){display=uiMessage('Chưa lưu được checkpoint kiểm tra giao hàng. Kiểm tra bộ nhớ trình duyệt trước khi gửi.','The delivery check checkpoint could not be saved. Check browser storage before sending.');throw e}probePendingRef.current=pending;setProbePending(pending);retained=pending;sent=true;
        const data=await productRequest(token,`/api/campaigns/${encodeURIComponent(saved.id)}/test-delivery`,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':pending.commandId},body:JSON.stringify({resourceId:pending.resourceId})});if(!ticket.current())return;readProbeAck(data,pending);receiptVerified=true;setProbeConfirmed(true);
      }
      if(!retained||'unverified' in retained)throw probeUnconfirmed();const pending=retained,view=probeEditorRef.current;
      const matches=()=>{const current=probeEditorRef.current;return current.inputFingerprint===view.inputFingerprint&&current.versionId===view.versionId&&current.resource===view.resource&&current.method===view.method};
      if(view.versionId!==pending.productVersionId||view.resource!==pending.resourceId||view.method!==pending.method||await productDigest(view.inputFingerprint)!==pending.inputDigest)throw probeChanged();if(!ticket.current())return;
      const data:any=await productRequest(token,`/api/seller/campaign-drafts/${encodeURIComponent(pending.campaignId)}`);if(!ticket.current())return;
      if(data?.draft?.id!==pending.campaignId||data.draft.version!==pending.draftVersion||data.draft.input?.productVersionId!==pending.productVersionId||data.draft.input?.deliveryMethod!==pending.method||await productDigest(campaignDraftFingerprint(data.draft.input))!==pending.inputDigest)throw probeChanged();if(!ticket.current())return;if(!matches())throw probeChanged();
      const result:any=data.publication||await productRequest(token,`/api/campaigns/${encodeURIComponent(pending.campaignId)}/prepare-publish`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idempotencyKey:pending.publishKey})});if(!ticket.current())return;
      if(!matches()||result?.campaign?.id!==pending.campaignId||result.operation?.action!=='PUBLISH'||result.operation.resourceId!==pending.campaignId||result.operation.idempotencyKey!==pending.publishKey)throw probeChanged();
      clearProbeCheckpoint(probeStorageKey);probePendingRef.current=null;setProbePending(null);setProbeConfirmed(false);setPrepared(result);setOperationKey(pending.publishKey);setStep(4);
    }catch(e){if(ticket.current()){
      if(sent&&e instanceof ProductRequestFailure&&e.resourceInputRejected){try{clearProbeCheckpoint(probeStorageKey);probePendingRef.current=null;setProbePending(null);display=e.displayMessage}catch{display=probeUnconfirmed().displayMessage}}
      setError(display??(e instanceof ProbeDraftConflict||e instanceof UiError&&receiptVerified?e.displayMessage:probePendingRef.current?(receiptVerified?probePreparationUnfinished():probeUnconfirmed()).displayMessage:uiMessage('Chưa lưu hoặc kiểm tra được bản nháp. Giữ nội dung và mở lại bản nháp để kiểm tra.','The draft could not be saved or checked. Keep your edits and reopen the draft to review.')));
    }}finally{if(ticket.current()){busyGuard.current=false;setBusy(false);ticket.finish()}}
  };
  const cancelProbe=async()=>{
    const retained=probePendingRef.current;if(!retained||'unverified' in retained||busyGuard.current||syncing||saverRef.current!.writing||!user||!token||!user.roles.includes('seller')||retained.actorId!==user.id||retained.scope!==deploymentScope)return;
    const ticket=probeScope.start();if(!ticket)return;busyGuard.current=true;setBusy(true);setError(null);
    try{saveProbeCheckpoint(probeStorageKey,retained);const data=await productRequest(token,'/api/delivery/resource-commands/'+encodeURIComponent(retained.commandId)+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!ticket.current())return;const receipt=readProbeTerminalReceipt(data,retained);if(receipt.status==='CANCELED'){clearProbeCheckpoint(probeStorageKey);probePendingRef.current=null;setProbePending(null);setError(uiMessage('Lần kiểm tra trước đã được hủy. Bản nháp được giữ; kiểm tra lại trước khi tiếp tục.','The previous delivery check was canceled. The draft is retained; review it before continuing.')); }else{
      setProbeConfirmed(true);
      const snapshot=probeEditorRef.current;
      const view=await productRequest(token,'/api/seller/campaign-drafts/'+encodeURIComponent(retained.campaignId));if(!ticket.current())return;
      const publication=await confirmedProbePublication(view,retained,deploymentScope,snapshot.inputFingerprint);if(!ticket.current())return;
      const current=probePendingRef.current;
      if(!current||'unverified' in current||current.commandId!==retained.commandId||probeEditorRef.current.inputFingerprint!==snapshot.inputFingerprint||probeEditorRef.current.resource!==retained.resourceId||probeEditorRef.current.versionId!==retained.productVersionId||probeEditorRef.current.method!==retained.method)throw probeChanged();
      if(publication){clearProbeCheckpoint(probeStorageKey);probePendingRef.current=null;setProbePending(null);setProbeConfirmed(false);setPrepared(publication);setOperationKey(retained.publishKey);setStep(4);}
    }
}catch(e){if(ticket.current())setError(managedOperationError(e,probeUnconfirmed().displayMessage));}finally{if(ticket.current()){busyGuard.current=false;setBusy(false);ticket.finish()}}
  };
  const publish=()=>run(async()=>{
    if(probePendingRef.current)throw probeUnconfirmed();
    if(!prepared||!user)throw new UiError(uiMessage("Chuẩn bị điều khoản trước khi ký","Prepare the terms before signing"));
    const key=checkpointKey(user.id,prepared.operation.id),saved=localBroadcast(user.id,prepared.operation.id)||prepared.operation.txHash;
    if(saved) {const recovered=await request(`/api/transactions/${prepared.operation.id}/recover`,{txHash:saved});if(recovered.operation?.phase!=="PROJECTED")throw new UiError(uiMessage("Receipt chưa ghép vào projection; giữ intent để tiếp tục kiểm tra.","The receipt has not been projected yet. Keep this intent for further recovery."));localStorage.removeItem(key);sessionStorage.removeItem(checkpointStorageKey);onCreated();return;}
    if(prepared.operation.phase!=="PREPARED")throw new UiError(uiMessage("Intent đang chờ xác minh nhưng chưa có hash. Kiểm tra lịch sử ví và phục hồi intent; không ký lại.","The intent is awaiting verification without a transaction hash. Check wallet history and recover this intent; do not sign again."));
    if(!account||account.toLowerCase()!==prepared.operation.principal.toLowerCase())throw new UiError(uiMessage("Kết nối đúng ví nhận tiền của seller trước khi ký","Connect the seller payout wallet before signing"));
    await preflightPreparedOperation(prepared.operation);if(!alive.current)return;
    const ready=await operationRequest<{operation:TransactionOperation}>(token,`/api/transactions/${prepared.operation.id}/ready`,{});
    setPrepared(old=>old?{...old,operation:ready.operation}:old);
    const chain=await broadcastPreparedOperation(ready.operation,async hash=>{
      broadcastCheckpoint(user.id,prepared.operation,hash);
      setPrepared(old=>old?{...old,operation:{...old.operation,txHash:hash,phase:"SUBMITTED"}}:old);
      await request(`/api/transactions/${prepared.operation.id}/submit`,{txHash:hash});await observeBroadcast(token,prepared.operation.id,hash);
    });
    const recovered=await request(`/api/transactions/${prepared.operation.id}/recover`,{txHash:chain.txHash});if(recovered.operation?.phase!=="PROJECTED")throw new UiError(uiMessage("Receipt chưa ghép vào projection; giữ intent để tiếp tục kiểm tra.","The receipt has not been projected yet. Keep this intent for further recovery."));localStorage.removeItem(key);sessionStorage.removeItem(checkpointStorageKey);onCreated();
  });
  let maximumSaving:string|null=null;
  try{const first=ethers.parseUnits(tiers[0].priceUSDC,6),last=ethers.parseUnits(tiers[tiers.length-1].priceUSDC,6);if(first>0n&&last<=first)maximumSaving=`${((first-last)*10000n/first)/100n}%`;}catch{}
  let previewTiers:{threshold:number;price:string}[]|null=null;
  try { previewTiers=tiers.map(tier=>({threshold:tier.threshold,price:ethers.parseUnits(tier.priceUSDC,6).toString()})); } catch {}
  const approved=product?.rights.some(r=>r.status==="APPROVED"&&(r.validUntil||0)>Date.now()/1000+Number(duration)*86400+Number(sla)*3600);
  useEffect(()=>{if(initialDraftId&&!initialOpened.current){initialOpened.current=true;void openDraft(initialDraftId);}},[initialDraftId]);
  return <div className="seller-create-layout">
    <aside className="workspace-sidebar"><div className="wizard-intro"><h2>{text("Tạo deal","Create deal")}</h2><button type="button" className="btn btn-secondary" disabled={!product||busy||!!probePending} aria-haspopup="dialog" aria-controls="draft-preview-dialog" onClick={()=>setPreviewOpen(true)}><Eye size={18} aria-hidden="true"/>{text("Xem trước","Preview")}</button></div><ol className="wizard-steps" ref={stepNav}>{steps.map((label,index)=><li key={index}><button type="button" aria-current={step===index?"step":undefined} disabled={index>step||busy||!!prepared} onClick={()=>setStep(index)}><span>{index+1}</span>{label}</button></li>)}</ol><p className="muted">{text("Arc Testnet · Fee nền tảng 0%. Ví seller ký để xuất bản.","Arc Testnet · 0% platform fee. The seller wallet signs to publish.")}</p></aside>
    <section className="wizard-main" aria-labelledby="wizard-step-title">
      <p className="muted">{text("Deal mới cần username. ","New deals require a username. ")}<a href="/seller/profile" target="_blank" rel="noopener noreferrer">{text("Mở hồ sơ người bán","Open seller profile")}</a></p>
      <h2 id="wizard-step-title" ref={stepHeading} tabIndex={-1}>{steps[step]}</h2>{error&&<div className="notice notice-error" role="alert">{messageText(error,language)}</div>}{probePending&&<div className="notice notice-warning" role="status"><p>{probeConfirmed?text("Kiểm tra giao hàng đã hoàn tất. Tiếp tục kiểm tra bản nháp và điều khoản; không chạy lại lần kiểm tra này.","Delivery check confirmed. Continue reviewing the draft and terms without repeating the check."):text("Giữ bản nháp cho lần kiểm tra giao hàng chưa hoàn tất. Mở hoặc khôi phục đúng bản nháp rồi kiểm tra biên nhận để tiếp tục.","Keep the draft for the unfinished delivery check. Open or restore the matching draft, then check its receipt to continue.")}</p><button className="btn btn-secondary" type="button" disabled={busy||syncing||"unverified" in probePending} onClick={()=>void prepare(true)}>{probeConfirmed?text("Tiếp tục với biên nhận đã xác nhận","Continue with confirmed receipt"):text("Kiểm tra biên nhận giao hàng","Check delivery receipt")}</button>{!("unverified" in probePending)&&<><p>{text("Chỉ hủy nếu lần kiểm tra chưa hoàn tất. Nếu đã thành công, hệ thống đọc lại bản nháp và dùng yêu cầu xuất bản đã có.","Cancel only an unfinished check. A completed check reopens the draft and reuses an existing publication intent.")}</p><button className="btn btn-secondary" type="button" disabled={busy||syncing} style={{maxWidth:"100%",whiteSpace:"normal"}} onClick={()=>void cancelProbe()}>{text("Kiểm tra hoặc hủy lần kiểm tra đang chờ","Check or cancel pending delivery check")}</button></>}</div>}
      {step>=2&&product&&<div className="wizard-completed"><section><div><p className="eyebrow">{text("Sản phẩm đã chọn","Selected product")}</p><h2>{product.version.title}</h2><p>{product.license.edition} · {product.license.seatsPerUnit} {text("seat/đơn vị","seats/unit")}</p></div><button className="btn btn-secondary" type="button" disabled={busy||!!prepared||!!probePending} onClick={()=>setStep(0)}>{text("Sửa sản phẩm","Edit product")}</button></section><section><div><p className="eyebrow">{text("Quyền phân phối","Distribution rights")}</p><p className={approved?"rights-approved":"muted"}>{approved?text("Đã duyệt cho phiên bản và thời hạn này","Approved for this version and delivery period"):text("Cần kiểm tra lại thời hạn phê duyệt","Approval period needs review")}</p></div><button className="btn btn-secondary" type="button" disabled={busy||!!prepared||!!probePending} onClick={()=>setStep(1)}>{text("Xem quyền","Review rights")}</button></section></div>}
      {replacementFor&&<p className="notice" data-replacement-origin>{text("Campaign thay thế cho ","Replacement for ")}<a href={"#campaign-"+encodeURIComponent(replacementFor.campaignId)}>{replacementFor.campaignId}</a>. {text("Đơn hàng và quyền của campaign gốc giữ nguyên; draft này cần kiểm tra và chữ ký xuất bản riêng.","The original orders and access remain unchanged; this draft needs its own review and publication signature.")}</p>}
      {savedDraft&&<p className="draft-save-summary" style={{overflowWrap:"anywhere"}} role="status">{text("Bản nháp ","Draft ")}{savedDraft.id} · version {savedDraft.version} · {savedDraft.payload===campaignDraftFingerprint(draftInput())&&Object.keys(pricingErrors).length===0?text("đã lưu nội dung hiện tại","current edits saved"):text("có thay đổi chưa lưu","unsaved changes")}{text(". Autosave có version, không ghi đè khi xung đột.",". Versioned autosave pauses on conflicts.")}</p>}
      {(saveStatus||product&&Object.keys(pricingErrors).length>0)&&<div className="notice" role="status"><p>{(saveStatus?messageText(saveStatus,language):"")||text("Nội dung chưa hợp lệ được giữ trên trình duyệt trong tab này; sửa trường lỗi để autosave lên server.","Invalid edits are kept in this browser tab. Correct the fields to autosave them to the server.")}</p>{savePaused&&!prepared&&!saverRef.current!.state.blocked&&<button className="btn btn-secondary" type="button" disabled={busy||syncing||!!probePending||Object.keys(pricingErrors).length>0&&!saverRef.current!.state.pending} onClick={()=>void run(async()=>{if(saverRef.current!.state.pending)await performSave(saverRef.current!.state.pending.input);else await saveDraft();})}>{text("Kiểm tra và tiếp tục đồng bộ","Check and resume sync")}</button>}</div>}
      {savePaused&&!prepared&&saverRef.current!.state.blocked&&<button className="btn btn-secondary" type="button" disabled={busy||syncing||!!probePending} onClick={()=>void compareConflict()}>{text("Đối chiếu phiên bản server","Compare server version")}</button>}
      {conflictView&&<section className="glass-card" aria-label={text("Đối chiếu bản nháp","Compare drafts")}><h2>{text("Bản server · version ","Server draft · version ")}{conflictView.version}</h2><p>{text("Tên: ","Name: ")}{conflictView.input.title}</p><p>{text("Phiên bản sản phẩm: ","Product version: ")}{conflictView.input.productVersionId}</p><p>{text("Mốc: ","Metric: ")}{conflictView.input.metric} {text(" · tối đa mỗi account "," · account limit ")}{conflictView.input.maxPerAccount} {text(" · tồn kho "," · inventory ")}{conflictView.input.inventoryLimit} · {conflictView.input.durationDays} {text(" ngày"," days")}</p><ul>{conflictView.input.tiers.map((tier,index)=><li key={index}>{text("Ngưỡng ","Threshold ")}{tier.threshold}: {tier.priceUSDC} {text(" USDC/đơn vị"," USDC/unit")}</li>)}</ul><p>{text("Rebate thêm: ","Extra rebate: ")}{earlyRebateDescription(conflictView.input,language,protocolVersion)} · SLA {conflictView.input.deliverySlaHours} {text(" giờ · "," hours · ")}{conflictView.input.deliveryMethod} · {conflictView.input.visibility}</p><p>{text("Nội dung bạn đang sửa được giữ nguyên. Dùng version này làm mốc rồi lưu sẽ áp dụng nội dung local lên draft; chưa xuất bản hay yêu cầu chữ ký.","Your edits are preserved. Saving with this version as the base applies your local edits to the draft. Publishing and signing are separate steps.")}</p><button type="button" className="btn btn-secondary" disabled={busy||syncing||!!probePending} onClick={adoptServerVersion}>{text("Giữ nội dung local, dùng version server","Keep local edits, use server version")}</button></section>}
      {step===0&&<>{resumeCheckpoint&&<section className="glass-card"><h2>{text("Phiên chỉnh sửa trên trình duyệt","Browser editing session")}</h2><p>{text("Tab này còn nội dung hoặc lần lưu chưa xác nhận. Chỉ lưu trường công khai và ID tài nguyên; không lưu file hay khóa bí mật.","This tab has edits or an unconfirmed save. It stores public draft fields and opaque resource IDs, without resource bytes or secret keys.")}</p><button type="button" className="btn btn-secondary" disabled={busy||syncing} onClick={resumeLocal}>{text("Khôi phục phiên chỉnh sửa","Restore editing session")}</button></section>}<SavedCampaignDrafts busy={busy||syncing} onOpen={id=>void openDraft(id)}/><SellerProductPicker disabled={busy||syncing} onSelect={item=>{if(probePendingRef.current||saverRef.current!.writing||saverRef.current!.state.pending||saverRef.current!.state.blocked||resumeCheckpoint?.save.pending){setError(uiMessage("Phục hồi lần lưu hiện tại trước khi chọn phiên bản khác.","Recover the current save before selecting another version."));return;}if(!replacementFor)saverRef.current!.restore({saved:null,pending:null,blocked:false});setResumeCheckpoint(null);setSaveStatus("");restoredMetadata.current=null;restoredResource.current=null;setProduct(item);setTitle(item.version.title);setStep(1);}}/></>}
      {step===1&&<section className="glass-card"><h2>{product?.version.title}</h2><dl className="detail-list"><dt>License</dt><dd>{product?.license.edition} · {product?.license.seatsPerUnit} {text(" seat/đơn vị"," seats/unit")}</dd><dt>{text("Phạm vi","Usage scope")}</dt><dd>{product?.license.usageScope==="COMMERCIAL"?text("Thương mại","Commercial"):text("Cá nhân","Personal")}</dd><dt>{text("Thời hạn","Duration")}</dt><dd>{product?.license.durationDays===null?text("Lâu dài theo license","Perpetual under the license"):`${product?.license.durationDays} ${text("ngày","days")}`}</dd><dt>{text("Quyền phân phối","Distribution rights")}</dt><dd>{approved?text("Đã duyệt cho phiên bản này và đủ thời hạn giao hàng","Approved for this version through the delivery period"):text("Chưa có phê duyệt đủ thời hạn; hoàn thiện hồ sơ ở bước Sản phẩm","Approval does not cover the delivery period yet; complete the profile in the Product step")}</dd></dl><p>{product?.license.usageTerms}</p></section>}
      {step===2&&<form className="glass-card" noValidate onSubmit={e=>{e.preventDefault();continuePricing();}}>
        {attemptedPricing&&Object.keys(pricingErrors).length>0&&<div role="alert" className="notice notice-error"><p>{text("Sửa các trường sau trước khi tiếp tục:","Correct these fields before continuing:")}</p><ul>{Object.entries(pricingErrors).map(([id,message])=><li key={id}><button className="field-error-link" type="button" onClick={()=>focusField(id)}>{message}</button></li>)}</ul></div>}
        <label className="form-group" htmlFor="deal-title"><span className="form-label">{text("Tên deal","Deal name")}</span><input id="deal-title" className="form-input" value={title} onChange={e=>setTitle(e.target.value)} required {...validationProps("deal-title")}/>{errorLabel("deal-title")}</label>
        <label className="form-group" htmlFor="deal-metric"><span className="form-label">{text("Mốc mở giá","Pricing milestone")}</span><select id="deal-metric" disabled={busy||!!probePending} className="form-select" value={metric} onChange={e=>setMetric(e.target.value)}><option value="BUYER_COUNT">{text("Số tài khoản đủ điều kiện","Eligible account count")}</option><option value="UNITS_COUNT">{text("Tổng đơn vị cam kết","Total committed units")}</option></select></label>
        <fieldset><legend>{text("2–5 bậc giá; ngưỡng tăng, giá giảm","2–5 tiers; increasing thresholds and decreasing prices")}</legend>{tiers.map((tier,index)=><div className="tier-editor-row" key={index}><label htmlFor={`tier-threshold-${index}`}>{text("Ngưỡng ","Threshold ")}{index+1}<input id={`tier-threshold-${index}`} className="form-input" type="number" min="1" value={tier.threshold} disabled={index===0} onChange={e=>setTiers(tiers.map((t,i)=>i===index?{...t,threshold:Number(e.target.value)}:t))} {...validationProps(`tier-threshold-${index}`)}/>{errorLabel(`tier-threshold-${index}`)}</label><label htmlFor={`tier-price-${index}`}>{text("USDC/đơn vị","USDC/unit")}<input id={`tier-price-${index}`} className="form-input" inputMode="decimal" value={tier.priceUSDC} onChange={e=>setTiers(tiers.map((t,i)=>i===index?{...t,priceUSDC:e.target.value}:t))} {...validationProps(`tier-price-${index}`)}/>{errorLabel(`tier-price-${index}`)}</label>{index>1&&<button className="btn btn-secondary" type="button" disabled={busy||!!probePending} onClick={()=>setTiers(tiers.filter((_,i)=>i!==index))}>{text("Xóa bậc ","Remove tier ")}{index+1}</button>}</div>)}<button className="btn btn-secondary" type="button" disabled={busy||!!probePending||tiers.length>=5} onClick={()=>setTiers([...tiers,{threshold:tiers[tiers.length-1].threshold+10,priceUSDC:""}])}>{text("Thêm bậc","Add tier")}</button></fieldset>
        <div className="form-grid">{([['deal-max',text("Giới hạn mỗi account","Per-account limit"),maxPerAccount,setMaxPerAccount],['deal-inventory',text("Tồn kho; 0 nếu không giới hạn","Inventory; 0 for unlimited"),inventory,setInventory],['deal-duration',text("Thời gian deal, 1–30 ngày","Deal duration, 1–30 days"),duration,setDuration]] as const).map(([id,label,value,set])=><label className="form-group" htmlFor={id} key={id}><span className="form-label">{label}</span><input id={id} className="form-input" type="number" value={value} onChange={e=>set(e.target.value)} required {...validationProps(id)}/>{errorLabel(id)}</label>)}</div>
        <label><input type="checkbox" disabled={busy||!!probePending} checked={early} onChange={e=>setEarly(e.target.checked)}/> {text(" Thêm rebate cho early supporter"," Add an early supporter rebate")}</label>{early&&<div className="form-grid">{protocolVersion===2&&<label htmlFor="deal-early-mode">{text("Cách tính rebate thêm","Early rebate method")}<select id="deal-early-mode" className="form-select" value={earlyMode} onChange={e=>setEarlyMode(e.target.value as EarlyRebateMode)} {...validationProps('deal-early-mode')}><option value="FIXED">{text("Số USDC cố định","Fixed USDC amount")}</option><option value="PERCENTAGE">{text("Tỷ lệ phần trăm","Percentage")}</option></select>{errorLabel('deal-early-mode')}</label>}<label htmlFor="deal-early-slots">{text("Số suất","Early slots")}<input id="deal-early-slots" className="form-input" type="number" value={earlySlots} onChange={e=>setEarlySlots(e.target.value)} {...validationProps("deal-early-slots")}/>{errorLabel("deal-early-slots")}</label>{earlyMode==='PERCENTAGE'&&protocolVersion===2?<label htmlFor="deal-early-percent">{text("Rebate phần trăm cho đơn vị đầu","Percentage rebate for the first unit")}<input id="deal-early-percent" className="form-input" inputMode="decimal" maxLength={6} value={earlyPercent} onChange={e=>setEarlyPercent(e.target.value)} {...validationProps('deal-early-percent')}/>{errorLabel('deal-early-percent')}</label>:<label htmlFor="deal-early-amount">{text("Rebate USDC cho đơn vị đầu","USDC rebate for the first unit")}<input id="deal-early-amount" className="form-input" inputMode="decimal" value={earlyAmount} onChange={e=>setEarlyAmount(e.target.value)} {...validationProps("deal-early-amount")}/>{errorLabel("deal-early-amount")}</label>}<p className="muted">{protocolVersion===2?text("Rebate thêm chỉ áp dụng một lần cho đơn vị đầu của mỗi account đủ điều kiện, tối đa bằng giá đơn vị sau finalize; không nhân theo số lượng.","The extra rebate applies once to the first unit of each eligible account, capped at the unit price after finalization; it is not multiplied by quantity."):text("Với deployment v1, rebate thêm phải không vượt giá bậc thấp nhất.","On deployment v1, the extra rebate must not exceed the lowest tier price.")}</p></div>}
        <div className="action-row"><button className="btn btn-secondary" type="button" disabled={busy||!!probePending} onClick={()=>void run(async()=>{await saveDraft();})}>{busy?text("Đang lưu…","Saving…"):text("Lưu bản nháp","Save draft")}</button><button className="btn btn-primary" disabled={busy}>{text("Tiếp tục: giao hàng","Continue: delivery")}</button></div>
      </form>}
      {step===3&&<section className="glass-card"><label className="form-group" htmlFor="deal-method"><span className="form-label">{text("Cách nhận hàng","Delivery method")}</span><select id="deal-method" disabled={busy||!!probePending} className="form-select" value={method} onChange={e=>setMethod(e.target.value)}><option value="FILE_LINK">{text("Tải tài nguyên được bảo vệ","Protected resource download")}</option><option value="LICENSE_KEY">{text("Mã truy cập tài nguyên GroupDeal","GroupDeal resource access code")}</option><option value="WEBHOOK">{text("Webhook qua provider đã xác minh","Webhook through a verified provider")}</option><option disabled>{text("Invite: cần provider thật","Invite: requires a real provider")}</option></select></label>{method==="WEBHOOK"?<ProviderCampaignSetup deploymentScope={deploymentScope} inputFingerprint={probeEditorRef.current.inputFingerprint} productVersionId={product?.version.id??""} saveDraft={saveDraft} onBusy={value=>{busyGuard.current=value;setBusy(value)}} onPrepared={(value,key)=>{setPrepared(value);setOperationKey(key);setStep(4)}}/>:<><label className="form-group" htmlFor="deal-resource"><span className="form-label">{text("Tài nguyên đã tải lên","Uploaded resource")}</span><select id="deal-resource" disabled={busy||!!probePending} className="form-select" value={resource} onChange={e=>setResource(e.target.value)}><option value="">{text("Chọn file thật","Select an uploaded file")}</option>{resources.map(r=><option key={r.id} value={r.id}>{r.fileName} · {r.availableLicenses} {text(" mã sẵn sàng"," codes available")}</option>)}</select></label>{resources.length===0&&<p>{text("Quay lại Sản phẩm để tải tài nguyên lên.","Return to Product to upload a delivery resource.")}</p>}</>}<div className="form-grid"><label htmlFor="deal-sla">{text("SLA giao hàng","Delivery SLA")}<select id="deal-sla" disabled={busy||!!probePending} className="form-select" value={sla} onChange={e=>setSla(e.target.value)}><option value="24">{text("24 giờ sau finalize","24 hours after finalization")}</option><option value="48">{text("48 giờ sau finalize","48 hours after finalization")}</option></select></label><label htmlFor="deal-visibility">{text("Hiển thị","Visibility")}<select id="deal-visibility" disabled={busy||!!probePending} className="form-select" value={visibility} onChange={e=>setVisibility(e.target.value)}><option value="PUBLIC">{text("Công khai","Public")}</option><option value="UNLISTED">{text("Chỉ qua link","Unlisted")}</option></select></label></div>{method!=="WEBHOOK"&&<button className="btn btn-primary" disabled={busy||syncing||!!probePending||!resource} onClick={()=>void prepare()}>{busy?text("Đang kiểm tra…","Checking…"):text("Lưu draft và kiểm tra điều khoản","Save draft and check terms")}</button>}</section>}
      {step===4&&prepared&&<section className="glass-card"><h2>{text("Điều khoản đã được ghim","Pinned terms")}</h2><p>{prepared.campaign.title}</p>{walletMode==="CIRCLE_EMBEDDED"&&!circleCredentials&&prepared.operation.phase==="PREPARED"&&!prepared.operation.txHash&&<WalletCircleAuth en={language==="en"} onBusy={setCircleAuthBusy} onReady={()=>{setError(null);}}/>}<dl className="detail-list"><dt>{text("Giá đầu","Initial price")}</dt><dd>{ethers.formatUnits(prepared.campaign.tiers[0].price,6)} {text(" USDC/đơn vị"," USDC/unit")}</dd><dt>{text("Thời gian","Duration")}</dt><dd>{prepared.campaign.durationSeconds/86400} {text(" ngày kể từ receipt tạo campaign"," days from the campaign creation receipt")}</dd><dt>{text("Rebate thêm","Early rebate")}</dt><dd>{earlyRebateDescription(prepared.campaign,language,protocolVersion)}{prepared.campaign.earlyRebateEnabled&&<> · {prepared.campaign.earlySlotsCount} {text("suất","slots")}</>}</dd><dt>{text("Fee nền tảng","Platform fee")}</dt><dd>0 USDC</dd></dl><details style={{marginBlock:"0.75rem"}}><summary>{text("Chi tiết kỹ thuật (hash điều khoản & ví nhận tiền)","Technical details (terms hash & payout wallet)")}</summary><dl className="summary-list"><dt>{text("Hash điều khoản","Terms hash")}</dt><dd className="address-value">{prepared.campaign.termsHash}</dd><dt>{text("Ví nhận tiền","Payout wallet")}</dt><dd className="address-value">{prepared.operation.principal}</dd></dl></details><p>{text("Ví seller trả gas bằng USDC. Sau khi ký, kiểm tra receipt và trạng thái giao dịch trước khi thử lại.","The seller wallet pays gas in USDC. After signing, check the receipt and transaction status before retrying.")}</p><button className="btn btn-primary" disabled={busy||circleAuthBusy||!!probePending||(walletMode==="CIRCLE_EMBEDDED"&&!circleCredentials&&prepared.operation.phase==="PREPARED"&&!prepared.operation.txHash)} onClick={()=>void publish()}>{busy?text("Đang xử lý…","Processing…"):prepared.operation.txHash?text("Kiểm tra receipt đã gửi","Check submitted receipt"):prepared.operation.phase!=="PREPARED"?text("Kiểm tra intent chưa có hash","Check intent without a hash"):text("Ký và xuất bản trên Arc Testnet","Sign and publish on Arc Testnet")}</button></section>}
      {step>0&&step<4&&<div className="action-row"><button className="btn btn-secondary" disabled={busy} onClick={()=>setStep(step-1)}>{text("Quay lại","Back")}</button>{step===1&&<button className="btn btn-primary" disabled={!approved} onClick={()=>setStep(2)}>{text("Tiếp tục: cấu hình giá","Continue: pricing")}</button>}</div>}
    </section>
    {previewOpen&&product&&<DialogSurface id="draft-preview-dialog" className="draft-preview-dialog" label={text("Xem trước bản nháp","Draft preview")} onClose={()=>setPreviewOpen(false)}><section className="deal-preview"><h2>{text("Xem trước deal","Deal preview")}</h2><p className="eyebrow">{text("Bản nháp · chưa xuất bản","Draft · unpublished")}</p><div className="preview-mode" role="group" aria-label={text("Kích thước xem trước","Preview size")}>{(["desktop","mobile"] as const).map(mode=><button type="button" key={mode} aria-pressed={previewMode===mode} onClick={()=>setPreviewMode(mode)}>{mode==="desktop"?text("Desktop","Desktop"):text("Điện thoại","Mobile")}</button>)}</div><div className={`preview-content preview-${previewMode}`}>{product&&<ProductGallery title={product.version.title} thumbnailUrl={product.version.thumbnailUrl} media={product.version.media}/>}<h3>{title||product?.version.title}</h3><DealKeyFacts product={product?{...product.version,license:product.license}:null} slaSeconds={Number(sla)*3600}/><p className="preview-price">{previewTiers?<PriceDisplay amount={previewTiers[0].price} large/>:"—"}</p><p>{text("Giá bậc cuối ","Final tier price ")}{previewTiers?<PriceDisplay amount={previewTiers[previewTiers.length-1].price}/>:"—"} · {text("giảm theo tier ","tier discount ")}{maximumSaving||"—"}</p><p data-early-rebate-preview>{text("Rebate thêm: ","Early rebate: ")}{Object.keys(pricingErrors).some(key=>key.startsWith("deal-early-"))?text("Kiểm tra lại thông số rebate.","Review the rebate settings."):earlyRebateDescription(draftInput(),language,protocolVersion)}{early&&<> · {earlySlots} {text("suất","slots")}</>}</p><p>{text("Đây là preview draft; chưa có buyer cam kết.","This is a draft preview with no buyer commitments.")}</p>{previewTiers ? <PriceTierRail tiers={previewTiers} metric={metric} preview/> : <p className="notice notice-warning">{text("Nhập giá USDC hợp lệ, tối đa 6 chữ số thập phân, để xem bậc giá.","Enter valid USDC prices with up to 6 decimal places to preview the tiers.")}</p>}<p className="muted">{text("Buyer cam kết đủ giá khóa vào escrow. Rebate được phân bổ khi finalize và buyer chủ động claim.","Buyers commit the full locked price to escrow. Rebates are allocated at finalization and buyers claim them to their wallets.")}</p></div></section></DialogSurface>}
  </div>;
}

function SellerProductPicker({disabled,onSelect}:{disabled:boolean;onSelect:(product:ProductItem)=>void}){
  const {text}=useDealLanguage(),{token,user}=useAuth();
  const [items,setItems]=useState<ProductItem[]>([]),[loading,setLoading]=useState(true),[failed,setFailed]=useState(false);
  useEffect(()=>{
    if(!token||!user?.id){setItems([]);setLoading(false);return;}
    let active=true;setLoading(true);setFailed(false);
    void productRequest(token,'/api/products/mine?limit=20').then(data=>{
      if(!active)return;
      setItems(readOwnedProducts(data,user.id).filter(p=>p.status!=='ARCHIVED'));
      setLoading(false);
    }).catch(()=>{if(active){setFailed(true);setLoading(false);}});
    return()=>{active=false;};
  },[token,user?.id]);
  const hasApprovedProduct=items.some(p=>p.rights.some(r=>r.status==='APPROVED'&&(r.validUntil||0)>Date.now()/1000+86400));
  return <div className="ui-stack">
    <section className="glass-card" aria-label={text("Danh sách chuẩn bị trước khi mở deal","Seller readiness checklist")}>
      <h3>{text("Checklist chuẩn bị mở deal (3 bước)","Deal launch readiness checklist (3 steps)")}</h3>
      <ol style={{display:"grid",gap:"0.5rem",paddingLeft:"1.25rem",margin:"0.75rem 0"}}>
        <li><strong>{text("Hồ sơ & username người bán","Seller profile & username")}:</strong> {text("Cập nhật tên hiển thị và username công khai tại ","Set your public display name and username in ")}<a href="/seller/profile">{text("Hồ sơ người bán","Seller profile")}</a>.</li>
        <li><strong>{text("Sản phẩm & quyền phân phối đã duyệt","Product & approved distribution rights")}:</strong> {hasApprovedProduct?text("Đã có ít nhất 1 sản phẩm đủ quyền phân phối.","At least one product has approved distribution rights."):text("Tạo sản phẩm và nộp hồ sơ quyền phân phối tại ","Create a product and submit distribution rights in ")}<a href="/seller/products">{text("Quản lý sản phẩm","Products")}</a>.</li>
        <li><strong>{text("Tài nguyên giao hàng","Delivery resource")}:</strong> {text("Tải sẵn tệp/mã truy cập cho phiên bản sản phẩm trong mục Sản phẩm trước khi xuất bản.","Upload a delivery file or license keys for the product version in Products before publishing.")}</li>
      </ol>
    </section>
    <section className="glass-card" aria-label={text("Chọn sản phẩm để tạo deal","Select a product for this deal")}>
      <div className="ui-row" style={{justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:"0.75rem"}}>
        <div><h3>{text("Sản phẩm, license và quyền phân phối","Products, licenses and distribution rights")}</h3><p className="muted">{text("Tạo mới, chỉnh sửa phiên bản hoặc tải tệp giao hàng tại tab Sản phẩm.","Create, version, or upload delivery files in the Products tab.")}</p></div>
        <a className="btn btn-secondary" href="/seller/products">{text("Mở mục Sản phẩm","Open Products")}</a>
      </div>
      {loading&&<p role="status" className="muted">{text("Đang tải danh sách sản phẩm…","Loading your products…")}</p>}
      {failed&&<p role="alert" className="notice notice-error">{text("Chưa tải được danh sách sản phẩm. Thử tải lại trang.","Could not load your products. Please reload the page.")}</p>}
      {!loading&&!failed&&items.length===0&&<div className="notice"><p>{text("Bạn chưa có sản phẩm nào. Tạo sản phẩm đầu tiên trước khi tạo deal.","You do not have any products yet. Create your first product before launching a deal.")}</p><a className="btn btn-primary" href="/seller/products">{text("Tạo sản phẩm mới","Create a product")}</a></div>}
      {!loading&&items.length>0&&<ul style={{listStyle:"none",padding:0,margin:"1rem 0 0",display:"grid",gap:"0.75rem"}}>{items.map(item=>{
        const rightsOk=item.rights.some(r=>r.status==='APPROVED'&&(r.validUntil||0)>Date.now()/1000+86400);
        return <li key={item.id} className="glass-card" style={{padding:"1rem",display:"flex",justifyContent:"space-between",alignItems:"center",gap:"1rem",flexWrap:"wrap"}}>
          <div style={{minWidth:0,flex:"1 1 240px"}}>
            <strong>{item.version.title}</strong>
            <p className="muted" style={{margin:"0.25rem 0 0",fontSize:"0.88rem"}}>{item.license.edition} · {item.license.seatsPerUnit} {text("seat/đơn vị","seats/unit")} · {rightsOk?text("Quyền phân phối đã duyệt","Rights approved"):text("Chưa duyệt quyền phân phối","Rights pending approval")}</p>
          </div>
          <button type="button" className="btn btn-primary" disabled={disabled} onClick={()=>onSelect(item)}>{text("Dùng phiên bản này","Use this version")}</button>
        </li>;
      })}</ul>}
    </section>
  </div>;
}
