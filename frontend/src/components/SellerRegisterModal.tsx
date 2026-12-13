import React,{useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {useLanguage} from '../context/LanguageContext';
import {SellerProfileEditor} from './SellerProfileEditor';
import {focusPageElement} from '../utils/focus';
import {acquireModalLock,trapDialogTab} from '../utils/modalLock';
interface SellerRegisterModalProps{isOpen:boolean;onClose:()=>void;onSuccess:()=>void;}
export const SellerRegisterModal:React.FC<SellerRegisterModalProps>=({isOpen,onClose,onSuccess})=>{
 const {language}=useLanguage(),en=language==='en',panel=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null),close=useRef(onClose),signing=useRef(false),[handoff,setHandoff]=useState(false);close.current=onClose;
 useLayoutEffect(()=>{if(!isOpen)return;signing.current=false;setHandoff(false);const previous=document.activeElement instanceof HTMLElement?document.activeElement:null,releaseLock=acquireModalLock({inertApp:true});heading.current?.focus({preventScroll:true});const keydown=(event:KeyboardEvent)=>{const sdk=document.getElementById('sdkIframe'),reown=document.querySelector('w3m-modal') as(HTMLElement&{open?:boolean})|null;if(signing.current||sdk&&sdk.getBoundingClientRect().width>0&&sdk.getBoundingClientRect().height>0||reown?.open||reown?.hasAttribute('open')||!panel.current?.contains(event.target as Node))return;if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close.current();return;}trapDialogTab(event,panel.current,heading.current);};document.addEventListener('keydown',keydown,true);return()=>{document.removeEventListener('keydown',keydown,true);releaseLock();if(previous?.isConnected)focusPageElement(previous);};},[isOpen]);
 if(!isOpen)return null;
 return createPortal(<div className="modal-overlay auth-overlay" onClick={e=>{if(e.target===e.currentTarget&&!signing.current)onClose();}}><div className="modal-content auth-dialog seller-profile-dialog" ref={panel} role="dialog" aria-modal={!handoff} aria-labelledby="seller-profile-title"><div className="modal-header"><h2 id="seller-profile-title" ref={heading} tabIndex={-1}>{en?'Seller profile and payout':'Hồ sơ người bán và ví nhận tiền'}</h2><button className="modal-close" type="button" disabled={handoff} onClick={onClose} aria-label={en?'Close seller profile':'Đóng hồ sơ người bán'}><X size={18} aria-hidden="true"/></button></div><SellerProfileEditor onSuccess={onSuccess} onSigningChange={active=>{signing.current=active;setHandoff(active);}}/></div></div>,document.body);
};
