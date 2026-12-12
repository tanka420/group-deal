import {SignedOutPage} from '../components/SignedOutPage';
import {DemoOperationsPanel} from '../components/DemoOperationsPanel';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { NotificationPreferences } from '../components/NotificationPreferences';
import { SellerIdentityPanel } from '../components/SellerIdentityPanel';
import { SessionManager } from '../components/SessionManager';
import { SellerFollowsPanel } from '../components/SellerFollowsPanel';

export function AccountPage({onOpenAuth}:{onOpenAuth:()=>void}) {
  const {user,token,demoOperationsReviewer}=useAuth(),{language}=useLanguage(),en=language==='en';
  if(!user||!token)return <SignedOutPage title={en?'Account':'Tài khoản'} description={en?'Sign in to manage your account and settings.':'Đăng nhập để quản lý thông tin và cài đặt.'} onOpenAuth={onOpenAuth}/>;
  return <section className="account-page"><header className="catalog-heading buyer-page-heading"><div><h1>{en?'Account':'Tài khoản'}</h1><p className="muted">{en?'Manage your profile, notifications and sign-in sessions.':'Quản lý hồ sơ, thông báo và các phiên đăng nhập.'}</p></div></header>
    <button className="btn btn-secondary" onClick={onOpenAuth}>{en?'Sign-in and account details':'Đăng nhập và thông tin tài khoản'}</button>
    {user&&token?<div className="account-sections" key={user.id}>
      {demoOperationsReviewer!==false&&<DemoOperationsPanel key={user.id+':operations:'+token}/>}<SellerIdentityPanel key={user.id+':'+token}/><NotificationPreferences token={token} userId={user.id}/>
      <SellerFollowsPanel token={token} userId={user.id}/>
      <SessionManager token={token} userId={user.id}/>
    </div>:<p>{en?'Sign in to manage notifications, followed sellers and sessions.':'Đăng nhập để quản lý thông báo, người bán đang theo dõi và các phiên đăng nhập.'}</p>}
  </section>;
}
