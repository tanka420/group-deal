import {createContext,useContext,useLayoutEffect,useRef,useState,type ComponentProps,type ReactNode} from 'react';
import type {FundingModal} from '../components/FundingModal';
import {useAuth} from './AuthContext';
import {useWeb3} from './Web3Context';
import {useLanguage} from './LanguageContext';

type Props=ComponentProps<typeof FundingModal>;
type WalletActions={refresh:()=>Promise<void>;swap:NonNullable<Props['onSwap']>};
type Session={owner:string;Dialog:typeof FundingModal;route:Props['startRoute']};
type Status={title:string;state:'waiting'|'action'|'attention'|'complete'};
type Controller={
 active:boolean;minimized:boolean;status?:Status;
 open:(dialog:typeof FundingModal,route?:Props['startRoute'])=>void;
 bind:(actions:WalletActions)=>()=>void;
};
const Context=createContext<Controller|null>(null);
export const ProgressContext=createContext<{report:(status?:Status)=>void;close:()=>void;hidden:boolean}|null>(null);
export function useWalletBridge(){
 const value=useContext(Context);
 if(!value)throw Error('Missing bridge host');
 return value;
}

// Only the bridge survives client-side navigation. Wallet forms and signing actions stay page-scoped.
export function BridgeHost({children,inWallet,goWallet}:{children:ReactNode;inWallet:boolean;goWallet:()=>void}){
 const {user,token,getSessionEpoch}=useAuth(),{account}=useWeb3(),{language}=useLanguage();
 const owner=JSON.stringify([user?.id,account,token,getSessionEpoch()]);
 const [session,setSession]=useState<Session>(),[collapsed,collapse]=useState(false),[status,report]=useState<Status>();
 const wallet=useRef<WalletActions>();
 const live=session?.owner===owner?session:undefined,Dialog=live?.Dialog;
 const hidden=collapsed||!inWallet;
 const finish=()=>{setSession(undefined);report(undefined);collapse(false)};
 const close=()=>{
  if(status&&status.state!=='complete')collapse(true);else finish();
  void wallet.current?.refresh();
 };
 useLayoutEffect(()=>{
  if(session&&!live)finish();
  else if(live&&!inWallet){if(status||collapsed)collapse(true);else finish()}
 },[owner,inWallet,session,status,collapsed]);
 const open:Controller['open']=(Dialog,route)=>{
  if(!live)setSession({owner,Dialog,route});
  collapse(false);
 };
 const bind:Controller['bind']=actions=>{wallet.current=actions;return()=>{if(wallet.current===actions)wallet.current=undefined}};
 return <Context.Provider value={{active:!!live,minimized:!!live&&hidden,status,open,bind}}>
  {children}
  {live&&Dialog&&<ProgressContext.Provider value={{hidden,report,close}}>
   <Dialog isOpen standalone initialTab="BRIDGE" startRoute={live.route} onClose={close}
    onBridgeRefresh={async()=>{await wallet.current?.refresh()}}
    onSwap={(...args)=>{if(wallet.current){finish();wallet.current.swap(...args)}}}/>
   {hidden&&<button className="bridge-dock" type="button" data-state={status?.state??'action'}
    onClick={()=>{if(!inWallet)goWallet();collapse(false)}}>
    <span role="status">Bridge · {status?.title??(language==='en'?'Review next step':'Kiểm tra bước tiếp theo')}</span><strong>{language==='en'?'View progress':'Xem tiến trình'}</strong>
   </button>}
  </ProgressContext.Provider>}
 </Context.Provider>;
}
