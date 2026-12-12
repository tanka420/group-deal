import {useEffect,useRef,useState} from 'react';
import {Activity,ArchiveRestore,BadgeCheck,ChevronLeft,ChevronRight,FileText,KeyRound,LayoutDashboard,LifeBuoy,Mail,Menu,Scale,Settings,ShieldCheck,Users,Wrench} from 'lucide-react';
import {useLanguage} from '../context/LanguageContext';
import {DialogSurface} from './DialogSurface';
import {focusPageElement} from '../utils/focus';
import '../styles/operator-navigation.css';
import type {OperatorSection} from '../services/operatorNavigation';
export type {OperatorSection} from '../services/operatorNavigation';
export function OperatorWorkspaceNavigation({active,disputeCount,expanded,onToggle,onChange}:{active:OperatorSection;disputeCount:number|string;expanded:boolean;onToggle:()=>void;onChange:(section:OperatorSection)=>void}){
 const {language}=useLanguage(),en=language==='en',root=useRef<HTMLDivElement>(null);
 const [mobile,setMobile]=useState(()=>window.matchMedia('(max-width:1023px)').matches),[opened,setOpened]=useState(false);
 useEffect(()=>{const query=window.matchMedia('(max-width:1023px)'),update=()=>setMobile(query.matches);query.addEventListener('change',update);update();return()=>query.removeEventListener('change',update);},[]);
 useEffect(()=>{if(mobile||!opened)return;setOpened(false);const frame=requestAnimationFrame(()=>focusPageElement(root.current?.querySelector<HTMLElement>('[aria-current="page"]')??null));return()=>cancelAnimationFrame(frame);},[mobile]);
 const groups:{heading:string;items:{id:OperatorSection;label:string;Icon:typeof Menu}[]}[]=[
  {heading:en?'Marketplace & Disputes':'Thị trường & Tranh chấp',items:[
   {id:'DEALS' as const,label:en?'Inspect deals':'Kiểm tra deal',Icon:LayoutDashboard},
   {id:'VERIFICATIONS' as const,label:en?'Seller & distribution rights':'Xác minh người bán & Bản quyền',Icon:BadgeCheck},
   {id:'DISPUTES' as const,label:(en?'Dispute arbitration':'Trọng tài tranh chấp')+' ('+disputeCount+')',Icon:Scale},
   {id:'SUPPORT' as const,label:en?'Support tickets':'Ticket hỗ trợ',Icon:LifeBuoy},
  ]},
  {heading:en?'Operations & Chain':'Vận hành & Chuỗi',items:[
   {id:'OPERATIONS' as const,label:en?'Operations health':'Giám sát vận hành',Icon:Wrench},
   {id:'RECONCILIATION' as const,label:en?'Chain reconciliation':'Đối soát CSDL & Smart Contract',Icon:Activity},
   {id:'OUTBOX' as const,label:en?'Email outbox':'Hàng đợi email',Icon:Mail},
   {id:'LEGACY' as const,label:en?'Recovery data':'Dữ liệu phục hồi',Icon:ArchiveRestore},
  ]},
  {heading:en?'Users & Access':'Người dùng & Quyền hạn',items:[
   {id:'USERS' as const,label:en?'Users':'Người dùng',Icon:Users},
   {id:'PERMISSIONS' as const,label:en?'Permissions':'Phân quyền',Icon:ShieldCheck},
   {id:'ACCESS' as const,label:en?'Admin account & access':'Tài khoản & quyền quản trị',Icon:KeyRound},
  ]},
  {heading:en?'System & Audit':'Hệ thống & Kiểm toán',items:[
   {id:'LOGS' as const,label:en?'Audit logs':'Nhật ký kiểm toán',Icon:FileText},
   {id:'SETTINGS' as const,label:en?'Settings':'Cài đặt',Icon:Settings},
  ]},
 ];
 const items=groups.flatMap(g=>g.items);
 const title=en?'Workspace sections':'Các mục workspace';
 const list=(drawer=false)=><nav className="operator-navigation-list" aria-label={title}>{groups.map(group=><div key={group.heading} className="operator-navigation-group"><p className="operator-navigation-group-label">{group.heading}</p>{group.items.map(({id,label,Icon})=><button type="button" key={id} className={'btn btn-sm '+(active===id?'btn-primary':'btn-secondary')} title={label} aria-current={active===id?'page':undefined} aria-controls="operator-workspace-content" onClick={()=>{if(drawer)setOpened(false);onChange(id);}}><Icon size={19} aria-hidden="true"/><span className="operator-navigation-label">{label}</span></button>)}</div>)}</nav>;
 return <div ref={root} className={'workspace-tabs operator-workspace-nav'+(expanded?' is-expanded':'')}>
  <button type="button" className="btn btn-secondary operator-menu-trigger" aria-label={en?'Open workspace menu':'Mở menu workspace'} aria-haspopup="dialog" aria-expanded={mobile&&opened} aria-controls="operator-workspace-drawer" onClick={()=>setOpened(true)}><Menu size={20} aria-hidden="true"/><span>{items.find(item=>item.id===active)?.label}</span></button>
  <div className="operator-navigation-desktop"><div className="operator-navigation-heading"><h2>{title}</h2><button type="button" className="btn btn-secondary operator-navigation-toggle" aria-label={expanded?(en?'Collapse navigation':'Thu gọn điều hướng'):(en?'Expand navigation':'Mở rộng điều hướng')} aria-expanded={expanded} onClick={onToggle}>{expanded?<ChevronLeft size={18} aria-hidden="true"/>:<ChevronRight size={18} aria-hidden="true"/>}</button></div>{list()}</div>
  {mobile&&opened&&<DialogSurface id="operator-workspace-drawer" className="operator-navigation-drawer" label={title} onClose={()=>setOpened(false)}><h2>{title}</h2>{list(true)}</DialogSurface>}
 </div>;
}
