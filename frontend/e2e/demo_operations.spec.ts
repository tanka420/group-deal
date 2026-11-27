import {test,expect} from '@playwright/test';

for(const language of ['vi','en'])test(`demo rights reviewer ${language} reviews evidence and saves a decision without wallet access`,async({page})=>{
 const en=language==='en';
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.addInitScript(lang=>{localStorage.setItem('groupdeal_token','fixture-reviewer-session');localStorage.setItem('groupdeal_lang',lang);},language);
 await page.route('**/api/**',route=>route.fulfill({json:{campaigns:[],notifications:[],unread:0}}));
 await page.route('**/api/auth/me',route=>route.fulfill({json:{user:{id:'reviewer',email:'reviewer@example.test',roles:['buyer'],loginMethod:'CIRCLE_EMAIL',emailVerified:true,activeWallet:null}}}));
 await page.route('**/src/context/Web3Context.tsx*',route=>route.fulfill({contentType:'application/javascript',body:'export const Web3Provider=({children})=>children;export const useWeb3=()=>({account:null,usdcBalance:null,walletMode:"NONE"});'}));
 const submission={id:'rights-fixture',status:'SUBMITTED',declaration:'AUTHORIZED_RESELLER',declarationText:'Permission for the local demo fixture',evidenceRefs:['https://example.test/evidence'],product:{title:'Demo resource',description:'A rights review fixture'}};
 const writes:unknown[]=[];
 await page.route('**/api/demo-operations/rights',route=>route.fulfill({json:{scope:'TESTNET_EMAIL_OPERATIONS',rights:[submission]}}));
 await page.route('**/api/demo-operations/rights/rights-fixture/review',async route=>{
  writes.push(route.request().postDataJSON());submission.status='APPROVED';await route.fulfill({json:{rights:submission}});
 });
 await page.setViewportSize({width:375,height:900});await page.goto('/account');
 const panel=page.locator('section').filter({has:page.getByRole('heading',{level:2,name:en?'Testnet demo operations':'Vận hành demo Testnet',exact:true})}).last();
 await expect(panel.getByRole('heading',{name:'Demo resource',exact:true})).toBeVisible();
 await expect(panel.getByRole('link',{name:en?'View evidence':'Xem bằng chứng',exact:true})).toHaveAttribute('href','https://example.test/evidence');
 expect(writes).toEqual([]);
 await panel.getByLabel(en?'Valid through':'Có hiệu lực đến',{exact:true}).fill('2027-12-31T23:59');
 await panel.getByLabel(en?'Reason':'Lý do',{exact:true}).fill('Verified the distribution evidence for this demo.');
 await panel.getByRole('button',{name:en?'Save decision':'Lưu quyết định',exact:true}).click();
 await expect(panel).toContainText('APPROVED');expect(writes).toHaveLength(1);
 expect(writes[0]).toMatchObject({decision:'APPROVED',reason:'Verified the distribution evidence for this demo.'});
 expect(Object.keys(writes[0] as object).sort()).toEqual(['decision','reason','validUntil']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
