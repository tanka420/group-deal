import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {providerWindowOpen} from './TxTrackerModal';
import {X} from 'lucide-react';
import {useLanguage} from '../context/LanguageContext';
import {focusPageElement} from '../utils/focus';
import {acquireModalLock,isDialogBackdropClick,trapDialogTab} from '../utils/modalLock';

/** Shared presentation for existing review forms; callers retain their actions. */
export function DialogSurface({label,onClose,children,transaction=false,busy=false,returnFocus,className='',id,initialFocus='heading'}:{initialFocus?:'heading'|'close';label:string;onClose:()=>void;children:ReactNode;transaction?:boolean;busy?:boolean;returnFocus?:()=>HTMLElement|null;className?:string;id?:string}){
 const closeButton=useRef<HTMLButtonElement>(null);
 const ref=useRef<HTMLDialogElement>(null),{language}=useLanguage(),[handoff,setHandoff]=useState(false),closeState=useRef({busy,onClose,returnFocus});closeState.current={busy,onClose,returnFocus};
 useLayoutEffect(()=>{
  if(!transaction)return;const node=ref.current;if(!node)return;
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null,releaseLock=acquireModalLock({inertApp:true});
  let provider=false;
  const focusHeading=()=>{const heading=node.querySelector<HTMLElement>('h2');if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}};
  const sync=()=>{const next=providerWindowOpen();setHandoff(next);if(provider&&!next)focusHeading();provider=next;};
  const observer=new MutationObserver(sync);observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','open','hidden']});sync();if(!provider)focusHeading();
  const keydown=(event:KeyboardEvent)=>{
   if(providerWindowOpen()||!node.contains(event.target as Node))return;
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!closeState.current.busy)closeState.current.onClose();return;}
   trapDialogTab(event,node,node.querySelector<HTMLElement>('h2'));
  };
  document.addEventListener('keydown',keydown,true);return()=>{observer.disconnect();document.removeEventListener('keydown',keydown,true);releaseLock();const target=closeState.current.returnFocus?.()??previous;if(target?.isConnected)focusPageElement(target);};
 },[transaction]);
 useLayoutEffect(()=>{if(transaction)return;const node=ref.current;if(!node)return;const previous=document.activeElement instanceof HTMLElement?document.activeElement:null,pageHref=window.location.href,pageX=window.scrollX,pageY=window.scrollY,releaseLock=acquireModalLock();if(!node.open)node.showModal();node.scrollTop=0;
  const heading=node.querySelector<HTMLElement>('h2');
  if(heading)heading.tabIndex=-1;
  const target=initialFocus==='close'?closeButton.current:heading;
  target?.focus({preventScroll:true});
  const keydown=(event:KeyboardEvent)=>trapDialogTab(event,node,heading);
  node.addEventListener('keydown',keydown);return()=>{node.removeEventListener('keydown',keydown);if(node.open)node.close();releaseLock();const target=closeState.current.returnFocus?.()??previous;if(target?.isConnected)target.focus({preventScroll:true});if(window.location.href===pageHref&&(window.scrollX!==pageX||window.scrollY!==pageY))window.scrollTo({left:pageX,top:pageY,behavior:'instant'});};},[transaction,initialFocus]);
 if(transaction)return createPortal(<div className="modal-overlay transaction-overlay" hidden={handoff}><dialog open ref={ref} className={'resource-dialog managed-operation-dialog '+className} aria-label={label} aria-modal={!handoff} aria-busy={busy}>{children}</dialog></div>,document.body);
 return <dialog ref={ref} className={'modal-content ui-dialog '+className} id={id} aria-label={label} onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(isDialogBackdropClick(event))onClose();}}>
  <button ref={closeButton} className="modal-close ui-dialog-close" type="button" aria-label={language==='en'?'Close dialog':'Đóng hộp thoại'} onClick={onClose}><X size={20} aria-hidden="true"/></button>{children}
 </dialog>;
}
