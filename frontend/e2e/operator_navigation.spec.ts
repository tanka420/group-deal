import {operatorFixtureWallet,operatorFixtureStatus} from './fixtures/operator-enrollment';
import {test,expect,type Page} from '@playwright/test';
import {masterFixture} from './fixtures/master-deal.mjs';
import {selectOperatorSection} from './fixtures/operator-navigation';
async function fixture(page:Page,language='en'){
 const data=masterFixture(),errors:string[]=[],writes:string[]=[],reads:string[]=[];
 await page.addInitScript(lang=>{localStorage.setItem('groupdeal_admin_token','local-ui-admin-fixture-session');localStorage.setItem('groupdeal_lang',lang);},language);
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/')){if(r.method()==='GET')reads.push(new URL(r.url()).pathname);else writes.push(new URL(r.url()).pathname);}});
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.routeWebSocket('**/*',ws=>new URL(ws.url()).hostname==='127.0.0.1'?ws.connectToServer():ws.close());
 await page.route('**/src/context/Web3Context.tsx*',r=>r.fulfill({contentType:'application/javascript',body:'export const Web3Provider=({children})=>children;export const useWeb3=()=>({account:null,usdcBalance:null,walletMode:"NONE"});'}));
 await page.route('**/api/**',route=>{const p=new URL(route.request().url()).pathname;if(route.request().method()!=='GET')return route.fulfill({status:405,json:{error:'LOCAL_NAVIGATION_READ_ONLY'}});let value:unknown;
  if(p==='/api/admin-auth/me')value={user:{id:'fixture',email:null,roles:['buyer','seller','operator'],loginMethod:'EVM_WALLET',activeWallet:operatorFixtureWallet,sellerProfile:data.seller}};
  else if(p==='/api/notifications')value={notifications:[],unread:0};
  else if(p==='/api/transactions')value={operations:[],pagination:{nextCursor:null}};
  else if(p==='/api/notifications/preferences')value={userId:'fixture',preferences:{inApp:true,email:false},contactStatus:'MISSING'};
  else if(p==='/api/operator/disputes')value={disputes:[]};
  else if(p==='/api/operator/reconciliation')value={report:{status:'UNVERIFIED',discrepancies:['LOCAL UI FIXTURE: navigation only']}};
  else if(p==='/api/operator/deals')value={campaigns:[data.detail.campaign],pagination:{nextCursor:null}};
  else if(p==='/api/operator/deals/master')value=data.detail;
  else if(p==='/api/operator/sellers')value={sellers:[]};
  else if(p==='/api/products/rights/review')value={rights:[]};
  else if(p==='/api/operator/email-outbox')value={jobs:[],providerConfigured:false,pagination:{nextCursor:null}};
  else if(p==='/api/v1/catalog')value={version:'1.0',chainId:5042002,campaigns:[],categories:[],pagination:{limit:12,sort:'newest',hasMore:false,nextCursor:null},summary:{campaignCount:0,openCampaignCount:0,totalGrossCommitted:'0',projection:{source:'INDEXER',financialStateChainVerified:false,fetchedAt:Date.now()}}};
  else return route.fulfill({status:503,json:{error:'LOCAL_NAVIGATION_PANEL_UNAVAILABLE'}});
  return route.fulfill({json:value});});
 await page.route('**/api/admin-auth/operator/enrollment',async r=>{const now=await page.evaluate(()=>Date.now());return r.fulfill({json:operatorFixtureStatus('fixture',operatorFixtureWallet,true,true,now)});});
return{errors,writes,reads};
}
const labels=(language:string)=>language==='en'?['Inspect deals','Email outbox','Operations','Recovery data','Users','Permissions','Support tickets','Settings','Dispute arbitration (0)','Seller and distribution rights','Chain reconciliation','Audit logs']:['Kiểm tra deal','Hàng đợi email','Vận hành','Dữ liệu phục hồi','Người dùng','Phân quyền','Ticket hỗ trợ','Cài đặt','Trọng tài tranh chấp (0)','Xác minh người bán & Bản quyền','Đối soát CSDL & Smart Contract','Nhật ký Kiểm toán'];
const sectionIds=['DEALS','OUTBOX','OPERATIONS','LEGACY','USERS','PERMISSIONS','SUPPORT','SETTINGS','DISPUTES','VERIFICATIONS','RECONCILIATION','LOGS'];
const menu=(page:Page)=>page.locator('.operator-workspace-nav').getByRole('button',{name:/^(Open workspace menu|Mở menu workspace)$/});
async function snapshot(page:Page,info:any,name:string,width:number,language:string){expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath(`${name}-${language}-${width}.png`),fullPage:!name.includes('drawer'),animations:'disabled'});}
for(const language of ['vi','en'])test('operator navigation: responsive sidebar and drawer in '+language,async({page},info)=>{
 // Seven full route loads and screenshot checks share this case.
 test.setTimeout(60000);
 const f=await fixture(page,language);for(const width of [320,375,430,768,1024,1280,1440]){
  await page.setViewportSize({width,height:1000});await page.goto('/#operator');await expect(page.locator('.operator-workspace-content')).toBeVisible();const root=page.locator('.operator-workspace-nav');
  if(width<1024){await expect(menu(page)).toBeVisible();const before=f.reads.length;await menu(page).click();await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('dialog').getByRole('button')).toHaveCount(14);const close=page.getByRole('dialog').getByRole('button',{name:language==='en'?'Close dialog':'Đóng hộp thoại',exact:true}),bounds=await close.boundingBox();expect(bounds!.y).toBeGreaterThanOrEqual(0);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(1000);const triggerBounds=await menu(page).boundingBox();expect(triggerBounds!.width).toBeGreaterThan(width-80);expect(f.reads.length).toBe(before);await snapshot(page,info,'operator-navigation-drawer',width,language);await page.keyboard.press('Escape');await expect(menu(page)).toBeFocused();}
  else {await expect(menu(page)).toBeHidden();await expect(root.locator('.operator-navigation-list button')).toHaveCount(13);const bounds=await root.boundingBox();expect(bounds!.width).toBe(256);await expect(root).toHaveCSS('position','fixed');await expect(root.getByRole('button',{name:labels(language)[0],exact:true})).toBeVisible();}
  await selectOperatorSection(page,{name:labels(language)[0],exact:true});await page.locator('.operator-deal .operator-order-list').getByRole('button',{name:language==='en'?'Inspect deal':'Kiểm tra deal',exact:true}).click();await expect(page.locator('.operator-deal-card h2')).toBeVisible();await expect(page.locator('.operator-workspace-content')).toHaveAttribute('data-section','DEALS');await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur();window.scrollTo(0,0);});await snapshot(page,info,'operator-navigation-detail',width,language);
 }expect(f.errors).toEqual([]);expect(f.writes).toEqual([]);
});
for(const language of ['vi','en'])test('operator navigation: keyboard, close and all sections in '+language,async({page},info)=>{
 const f=await fixture(page,language);await page.setViewportSize({width:375,height:1000});await page.goto('/#operator');await expect(menu(page)).toBeVisible();const overflow=await page.evaluate(()=>document.body.style.overflow),trigger=menu(page);await trigger.focus();await page.keyboard.press('Enter');const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();const close=dialog.getByRole('button',{name:language==='en'?'Close dialog':'Đóng hộp thoại',exact:true});await expect(close).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(dialog.getByRole('button',{name:labels(language)[labels(language).length-1],exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(close).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:labels(language)[0],exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);await expect(page.locator('.operator-workspace-content')).toBeFocused();await expect.poll(()=>page.evaluate(()=>document.body.style.overflow)).toBe(overflow);
 for(let index=0;index<labels(language).length;index++){await selectOperatorSection(page,{name:labels(language)[index],exact:true});await expect(page.locator('.operator-workspace-content')).toHaveAttribute('data-section',sectionIds[index]);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.operator-workspace-content')).toBeVisible();await trigger.click();await expect(dialog.getByRole('button',{name:labels(language)[index],exact:true})).toHaveAttribute('aria-current','page');await close.click();await expect(trigger).toBeFocused();}
 await trigger.click();await page.mouse.click(374,100);await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();await trigger.click();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await snapshot(page,info,'operator-navigation-keyboard',375,language);expect(f.errors).toEqual([]);expect(f.writes).toEqual([]);
});
test('operator navigation: resize preserves detail, locale and releases the drawer on route leave',async({page},info)=>{
 const f=await fixture(page);await page.setViewportSize({width:375,height:1000});await page.goto('/#operator');await selectOperatorSection(page,{name:'Inspect deals',exact:true});await page.locator('.operator-deal .operator-order-list').getByRole('button',{name:'Inspect deal',exact:true}).click();await page.getByRole('button',{name:'Transactions',exact:true}).click();const count=f.reads.length;await menu(page).click();await page.setViewportSize({width:1280,height:1000});await expect(page.getByRole('dialog')).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>document.body.style.overflow)).toBe('');await expect(page.locator('.operator-navigation-list button[aria-current=page]')).toHaveText('Inspect deals');await expect(page.getByRole('button',{name:'Transactions',exact:true})).toHaveAttribute('aria-current','page');await expect(page.locator('.operator-workspace-content')).toHaveAttribute('data-section','DEALS');expect(f.reads.length).toBe(count);
 await page.getByRole('button',{name:'Language: EN',exact:true}).click();await expect(page.getByRole('button',{name:'Giao dịch',exact:true})).toHaveAttribute('aria-current','page');await expect(page.locator('.operator-navigation-list button[aria-current=page]')).toHaveText('Kiểm tra deal');expect(f.reads.length).toBeGreaterThanOrEqual(count);
 await page.setViewportSize({width:320,height:225});
 await expect.poll(()=>page.locator('.deal-sections [aria-current=page]').evaluate(el=>{
  const tab=el.getBoundingClientRect(),rail=el.parentElement!.getBoundingClientRect();
  return tab.left>=rail.left-1&&tab.right<=rail.right+1;
 })).toBe(true);
 await menu(page).click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Nhật ký Kiểm toán',exact:true}).focus();await expect(dialog.getByRole('button',{name:'Nhật ký Kiểm toán',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Đóng hộp thoại',exact:true})).toBeFocused();const closeBounds=await dialog.getByRole('button',{name:'Đóng hộp thoại',exact:true}).boundingBox();expect(closeBounds!.y).toBeGreaterThanOrEqual(0);expect(closeBounds!.y+closeBounds!.height).toBeLessThanOrEqual(225);await page.screenshot({path:info.outputPath('operator-navigation-short-vi-320.png'),animations:'disabled'});
 await page.evaluate(()=>{history.pushState(null,'','/docs');dispatchEvent(new PopStateEvent('popstate'));});await expect(page.locator('.developer-docs')).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>document.body.style.overflow)).toBe('');expect(f.errors).toEqual([]);expect(f.writes).toEqual([]);
});
 test('verified operator account and access are shown only in their own section',async({page},info)=>{
  await fixture(page,'en');await page.goto('/admin');await expect(page.locator('.operator-portal')).toBeVisible();await expect(page.locator('.admin-identity')).toHaveCount(0);await expect(page.locator('.operator-access')).toHaveCount(0);
  await selectOperatorSection(page,{name:'Admin account & access',exact:true});await expect(page.locator('.admin-identity')).toBeVisible();await expect(page.locator('.operator-access')).toContainText('The server verified');
  for(const width of [375,1440]){await page.setViewportSize({width,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath('admin-access-'+width+'.png'),fullPage:true});}
 });


test('operator navigation waits for the deal list before opening its detail',async({page})=>{
 const f=await fixture(page,'en');let release!:()=>void,requested=false;
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(/\/api\/operator\/deals(?:\?.*)?$/,async route=>{requested=true;await held;await route.fulfill({json:{campaigns:[masterFixture().detail.campaign],pagination:{nextCursor:null}}});});
 try{
  await page.setViewportSize({width:1280,height:1000});await page.goto('/admin');await selectOperatorSection(page,{name:'Inspect deals',exact:true});
  await expect.poll(()=>requested).toBe(true);const inspect=page.locator('.operator-deal .operator-order-list').getByRole('button',{name:'Inspect deal',exact:true});await expect(inspect).toHaveCount(0);
  release();await inspect.click();await expect(page.locator('.operator-deal-card h2')).toBeVisible();
  await expect(page.locator('.operator-workspace-content')).toHaveAttribute('data-section','DEALS');expect(f.errors).toEqual([]);expect(f.writes).toEqual([]);
 }finally{release();}
});
