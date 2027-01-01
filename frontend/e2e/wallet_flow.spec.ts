import {test,expect,type Page} from '@playwright/test';
import {ethers} from 'ethers';
import {serverBridgeMessage,type ServerBridgeRecord} from '../src/services/bridgeServer';
import {CCTP_TOKEN_MESSENGER} from '../src/services/bridgeRecovery';
import {bridgeSources} from '../src/services/paymentSafety';
import {nativeCall,ETH_ABI,ethSwapCall,ARC_WALLET_TOKENS,ARC_SWAP_ADAPTER,ARC_DEX_ROUTER,ARC_DEX_SWAP_ABI,arcDexMinimum} from '../../shared/arcWallet.mjs';
const principal='0x1111111111111111111111111111111111111111',recipient='0x2222222222222222222222222222222222222222',erc20=new ethers.Interface(['function transfer(address,uint256)','function approve(address,uint256)']);
for (const language of ['vi','en'] as const) test('wallet guides an empty Arc wallet to the faucet and falls back to Circle '+language, async ({page},info)=>{
 const state=await fixture(page,false,false,true,language);
 const en=language==='en';
 await page.route('**/api/wallet/flows/balances',route=>route.fulfill({json:{
  chainId:5042002,principal,blockNumber:'2',nativeGasBalance:'0',checkedAt:Date.now(),
  tokens:Object.values(ARC_WALLET_TOKENS).map(t=>({...t,balance:'0'}))
 }}));
 await page.route('**/api/bridge/current**',route=>route.fulfill({json:{record:null}}));
 await page.route('**/api/faucet/usdc',route=>{
  expect(route.request().postDataJSON()).toEqual({address:principal});
  expect(route.request().headers().authorization).toBe('Bearer wallet-ui-fixture');
  return route.fulfill({status:502,json:{code:'FAUCET_API_ACCESS_REQUIRED'}});
 });
 await page.getByRole('button',{name:en?'Refresh balances and activity':'Cập nhật số dư và hoạt động'}).click();
 await expect(page.locator('.wallet-funding')).toContainText(en?'Your wallet has no USDC':'Ví chưa có USDC');
 await page.getByRole('button',{name:'Testnet Faucet',exact:true}).click();
 const dialog=page.locator('.funding-dialog');
 await expect(dialog.locator('.funding-balance strong')).toHaveText('0 USDC');
 await expect(dialog.getByRole('button',{name:'CCTP Bridge'})).toHaveCount(0);
 await expect(dialog.locator('#funding-source')).toHaveCount(0);
 await expect(dialog).not.toContainText(/bank|ngân hàng/i);
 await dialog.getByRole('button',{name:en?'Request testnet USDC':'Nhận USDC testnet trực tiếp'}).click();
 await expect(dialog.getByRole('status')).toContainText('Circle Faucet');
 await expect(dialog.getByRole('link')).toHaveAttribute('href','https://faucet.circle.com');
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Bridge USDC',exact:true}).click();
 await expect(dialog).toHaveAccessibleName('Bridge · Testnet');
 await expect(dialog.locator('.funding-tabs,.funding-balance')).toHaveCount(0);
 await expect(dialog.locator('#funding-source option')).toHaveText(['Ethereum Sepolia','Base Sepolia','Arbitrum Sepolia']);
 await expect(dialog.locator('#funding-amount')).toBeEnabled();
 for (const width of [390,768,1440]) {
  await page.setViewportSize({width,height:900});
  expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
  await page.screenshot({path:info.outputPath('wallet-bridge-'+language+'-'+width+'.png')});
 }
 expect(state.signs).toBe(0);
 expect(state.errors).toEqual([]);
});
test('wallet Circle UI fixture signs an existing EOA challenge and verifies the saved record',async({page})=>{const s=await fixture(page,true);await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address').fill(recipient);await page.getByLabel('USDC amount',{exact:true}).fill('1');await page.getByRole('button',{name:'Review transfer',exact:true}).click();const d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d).toContainText('Transaction completion verified');expect(s.signs).toBe(1);expect(s.providerCalls).toHaveLength(0);expect(s.writes.filter(p=>p.endsWith('/circle/challenge'))).toHaveLength(1);expect(s.errors).toEqual([]);});
for(const direct of [true,false])test('native ETH bridge prefers Relay and only falls back before signing '+direct,async({page},info)=>{
 await page.setViewportSize({width:375,height:812});
 const state=await fixture(page);state.sourceChain='0x14a34';
 let changed=true,swaps=0,checks=0;
 await page.route('**/api/bridge/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,p=req.method()==='POST'?req.postDataJSON():{};
  if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1'},json:{record:null}});
  if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:'0',native:'100000000000000000'}});
  if(path.endsWith('/source-native-plan')){
   expect(p.destination).toBe('Ethereum_Sepolia');expect(p.network).toBe('Base_Sepolia');
   if(!direct)return route.fulfill({json:{available:false}});
   const terms={...p,id:crypto.randomUUID(),kind:'native',orderId:ethers.id('order'),requestId:ethers.id('request'),expires:Date.now()+60000,
    chainId:84532,expected:'700000000000000',minimum:'693000000000000'};
   const tx={...nativeCall(terms),from:principal,gas:'0x10000',gasPrice:'0x1234',chainId:'0x14a34',nonce:'0x5'};
   if(changed)tx.value='0x1';
   return route.fulfill({json:{available:true,plan:{...terms,transaction:tx}}});
  }
  if(path.endsWith('/source-native-status')){
   checks++;expect(p.requestId).toBe(ethers.id('request'));
   return route.fulfill({json:{state:'delivered',out:ethers.id('fill')}});
  }
  if(path.endsWith('/source-swap-plan')){
   swaps++;const expires=Date.now()+60000,terms={...p,id:crypto.randomUUID(),expires,chainId:84532,kind:'swap',fee:500,deadline:Math.floor(expires/1000)+180,expected:'2000000',minimum:'1980000'};
   const call=ethSwapCall(new ethers.Interface(ETH_ABI),bridgeSources.Base_Sepolia.usdc,terms);
   return route.fulfill({json:{...terms,transaction:{...call,from:principal,gas:'0x50000',gasPrice:'0x1234',chainId:'0x14a34',nonce:'0x5'}}});
  }
  if(path.endsWith('/source-swap-ready'))return route.fulfill({json:{id:p.id}});
  if(path.endsWith('/forward-fees'))return route.fulfill({json:{med:100000,high:125000}});
  if(path.endsWith('/source-swap-price'))return route.fulfill({json:{expected:'40000000000000'}});
  if(path.endsWith('/source-swap-receipt'))return route.fulfill({json:{state:'swapped',received:'2000000'}});
  throw Error('Unexpected request '+path);
 });
 await page.getByRole('button',{name:'Bridge USDC',exact:true}).click();
 const d=page.locator('dialog.funding-dialog');
 await d.getByLabel('Source token').selectOption('ETH');
 await d.locator('#bridge-destination').selectOption('Ethereum_Sepolia');
 await d.getByLabel('Destination token').selectOption('ETH');
 await expect(d.getByLabel('Source token')).toHaveValue('ETH');
 await d.getByRole('button',{name:'Find ETH route'}).click();
 if(direct){
  await expect(d.getByRole('alert')).toBeVisible();expect(state.signs).toBe(0);expect(swaps).toBe(0);
  changed=false;await d.getByRole('button',{name:'Find ETH route'}).click();
  await expect(d).toContainText('0.000693 ETH');await expect(d).toContainText('Over 10%');
  await d.getByText('Native ETH via Relay',{exact:true}).scrollIntoViewIfNeeded();
  await d.screenshot({path:info.outputPath('relay-mobile.png')});
  await expect(d.locator('.bridge-track')).toHaveCount(0);
  await d.getByRole('button',{name:'Confirm ETH via Relay'}).click();
  await expect(d.getByRole('button',{name:'Check transfer'})).toBeVisible();
  await expect(d.locator('.bridge-track li')).toHaveCount(3);
  await expect(d.locator('.bt-current')).toContainText('Base Sepolia');
  await expect(d.locator('#funding-source')).toHaveCount(0);
  await d.getByRole('button',{name:'Minimize'}).click();
  await expect(d).toBeHidden();
  await expect(page.locator('.bridge-dock')).toBeVisible();
  await page.locator('.bridge-dock').click();
  await expect(d.locator('.bridge-track')).toBeVisible();
  await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();
  await page.getByRole('button',{name:'View progress'}).click();
  await expect(d.locator('.bt-current')).toContainText('Base Sepolia');
  await d.getByRole('button',{name:'Check transfer'}).click();
  await expect(d.locator('.bridge-track[data-state=complete]')).toBeVisible();
  await expect(d.locator('.bt-done')).toHaveCount(3);
  await d.screenshot({path:info.outputPath('bridge-received.png')});
  await expect(page.getByText('Relay reports delivery')).toBeVisible();
  expect(checks).toBe(1);expect(swaps).toBe(0);
 }else{
  await expect(d).toContainText('Estimated final amount · 0.00004 ETH');
  expect(state.signs).toBe(0);await d.getByRole('button',{name:'Confirm swap to USDC'}).click();
  await d.getByRole('button',{name:'Check swap'}).click();
  await expect(d.getByLabel('Source token')).toHaveValue('USDC');
  await expect(d.getByLabel('Destination token')).toHaveValue('ETH');
  await expect(d.locator('#funding-amount')).toHaveValue('2.0');expect(swaps).toBe(1);
 }
 expect(state.signs).toBe(1);expect(state.errors).toEqual([]);
});

test('bridge ETH quotes, validates the router, waits for the swap and quotes Fast USDC once',async({page},info)=>{
 await page.setViewportSize({width:375,height:812});
 const state=await fixture(page);state.sourceChain='0x14a34';
 let tamper=true,confirmed=false,price=0,fast=0,ready=0;
 await page.route('**/api/bridge/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,body=req.method()==='POST'?req.postDataJSON():{};
  if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1'},json:{record:null}});
  if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:'20000000',native:'100000000000000000'}});
  if(path.endsWith('/forward-fees')){if(body.fastAmount)fast++;return route.fulfill({json:{med:100000,high:125000}})}
  if(path.endsWith('/source-swap-price')){price++;return route.fulfill({json:{expected:'25000000000000'}})}
  if(path.endsWith('/source-swap-plan')){
   const expires=Date.now()+60000,terms={...body,id:crypto.randomUUID(),expires,chainId:84532,kind:'swap',fee:500,deadline:Math.floor(expires/1000)+180,expected:'2000000',minimum:'1980000'};
   const call=ethSwapCall(new ethers.Interface(ETH_ABI),bridgeSources.Base_Sepolia.usdc,terms);
   return route.fulfill({json:{...terms,transaction:{...call,to:tamper?recipient:call.to,from:principal,gas:'0x50000',gasPrice:'0x1234',chainId:'0x14a34',nonce:'0x5'}}});
  }
  if(path.endsWith('/source-swap-ready')){ready++;return route.fulfill({json:{id:body.id}})}
  if(path.endsWith('/source-swap-receipt'))return route.fulfill({json:confirmed?{state:'swapped',received:'2000000'}:{state:'pending'}});
  return route.fulfill({status:400,json:{code:'UNEXPECTED_WRITE'}});
 });
 await page.getByRole('button',{name:'Bridge USDC',exact:true}).click();
 const d=page.locator('dialog.funding-dialog');
 await d.getByLabel('Source token').selectOption('ETH');
 await d.getByLabel(/CCTP Fast/).check();
 await d.getByRole('button',{name:'Review swap rate'}).click();
 await expect(d.getByRole('alert')).toBeVisible();expect(state.signs).toBe(0);tamper=false;
 await d.getByRole('button',{name:'Review swap rate'}).click();
 await expect(d).toContainText('1.875 USDC');
 expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await d.screenshot({path:info.outputPath('eth-review.png')});
 await d.getByRole('button',{name:'Confirm swap to USDC'}).click();
 await d.getByRole('button',{name:'Check swap'}).click();
 await expect(d).toContainText('Awaiting confirmations');
 confirmed=true;await d.getByRole('button',{name:'Check swap'}).click();
 await expect(d.locator('#funding-amount')).toHaveValue('2.0');
 await d.getByRole('button',{name:'Review bridge fees'}).click();
 await expect(d).toContainText('1.875 USDC');expect(fast).toBe(2);
 await d.locator('#bridge-destination').selectOption('Ethereum_Sepolia');
 await d.getByLabel('Destination token').selectOption('ETH');
 await d.getByRole('button',{name:'Review bridge fees'}).click();
 await expect(d).toContainText('0.000025 ETH');
 expect(price).toBe(1);expect(ready).toBe(1);expect(state.signs).toBe(1);
 expect(state.errors).toEqual([]);
});

for(const lang of ['vi','en'] as const) test('forwarded email bridge shows source funds, quote and no external signer '+lang,async({page},info)=>{
 const state=await fixture(page,true,false,true,lang),en=lang==='en';
 let created=false,source='',funds=0;
 await page.route('**/api/bridge/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname,body=req.method()==='POST'?req.postDataJSON():{};
   if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1'},json:{record:null}});
   if(path.endsWith('/history'))return route.fulfill({json:{records:[]}});
   if(path.endsWith('/source-wallet')){
    expect(body.recipient).toBe(principal);source=body.source;
    if(body.create){created=true;return route.fulfill({json:{addresses:[],challengeId:'create-wallet'}})}
    return route.fulfill({json:{addresses:created?[recipient]:[]}});
   }
   if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:String(funds),native:'1000000000000000'}});
   if(path.endsWith('/source-faucet')){
     expect(body.sender).toBe(recipient);expect(body.asset).toBe('USDC');expect(body.source).toBe('Base_Sepolia');
     funds=20000000;return route.fulfill({status:202,json:{status:'REQUESTED',recipient,asset:'USDC'}});
   }
   if(path.endsWith('/forward-fees'))return route.fulfill({json:{med:100000,high:125000}});
   return route.fulfill({status:400,json:{code:'UNEXPECTED_WRITE'}});
 });
 await page.getByRole('button',{name:'Bridge USDC',exact:true}).click();
 const d=page.locator('dialog.funding-dialog');
 await expect(d.getByRole('button',{name:en?'GroupDeal wallet':'Ví GroupDeal',exact:true})).toHaveAttribute('aria-pressed','true');
 await d.getByRole('button',{name:/Base Sepolia/}).click();
 expect(source).toBe('Base_Sepolia');
 await d.getByRole('button',{name:en?'Request test USDC':'Nhận USDC thử nghiệm',exact:true}).click();
 await expect(d.locator('.bridge-figures').first()).toContainText('20.0 USDC',{timeout:18000});
 await expect(d.locator('#bridge-destination')).toHaveValue('Arc_Testnet');
 await expect(d.getByLabel(en?'Destination token':'Token nhận')).toHaveValue('USDC');
 await d.getByRole('button',{name:'MAX'}).click();
 await d.getByRole('button',{name:en?'Review bridge fees':'Xem phí bridge'}).click();
 await expect(d).toContainText('19.875 USDC',{timeout:20000});
 await expect(d).toContainText(principal);
 for(const width of [390,768,1440]){
   await page.setViewportSize({width,height:900});
   expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   const buttons=await d.locator('.funding-address button,.bridge-figures button').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().x));
   expect(buttons).toHaveLength(3);expect(Math.max(...buttons)-Math.min(...buttons)).toBeLessThan(1);
   await expect(d.locator('.bridge-track')).toHaveCount(0);
   await page.screenshot({path:info.outputPath('forward-'+lang+'-'+width+'.png')});
 }
 await d.getByLabel(en?'Destination token':'Token nhận').selectOption('EURC');
 await expect(d).not.toContainText('19.875 USDC');
 await expect(d).toContainText(en?'separate swap':'duyệt tỷ giá riêng');
 await d.locator('#bridge-destination').selectOption('Base_Sepolia');
 await expect(d.locator('#funding-source')).toHaveValue('Arc_Testnet');
 await expect(d.getByLabel(en?'Destination token':'Token nhận')).toHaveValue('USDC');
 await d.getByLabel(en?'Source token':'Token gửi').selectOption('cirBTC');
 await expect(d.getByRole('button',{name:en?'Open Arc swap':'Mở hoán đổi trên Arc'})).toBeVisible();
 await d.locator('#funding-source').selectOption('Arbitrum_Sepolia');
 await expect(d).not.toContainText('19.875 USDC');
 await expect(d.locator('.funding-address')).toContainText(recipient);
 let reading=false,overlap=false;
 await page.route('**/api/bridge/source-balance',async route=>{
   if(reading)overlap=true;
   reading=true;
   await new Promise(resolve=>setTimeout(resolve,300));
   reading=false;
   await route.fulfill({json:{usdc:'17000000',native:'1000000000000000'}});
 });
 const started=page.waitForRequest(req=>req.url().endsWith('/source-balance'));
 await d.getByRole('button',{name:en?'Refresh':'Cập nhật',exact:true}).click();
 await started;
 await d.getByRole('button',{name:en?'External wallet':'Ví bên ngoài',exact:true}).click();
 await expect(d.locator('.funding-address')).toContainText(principal);
 await expect(d.locator('.bridge-figures').first()).toContainText('17.0 USDC');
 expect(overlap).toBe(false);
 await d.locator('#funding-source').selectOption('Arc_Testnet');
 await d.getByLabel(en?'Source token':'Token gửi').selectOption('EURC');
 await d.getByRole('button',{name:en?'Open Arc swap':'Mở hoán đổi trên Arc'}).click();
 const swap=page.locator('.wallet-swap-dialog');
 await expect(swap.locator('select').nth(0)).toHaveValue('EURC');
 await expect(swap.locator('select').nth(1)).toHaveValue('USDC');
 await swap.getByRole('button',{name:en?'Close':'Đóng',exact:true}).click();
 await expect(d.locator('#funding-source')).toHaveValue('Arc_Testnet');
 await expect(d.locator('#bridge-destination')).toHaveValue('Base_Sepolia');
 expect(state.providerCalls).toEqual([]);expect(state.signs).toBe(1);expect(state.errors).toEqual([]);
});
async function fixture(page:Page,circle:boolean|'reauth'=false,missingEmail=false,startSignedIn=true,language:'en'|'vi'='en'){
 const state={sourceChain:'0x4cef52',records:[] as any[],started:new Set<string>(),starts:0,nonce:0,allowance:false,quotes:0,readies:0,signs:0,providerCalls:[] as any[],writes:[] as string[],errors:[] as string[],reject:false,pendingReceipts:0,pendingCircleHashes:0,otpRequests:0,reauthRequests:0,foreignReauth:false,readFailureCode:'',failDeviceOnce:false,quoteTtl:60000,quoteDelay:0,feePerGas:'1000000000',output:'1000000',unavailable:false,dex:false,wrongDexRecipient:false,otpWindowMode:'normal' as 'normal'|'blank'|'ready'};
 await page.addInitScript(({principal,circle,startSignedIn,language})=>{if(location.hostname!=='127.0.0.1')return;if(startSignedIn)localStorage.setItem('groupdeal_token','wallet-ui-fixture');localStorage.setItem('groupdeal_lang',language);(window as any).fixtureWalletPrincipal=principal;(window as any).fixtureWalletCircle=circle;},{principal,circle,startSignedIn,language});
 await page.exposeFunction('fixtureCircleExecute',async(_id:string)=>{state.signs++;if(state.reject)throw Error('User rejected');});
 await page.exposeFunction('fixtureWalletProvider',async(request:any)=>{if(request.method==='eth_chainId')return state.sourceChain;if(request.method==='eth_accounts')return[principal];if(request.method==='eth_sendTransaction'){state.signs++;state.providerCalls.push(request.params[0]);if(state.reject)throw Error('User rejected');return '0x'+String(state.signs).padStart(64,'0');}throw Error('Unexpected fixture wallet method');});
 page.on('pageerror',e=>state.errors.push(e.message));await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 if(circle===true)await page.route('**/src/context/AuthContext.tsx*',r=>r.fulfill({contentType:'application/javascript',body:'const user={id:"wallet-ui",email:null,roles:["buyer"],activeWallet:window.fixtureWalletPrincipal,loginMethod:"CIRCLE_EMAIL",circleWallet:{address:window.fixtureWalletPrincipal,walletId:"circle-ui-fixture",blockchain:"ARC-TESTNET"}};export const AuthProvider=({children})=>children;export const useAuth=()=>({user,token:"wallet-ui-fixture",realm:"APP",circleReady:true,circleCredentials:{userToken:"fixture-circle-user-token-123456789"},getSessionEpoch:()=>0,executeCircleChallenge:id=>window.fixtureCircleExecute(id)});'}));
 await page.route('**/src/context/Web3Context.tsx*',r=>r.fulfill({contentType:'application/javascript',body:'export const Web3Provider=({children})=>children;export const useWeb3=()=>({account:window.fixtureWalletPrincipal,walletMode:window.fixtureWalletCircle?"CIRCLE_EMBEDDED":"EXTERNAL_REOWN",usdcBalance:"12.5",balanceError:null,refreshBalance:async()=>{},getExternalSigner:async()=>({})});'}));
 await page.route('**/src/context/ExternalWalletContext.tsx*',r=>r.fulfill({contentType:'application/javascript',body:'const p={request:r=>window.fixtureWalletProvider(r)};export const ExternalWalletContext={};export const disabledExternalWallet={};export const ExternalWalletProvider=({children})=>children;export const useExternalWallet=()=>({configured:true,connected:true,address:window.fixtureWalletPrincipal,provider:p,getProvider:()=>p});'}));
 await page.route('**/api/**',async route=>{const req=route.request(),p=new URL(req.url()).pathname;if(req.method()!=='GET')state.writes.push(p);
  if(p==='/api/auth/me')return route.fulfill({json:{user:{id:'wallet-ui',email:circle&&!missingEmail?'wallet@example.test':null,loginMethod:circle?'CIRCLE_EMAIL':'EVM_WALLET',roles:['buyer'],activeWallet:principal,...(circle?{circleWallet:{address:principal,walletId:'circle-ui-fixture',blockchain:'ARC-TESTNET'}}:{})}}});
  if(!startSignedIn&&p==='/api/circle/session')return route.fulfill({json:{token:'wallet-ui-fixture',user:{id:'wallet-ui',email:null,loginMethod:'CIRCLE_EMAIL',roles:['buyer'],activeWallet:principal,circleWallet:{address:principal,walletId:'circle-ui-fixture',blockchain:'ARC-TESTNET'}}}});
  if(!startSignedIn&&p==='/api/circle/wallet/initialize')return route.fulfill({json:{alreadyInitialized:true}});
  if(!startSignedIn&&p==='/api/circle/wallets')return route.fulfill({json:{wallets:[{address:principal,walletId:'circle-ui-fixture',blockchain:'ARC-TESTNET'}],user:{id:'wallet-ui',email:null,loginMethod:'CIRCLE_EMAIL',roles:['buyer'],activeWallet:principal,circleWallet:{address:principal,walletId:'circle-ui-fixture',blockchain:'ARC-TESTNET'}}}});
  if(p==='/api/circle/email/token'){state.otpRequests++;expect(req.postDataJSON().email).toBe('wallet@example.test');return route.fulfill({json:{deviceToken:'fixture-device',deviceEncryptionKey:'fixture-key',otpToken:'fixture-otp',loginAttemptId:'11111111-2222-4333-8444-555555555555'}});}
  if(p==='/api/circle/reauth'){state.reauthRequests++;expect(req.headers().authorization).toBe('Bearer wallet-ui-fixture');expect(req.postDataJSON().loginAttemptId).toBe('11111111-2222-4333-8444-555555555555');return route.fulfill({json:{userId:state.foreignReauth?'foreign':'wallet-ui',walletId:'circle-ui-fixture',address:principal}});}

  if(p==='/api/wallet/activity')return route.fulfill({json:{accountId:'wallet-ui',rows:[],pagination:{limit:20,nextCursor:null}}});
  if(p==='/api/wallet/flows/balances')return route.fulfill({json:{chainId:5042002,principal,blockNumber:'1',nativeGasBalance:'12500000000000000000',checkedAt:Date.now(),tokens:Object.values(ARC_WALLET_TOKENS).map(t=>({...t,balance:t.symbol==='USDC'?'12500000':'0'}))}});
  if(p==='/api/wallet/flows/'){const rows=state.records.filter(r=>r.steps.some((s:any)=>s.state!=='PLANNED')),offset=new URL(req.url()).searchParams.has('cursor')?20:0;return route.fulfill({json:{operations:rows.slice(offset,offset+20),pagination:{nextCursor:offset+20<rows.length?'fixture_wallet_page_2':null}}});}
  if(p==='/api/wallet/flows/start'){state.starts++;const record=state.records.find(r=>r.id===req.postDataJSON().previewId);if(!record)return route.fulfill({status:409,json:{code:'WALLET_PREVIEW_EXPIRED'}});state.started.add(record.id);return route.fulfill({json:record});}
  if(p==='/api/wallet/flows/quote'||p==='/api/wallet/flows/preview'){state.quotes++;if(state.unavailable)return route.fulfill({status:409,json:{code:'WALLET_SWAP_ROUTE_UNAVAILABLE'}});const {intent}=req.postDataJSON(),now=Date.now(),amount=ethers.parseUnits(intent.amount,intent.kind==='SEND'?6:ARC_WALLET_TOKENS[intent.tokenIn as keyof typeof ARC_WALLET_TOKENS].decimals).toString();let calls:any[],quote:any;
   if(intent.kind==='SEND'){calls=[{kind:'SEND',to:ARC_WALLET_TOKENS.USDC.address,data:erc20.encodeFunctionData('transfer',[intent.recipient,amount]),value:'0'}];quote={tokenIn:'USDC',tokenOut:'USDC',recipient:intent.recipient,minimumOut:amount,estimatedOut:amount,slippageBps:0,fees:[]};}
   else{const deadline=Math.floor(now/1000)+600,params={execId:'123',deadline,metadata:'0x',tokens:[{token:ARC_WALLET_TOKENS[intent.tokenOut as keyof typeof ARC_WALLET_TOKENS].address,beneficiary:principal}],instructions:[{target:recipient,data:'0x12345678',value:0,tokenIn:ARC_WALLET_TOKENS[intent.tokenIn as keyof typeof ARC_WALLET_TOKENS].address,amountToApprove:amount,tokenOut:ARC_WALLET_TOKENS[intent.tokenOut as keyof typeof ARC_WALLET_TOKENS].address,minTokenOut:'990000'}]},adapter=new ethers.Interface(['function execute(((address target,bytes data,uint256 value,address tokenIn,uint256 amountToApprove,address tokenOut,uint256 minTokenOut)[] instructions,(address token,address beneficiary)[] tokens,uint256 execId,uint256 deadline,bytes metadata) params,(uint8 permitType,address token,uint256 amount,bytes permitCalldata)[] tokenInputs,bytes signature) payable']);calls=[{kind:'APPROVE',to:ARC_WALLET_TOKENS[intent.tokenIn as keyof typeof ARC_WALLET_TOKENS].address,data:erc20.encodeFunctionData('approve',[ARC_SWAP_ADAPTER,amount]),value:'0'},{kind:'SWAP',to:ARC_SWAP_ADAPTER,data:adapter.encodeFunctionData('execute',[params,[{permitType:0,token:ARC_WALLET_TOKENS[intent.tokenIn as keyof typeof ARC_WALLET_TOKENS].address,amount,permitCalldata:'0x'}],'0x'+'ab'.repeat(65)]),value:'0'}];quote={tokenIn:intent.tokenIn,tokenOut:intent.tokenOut,recipient:principal,minimumOut:'990000',estimatedOut:state.output,slippageBps:intent.slippageBps,fees:[{kind:'provider',token:'USDC',amount:'200'}],providerDeadline:deadline};}
   if(intent.kind==='SWAP'&&state.dex){
    const deadline=Math.floor(now/1000)+300,minimumOut=String(arcDexMinimum(BigInt(state.output),intent.slippageBps));
    const router=new ethers.Interface([ARC_DEX_SWAP_ABI]),path=[ARC_WALLET_TOKENS.USDC.address,ARC_WALLET_TOKENS.EURC.address];
    calls=[{kind:'APPROVE',to:path[0],data:erc20.encodeFunctionData('approve',[ARC_DEX_ROUTER,amount]),value:'0'},
     {kind:'SWAP',to:ARC_DEX_ROUTER,data:router.encodeFunctionData('swapExactTokensForTokens',[amount,minimumOut,path,state.wrongDexRecipient?recipient:principal,deadline]),value:'0'}];
    Object.assign(quote,{dexPath:['USDC','EURC'],minimumOut,providerDeadline:deadline,fees:[]});
   }
   if(intent.kind==='SWAP'&&state.allowance)calls=calls.filter(c=>c.kind==='SWAP');
   const id='wop_'+String(state.quotes).padStart(64,'0'),record={id,accountId:'wallet-ui',principal,chainId:5042002,intent,createdAt:now,updatedAt:now,revision:0,quote:{...quote,principal,chainId:5042002,kind:intent.kind,amount,requestedAt:now,expiresAt:now+state.quoteTtl,calls:calls.map(c=>({...c,fee:{gasLimit:'60000',maxFeePerGas:state.feePerGas,maxNetworkFee:(60000n*BigInt(state.feePerGas)).toString()}}))},steps:calls.map((_,index)=>({id:'wrt_'+String(state.quotes*10+index).padStart(64,'0'),index,state:'PLANNED'}))};state.records.unshift(record);if(state.quoteDelay)await new Promise(resolve=>setTimeout(resolve,state.quoteDelay));return route.fulfill({json:record});
  }
  const matched=p.match(/^\/api\/wallet\/flows\/(wop_[a-f0-9]{64})(?:\/steps\/(wrt_[a-f0-9]{64})\/(ready|hash|recover|circle\/challenge|circle\/resume|circle\/status))?$/);if(matched){const record=state.records.find(r=>r.id===matched[1]);if(!record||!state.started.has(record.id)&&!record.steps.some((s:any)=>s.state!=='PLANNED'))return route.fulfill({status:404,json:{code:'WALLET_OPERATION_NOT_FOUND'}});const step=record.steps.find((s:any)=>s.id===matched[2]);if(matched[3]==='ready'){state.readies++;if(step.state==='PLANNED'){step.state='SIGNING';step.nonce=String(state.nonce);record.revision++;}}if(matched[3]==='circle/challenge'||matched[3]==='circle/resume'){expect(req.postDataJSON()).toEqual({userToken:'fixture-circle-user-token-123456789',...(matched[3]==='circle/resume'?{revision:record.revision}:{})});step.challengeId='circle-challenge-ui-fixture';step.circleStatus='ISSUED';record.revision++;}if(matched[3]==='circle/status'){if(state.readFailureCode)return route.fulfill({status:503,json:{code:state.readFailureCode}});if(!step.challengeId)return route.fulfill({json:{record,requestStatus:'AWAITING_CHALLENGE'}});expect(step.challengeId).toBe('circle-challenge-ui-fixture');if(state.pendingCircleHashes-->0)return route.fulfill({json:{record,challenge:{id:step.challengeId,status:'IN_PROGRESS'}}});step.txHash='0x'+String(state.signs).padStart(64,'0');step.state='SUBMITTED';record.revision++;return route.fulfill({json:{record,challenge:{id:step.challengeId,status:'COMPLETE'}}});}if(matched[3]==='hash'){const hash=req.postDataJSON().txHash;if(!/^0x0{63}[1-9]$/.test(hash))return route.fulfill({status:409,json:{code:'WALLET_TRANSACTION_MISMATCH'}});step.txHash=hash;step.state='SUBMITTED';record.revision++;}if(matched[3]==='recover'){if(state.pendingReceipts-->0)return route.fulfill({status:409,json:{code:'WALLET_RECEIPT_PENDING'}});step.state='CONFIRMED';state.nonce=Math.max(state.nonce,Number(step.nonce)+1);if(record.quote.calls[step.index].kind==='APPROVE')state.allowance=true;step.networkFee='42000000000000';if(record.quote.kind==='SWAP'&&record.quote.calls[step.index].kind==='SWAP')step.receivedAmount='1000000';record.revision++;}return route.fulfill({json:record});}
  return route.fulfill({json:{notifications:[],unread:0,wallets:[],orders:[],operations:[],preferences:{inApp:true,email:false},contactStatus:'MISSING',pagination:{nextCursor:null}}});
 });
 if(circle==='reauth')await page.route('https://pw-auth.circle.com/**',r=>{const path=new URL(r.request().url()).pathname;if(path==='/device-id'&&state.failDeviceOnce){state.failDeviceOnce=false;return r.abort();}if(path==='/social/verify-email'&&state.otpWindowMode==='blank')return r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});return r.fulfill({contentType:'text/html',body:`<!doctype html><script>addEventListener('message',event=>{if(event.source!==parent||!event.data.w3s)return;if(${JSON.stringify(path)}==='/device-id')parent.postMessage({deviceId:'fixture-wallet-device'},'*');else if(${JSON.stringify(path)}==='/social/verify-email'&&${JSON.stringify(state.otpWindowMode)}==='normal')parent.postMessage({onEmailLoginVerified:{result:{userToken:'fixture-circle-user-token-123456789',encryptionKey:'fixture-key',refreshToken:'fixture-refresh'}}},'*');});parent.postMessage({onFrameReady:true},'*');if(${JSON.stringify(path)}==='/device-id')parent.postMessage({deviceId:'fixture-wallet-device'},'*');</script>`});});
 await page.goto('/wallet');if(startSignedIn){await page.getByRole('button',{name:language==='en'?'Transfers & swaps':'Gửi & hoán đổi',exact:true}).click();await expect(page.locator('.wallet-balance')).toContainText('12.5');}else await expect(page.getByRole('heading',{name:'My wallet',exact:true})).toBeVisible();return state;
}
for(const width of [375,1440])test(`wallet UI fixture receives and retains unsigned drafts at ${width}px`,async({page},info)=>{await page.setViewportSize({width,height:900});const state=await fixture(page);await page.getByRole('button',{name:'Receive',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Receive USDC',exact:true});await expect(dialog.locator('img')).toBeVisible();await expect(dialog.getByLabel('Receiving address')).toHaveValue(principal);await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Receive',exact:true})).toBeFocused();await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address').fill(recipient);await page.getByLabel('USDC amount', {exact:true}).fill('1.234');await page.keyboard.press('Escape');await page.getByRole('button',{name:'Send',exact:true}).click();await expect(page.getByLabel('USDC amount',{exact:true})).toHaveValue('1.234');await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Bridge USDC',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath('wallet-'+width+'.png'),fullPage:true});expect(state.quotes).toBe(0);expect(state.signs).toBe(0);expect(state.errors).toEqual([]);});
test('wallet UI fixture reviews a transfer then sends exactly one fixed nonce call',async({page})=>{const s=await fixture(page);await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address').fill(recipient);await page.getByLabel('USDC amount',{exact:true}).fill('1.0000001');await page.getByRole('button',{name:'Review transfer',exact:true}).click();await expect(page.getByRole('alert')).toContainText('decimal');expect(s.quotes).toBe(0);await page.getByLabel('USDC amount',{exact:true}).fill('1');await page.getByRole('button',{name:'Review transfer',exact:true}).click();const d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await expect(d).toContainText(recipient);await expect(d).toContainText('1.00006 USDC');await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d).toContainText('Transaction completion verified');expect(s.readies).toBe(1);expect(s.signs).toBe(1);expect(s.providerCalls[0]).toMatchObject({from:principal,to:ARC_WALLET_TOKENS.USDC.address,data:erc20.encodeFunctionData('transfer',[recipient,1000000n]),nonce:'0x0',gas:'0xea60',gasPrice:'0x3b9aca00',value:'0x0'});await d.getByRole('button',{name:'Done',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await expect(page.locator('.wallet-activity')).toContainText('Verified');expect(s.errors).toEqual([]);});
test('wallet UI fixture keeps a rejected signature for hash recovery across reload',async({page})=>{const s=await fixture(page);s.reject=true;await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address').fill(recipient);await page.getByLabel('USDC amount',{exact:true}).fill('1');await page.getByRole('button',{name:'Review transfer',exact:true}).click();let d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d.getByRole('alert')).toContainText('Result unconfirmed');await d.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await d.getByLabel('Wallet history hash (if already sent)').fill('0x'+'f'.repeat(64));await d.getByRole('button',{name:'Check result',exact:true}).click();await expect(d.getByRole('alert')).toContainText('does not match');expect(s.signs).toBe(1);expect(s.records[0].steps[0].state).toBe('SIGNING');expect(s.errors).toEqual([]);});
test('wallet UI fixture approves exact allowance before a separate swap signature',async({page})=>{const f=await fixture(page);await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();await expect(d).toContainText('0.99 EURC');await expect(d.getByRole('link',{name:'Spender '+ARC_SWAP_ADAPTER,exact:true})).toHaveAttribute('href','https://testnet.arcscan.app/address/'+ARC_SWAP_ADAPTER);expect(f.starts).toBe(0);expect(f.started.size).toBe(0);await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeEnabled();expect(f.signs).toBe(1);await page.waitForTimeout(500);expect(f.signs).toBe(1);await expect(page.getByRole('dialog',{name:'Review wallet transaction',exact:true})).toHaveCount(0);await d.getByRole('button',{name:'Swap tokens',exact:true}).click();await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toBeVisible();expect(f.signs).toBe(2);expect(f.starts).toBe(1);expect(f.providerCalls[0]).toMatchObject({to:ARC_WALLET_TOKENS.USDC.address,data:erc20.encodeFunctionData('approve',[ARC_SWAP_ADAPTER,1000000n]),nonce:'0x0'});expect(f.providerCalls[1]).toMatchObject({to:ARC_SWAP_ADAPTER,nonce:'0x1'});expect(f.errors).toEqual([]);});

test('bridge USDC to ETH resumes the destination swap from a closed bridge without another burn',async({page})=>{
 const state=await fixture(page);state.sourceChain='0xaa36a7';
 const id=crypto.randomUUID(),createdAt=Date.now()-1800000,burn=ethers.id('source'),mint=ethers.id('destination');
 const record:ServerBridgeRecord={id,version:1,idempotencyKey:id,accountId:'wallet-ui',createdAt,expiresAt:createdAt+300000,
  scope:{source:'Base_Sepolia',sender:principal,recipient:principal,amountBaseUnits:'2000000',forward:{mode:'external',destination:'Ethereum_Sepolia',swapTo:'ETH',fast:true,fee:'100000'}},
  origin:new URL(page.url()).origin,nonce:'1'.repeat(64),revision:4,phase:'CLOSED',
  writes:[{id:crypto.randomUUID(),kind:'burn',state:'BROADCAST',chainId:84532,nonce:'1',afterBlock:'200',calldataHash:ethers.id('data'),requestHash:ethers.id('plan'),hash:burn}],
  completion:{outcome:'MINTED',basis:'FINALIZED_MINT',checkedAt:Date.now(),receipts:[{}],forwarded:{hash:mint,blockHash:ethers.id('block')}}};
 record.sourceAuthorization={messageHash:ethers.id(serverBridgeMessage(record)),authorizedAt:createdAt+1000};
 await page.route('**/api/wallet/flows/?**',route=>route.fulfill({json:{operations:[
  {id,createdAt,kind:'BRIDGE',accountId:'wallet-ui',source:'Base_Sepolia',destination:'Ethereum_Sepolia',swapTo:'ETH',amount:'2000000',principal,burn,mint,outcome:'MINTED'}],pagination:{nextCursor:null}}}));
 await page.route('**/api/bridge/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1'},json:{record:null}});
  if(path.endsWith('/history'))return route.fulfill({json:{records:[record]}});
  if(path.endsWith('/'+id))return route.fulfill({json:{record,sourceMessage:serverBridgeMessage(record)}});
  if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:'2000000',native:'1000000000000000'}});
  if(path.endsWith('/source-swap-plan')){
   const body=route.request().postDataJSON();expect(body.amount).toBe('1900000');expect(body.network).toBe('Ethereum_Sepolia');
   const expires=Date.now()+60000,terms={...body,id:crypto.randomUUID(),expires,chainId:11155111,kind:'swap',fee:500,deadline:Math.floor(expires/1000)+180,expected:'20000000000000',minimum:'19800000000000'};
   return route.fulfill({json:{...terms,transaction:{...ethSwapCall(new ethers.Interface(ETH_ABI),bridgeSources.Ethereum_Sepolia.usdc,terms),from:principal,gas:'0x50000',gasPrice:'0x1234',chainId:'0xaa36a7',nonce:'0x6'}}});
  }
  if(path.endsWith('/source-swap-ready'))return route.fulfill({json:{id:route.request().postDataJSON().id}});
  if(path.endsWith('/source-swap-receipt'))return route.fulfill({json:{state:'swapped',received:'20000000000000'}});
  throw Error('Unexpected request '+path);
 });
 await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();
 await page.getByRole('button',{name:'USDC → ETH'}).click();
 const d=page.locator('dialog.funding-dialog');
 await d.getByRole('button',{name:'Review swap rate'}).click();
 await d.getByRole('button',{name:'Confirm swap to ETH'}).click();
 await d.getByRole('button',{name:'Check swap'}).click();
 await expect(d).toContainText('Received 0.00002 ETH');
 expect(state.signs).toBe(1);expect(state.errors).toEqual([]);
});

for(const delivered of [false,true])test('wallet reconciles only a verified forwarded burn without another signature '+delivered,async({page},info)=>{
 const state=await fixture(page,true);
 const id=crypto.randomUUID(),writeId=crypto.randomUUID(),createdAt=Date.now()-1800000;
 const burn=ethers.id('burn'),forwarded={hash:ethers.id('mint'),blockHash:ethers.id('destination block')};
 const record:ServerBridgeRecord={id,version:1,idempotencyKey:id,accountId:'wallet-ui',createdAt,expiresAt:createdAt+300000,
  scope:{source:'Base_Sepolia',sender:recipient,recipient:principal,amountBaseUnits:'10000000',forward:{mode:'email',fee:'25615'}},
  origin:new URL(page.url()).origin,nonce:'1'.repeat(64),revision:3,phase:'RESERVED',
  writes:[{id:writeId,kind:'burn',state:'BROADCAST',chainId:84532,nonce:'1',afterBlock:'200',calldataHash:ethers.id('burn data'),requestHash:ethers.id('plan'),hash:burn}]};
 record.sourceAuthorization={messageHash:ethers.id(serverBridgeMessage(record)),authorizedAt:createdAt+1000};
 let checks=0,closes=0;
 await page.route('**/api/wallet/flows/?**',route=>route.fulfill({json:{operations:[
  {id,createdAt,kind:'BRIDGE',accountId:'wallet-ui',source:'Base_Sepolia',amount:'10000000',principal,burn,
   outcome:closes?'MINTED':'TRANSFERRING',mint:closes?forwarded.hash:undefined}],pagination:{nextCursor:null}}}));
 await page.route('**/api/bridge/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1'},json:{record}});
  if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:'10000000',native:'100000000000000000'}});
  if(path.endsWith('/'+id))return route.fulfill({json:{record,sourceMessage:serverBridgeMessage(record)}});
  if(path.endsWith('/progress'))return route.fulfill({json:{hash:burn,block:'0xd0',finalized:'0xbb'}});
  if(path.endsWith('/inspect')){
   checks++;
   if(!delivered)return route.fulfill({status:409,json:{code:'BRIDGE_RECEIPT_FINALITY_PENDING'}});
   return route.fulfill({json:{inspection:{state:'MINTED',recordId:id,recordRevision:3,inspectedAt:Date.now(),forwarded,
    proofs:[{writeId,proof:{...record.writes[0],caller:recipient,reverted:false,blockNumber:'0xd0',blockHash:ethers.id('source block')}}]}}});
  }
  if(path.endsWith('/close')){
   expect(delivered).toBe(true);expect(route.request().postDataJSON()).toEqual({mode:'complete'});closes++;
   return route.fulfill({json:{record:{...record,revision:4,phase:'CLOSED',completion:{outcome:'MINTED',basis:'FINALIZED_MINT',forwarded,checkedAt:Date.now(),receipts:[{}]}}}});
  }
  throw Error('Unexpected bridge request '+path);
 });
 await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();
 await expect.poll(()=>checks).toBeGreaterThan(0);
 const list=page.locator('.wallet-activity-list');
 if(delivered)await expect(list.getByRole('link',{name:'Receive'})).toHaveAttribute('href','https://explorer.testnet.arc.io/tx/'+forwarded.hash);
 else {
  await list.getByRole('button',{name:'View bridge'}).click();
  await expect(page.getByRole('dialog')).toContainText('Waiting for network finality');
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('187 / 208');
  await expect(dialog.locator('.bt-current')).toContainText('Base Sepolia');
  await expect(dialog.locator('.bt-done')).toHaveCount(1);
  for(const width of [390,1280]){
   await page.setViewportSize({width,height:830});
   expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
   await dialog.screenshot({path:info.outputPath('bridge-finality-'+width+'.png')});
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.evaluate(()=>{history.pushState({},'', '/account');window.dispatchEvent(new PopStateEvent('popstate'))});
  await expect(page.locator('.wallet-page')).toHaveCount(0);
  await page.locator('.bridge-dock').click();
  await expect(dialog).toContainText('187 / 208');
  await expect(page.locator('.wallet-page')).toBeVisible();
 }
 expect(closes).toBe(delivered?1:0);expect(state.signs).toBe(0);expect(state.errors).toEqual([]);
});

for(const approved of [false,true])test('bridge approval opens from shared transfers history without re-signing on reload '+(approved?'approved':'requested'),async({page})=>{
 const state=await fixture(page,true,false,true,'vi');
 const id=crypto.randomUUID(),writeId=crypto.randomUUID(),createdAt=Date.now()-3600000;
 const data=erc20.encodeFunctionData('approve',[CCTP_TOKEN_MESSENGER,10000000]);
 const record:ServerBridgeRecord={id,version:1,idempotencyKey:id,accountId:'wallet-ui',createdAt,expiresAt:createdAt+300000,
  scope:{source:'Base_Sepolia',sender:recipient,recipient:principal,amountBaseUnits:'10000000',forward:{mode:'email',fee:'125000'}},
  origin:new URL(page.url()).origin,nonce:'1'.repeat(64),revision:2,phase:'RESERVED',
  writes:[{id:writeId,kind:'approve',state:'REQUESTED',chainId:84532,nonce:'0',afterBlock:'200',calldataHash:ethers.keccak256(data),requestHash:ethers.id('approval')}]};
 if(approved){record.revision=3;record.writes[0].state='BROADCAST';record.writes[0].hash=ethers.id('approved')}
 record.sourceAuthorization={messageHash:ethers.id(serverBridgeMessage(record)),authorizedAt:createdAt+1000};
 await page.route('**/api/wallet/flows/?**',route=>{
  expect(new URL(route.request().url()).searchParams.get('includeBridge')).toBe('1');
  return route.fulfill({json:{operations:[{id,createdAt,kind:'BRIDGE',accountId:'wallet-ui',source:'Base_Sepolia',amount:'10000000',principal,outcome:'APPROVING'}],pagination:{nextCursor:null}}});
 });
 let reads=0;
 await page.route('**/api/bridge/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/current'))return route.fulfill({headers:{'X-GroupDeal-Forwarding':'1','X-GroupDeal-Bridge-Renew':'1'},json:{record}});
  if(path.endsWith('/source-balance'))return route.fulfill({json:{usdc:'20000000',native:'100000000000000000'}});
  if(approved&&path.endsWith('/inspect'))return route.fulfill({json:{inspection:{state:'APPROVED',recordId:id,recordRevision:3,inspectedAt:Date.now(),proofs:[{writeId,proof:{...record.writes[0],caller:recipient,reverted:false,blockNumber:'0xd0',blockHash:ethers.id('approval-block')}}]}}});
  if(approved&&path.endsWith('/close')){
   expect(route.request().postDataJSON()).toEqual({mode:'stop-before-burn'});reads++;
   return route.fulfill({json:{record:{...record,revision:4,phase:'CLOSED',completion:{outcome:'CANCELLED',basis:'BURN_NOT_ISSUED',checkedAt:Date.now(),receipts:[{}]}}}});
  }
  if(approved&&path.endsWith('/source-wallet'))return route.fulfill({json:{addresses:[recipient]}});
  if(approved&&path.endsWith('/forward-fees'))return route.fulfill({json:{med:100000,high:125000}});
  if(path.endsWith('/approval-retry')){
   expect(route.request().postDataJSON()).toEqual({});reads++;
   return route.fulfill({json:{kind:'approve',chainId:84532,expectedRevision:2,writeId,transaction:{chainId:'0x14a34',nonce:'0x0',from:recipient,to:bridgeSources.Base_Sepolia.usdc.toLowerCase(),value:'0x0',gas:'0x10000',gasPrice:'0x1234',data}}});
  }
  throw Error('Unexpected bridge request '+path);
 });
 await page.reload();await page.getByRole('button',{name:'Gửi & hoán đổi',exact:true}).click();
 await expect(page.locator('.wallet-activity-list')).toContainText('Bridge · Base Sepolia → Arc');
 await page.getByRole('button',{name:'Xem bridge'}).click();
 const dialog=page.locator('dialog.funding-dialog');
 if(approved){
  await dialog.getByRole('button',{name:'Tiếp tục với phí mới'}).click({timeout:15000});
  await expect(dialog).toContainText('9.875 USDC',{timeout:20000});
  await expect(dialog.getByRole('button',{name:'Xác nhận ví gửi'})).toBeVisible();
  expect(reads).toBe(1);expect(state.signs).toBe(0);expect(state.errors).toEqual([]);
  return;
 }
 await dialog.getByRole('button',{name:'Kiểm tra lại cấp quyền'}).click({timeout:12000});
 await expect(dialog.getByRole('button',{name:'Duyệt cấp quyền',exact:true})).toBeVisible();
 expect(reads).toBe(1);expect(state.signs).toBe(0);expect(state.errors).toEqual([]);
});

async function openTransfer(page:Page){await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByLabel('Recipient address').fill(recipient);await page.getByLabel('USDC amount',{exact:true}).fill('1');await page.getByRole('button',{name:'Review transfer',exact:true}).click();return page.getByRole('dialog',{name:'Review wallet transaction',exact:true});}
for(const width of [375,1440])test('transfer list scrolls with spaced rows and separate pagination '+width,async({page},info)=>{
 await page.setViewportSize({width,height:1000});const f=await fixture(page),dialog=await openTransfer(page);await expect(dialog).toBeVisible();
 const seed=f.records[0];f.records=Array.from({length:24},(_,i)=>({...structuredClone(seed),id:'wop_'+String(i+1).padStart(64,'0'),steps:[{...seed.steps[0],state:'CONFIRMED',nonce:String(i)}]}));
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();
 const list=page.locator('.wallet-activity-list');await expect(list.locator('article')).toHaveCount(20);
 expect(await list.evaluate(el=>el.scrollHeight>el.clientHeight&&getComputedStyle(el).overflowY==='auto')).toBe(true);
 expect(await list.evaluate(el=>parseFloat(getComputedStyle(el).rowGap))).toBeGreaterThanOrEqual(12);
 await list.focus();await page.keyboard.press('End');await expect.poll(()=>list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
 await expect(list.getByRole('button',{name:'View request',exact:true}).last()).toBeInViewport();
 expect(await page.locator('.wallet-history .list-pagination').evaluate(el=>el.getBoundingClientRect().top>=el.previousElementSibling!.getBoundingClientRect().bottom)).toBe(true);
 await page.locator('.wallet-history').screenshot({path:info.outputPath('wallet-transfers-'+width+'.png')});
 await page.getByRole('button',{name:'Next',exact:true}).click();await expect(list.locator('article')).toHaveCount(4);
 await page.addStyleTag({content:'html {font-size:200% !important}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

for(const circle of [false,true])test('completed swap starts a fresh swap inline for '+(circle?'Circle':'external wallet'),async({page},info)=>{
 await page.setViewportSize({width:circle?375:1440,height:900});const f=await fixture(page,circle);
 await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});
 await d.getByLabel('You swap',{exact:true}).fill('1');await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();await d.getByRole('button',{name:'Swap tokens',exact:true}).click();
 await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toBeVisible();await expect(d.getByRole('button',{name:'New swap',exact:true})).toBeEnabled();
 const first=f.records[0],before=JSON.stringify(first);expect(f.signs).toBe(2);expect(f.starts).toBe(1);f.allowance=false;
 await d.screenshot({path:info.outputPath('swap-complete-'+(circle?'375':'1440')+'.png')});
 await d.getByRole('button',{name:'New swap',exact:true}).click();await expect(d.getByLabel('You swap',{exact:true})).toHaveValue('');await expect(d.getByLabel('You swap',{exact:true})).toBeEditable();await expect(d.getByLabel('You swap',{exact:true})).toBeFocused();
 await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toHaveCount(0);await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeDisabled();expect(f.quotes).toBe(1);expect(f.starts).toBe(1);expect(f.signs).toBe(2);
 await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.records[0].id).not.toBe(first.id);expect(f.starts).toBe(1);
 await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();await d.getByRole('button',{name:'Swap tokens',exact:true}).click();await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toBeVisible();await expect(d.getByRole('button',{name:'Done',exact:true})).toBeEnabled();
 expect(f.starts).toBe(2);expect(f.readies).toBe(4);expect(f.signs).toBe(4);expect(JSON.stringify(first)).toBe(before);expect(f.records[0].steps.map((s:any)=>s.nonce)).toEqual(['2','3']);
 await d.getByRole('button',{name:'Done',exact:true}).click();await page.getByRole('button',{name:'Swap',exact:true}).click();await expect(d.getByLabel('You swap',{exact:true})).toHaveValue('');await expect(d.getByLabel('You swap',{exact:true})).toBeEditable();expect(f.quotes).toBe(2);expect(f.signs).toBe(4);expect(f.errors).toEqual([]);
});

for(const close of ['Close','Done','Escape'])test('completed swap clears on '+close+' before reopening',async({page})=>{
 const f=await fixture(page);f.allowance=true;await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await d.getByRole('button',{name:'Swap tokens',exact:true}).click();await expect(d.getByRole('button',{name:'New swap',exact:true})).toBeEnabled();const before=JSON.stringify(f.records[0]);
 if(close==='Escape')await page.keyboard.press('Escape');else await d.getByRole('button',{name:close,exact:true}).click();await expect(d).toHaveCount(0);await page.getByRole('button',{name:'Swap',exact:true}).click();await expect(d.getByLabel('You swap',{exact:true})).toHaveValue('');await expect(d.getByLabel('You swap',{exact:true})).toBeEditable();await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toHaveCount(0);expect(JSON.stringify(f.records[0])).toBe(before);expect(f.quotes).toBe(1);expect(f.starts).toBe(1);expect(f.signs).toBe(1);expect(f.errors).toEqual([]);
});

test('unresolved swap stays frozen and retained when reopened',async({page})=>{
 const f=await fixture(page);f.reject=true;await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();await expect(d.getByRole('alert')).toContainText('Result unconfirmed');await expect(d.getByRole('button',{name:'Close',exact:true})).toBeEnabled();const before=JSON.stringify(f.records[0]);
 await d.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Swap',exact:true}).click();await expect(d.getByLabel('You swap',{exact:true})).toHaveValue('1');await expect(d.getByLabel('You swap',{exact:true})).toBeDisabled();await expect(d.getByRole('button',{name:'New swap',exact:true})).toHaveCount(0);await expect(d.getByRole('button',{name:'Resume the same signing request',exact:true})).toBeEnabled();expect(JSON.stringify(f.records[0])).toBe(before);expect(f.quotes).toBe(1);expect(f.starts).toBe(1);expect(f.readies).toBe(1);expect(f.signs).toBe(1);expect(f.errors).toEqual([]);
});

test('send and swap previews never appear in wallet activity or start a signing request',async({page})=>{const f=await fixture(page);let d=await openTransfer(page);await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeEnabled();expect(f.starts).toBe(0);await d.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.wallet-activity')).toHaveCount(0);await page.getByRole('button',{name:'Swap',exact:true}).click();d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();await d.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await expect(page.locator('.wallet-activity')).toHaveCount(0);expect(f.quotes).toBe(2);expect(f.starts).toBe(0);expect(f.started.size).toBe(0);expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);});

test('expired server preview requires refreshing without creating activity or a signature',async({page})=>{const f=await fixture(page),d=await openTransfer(page);await page.route('**/api/wallet/flows/start',r=>r.fulfill({status:409,json:{code:'WALLET_PREVIEW_EXPIRED'}}));await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d.getByRole('alert')).toContainText('quote expired');await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeDisabled();await d.getByRole('button',{name:'Refresh quote and review',exact:true}).click();await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeEnabled();expect(f.quotes).toBe(2);expect(f.started.size).toBe(0);expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);});

for(const lang of ['vi','en'] as const)test('wallet compact actions and balance tools '+lang,async({page},info)=>{
 const en=lang==='en',state=await fixture(page,true,false,true,lang);
 const summary=page.locator('.wallet-summary');
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{(window as any).copied=value}}}));
 await summary.getByRole('button',{name:en?'Hide balances':'Ẩn số dư'}).click();
 await expect(summary.locator('.wallet-assets dd')).toHaveText(['••••••','••••••','••••••']);
 await expect(summary.locator('.wallet-balance')).not.toContainText('12.5');
 await expect(page.locator('.account-pill-btn .account-summary>.font-mono')).toBeHidden();
 await summary.getByRole('button',{name:en?'Show balances':'Hiện số dư'}).click();
 await expect(summary.locator('.wallet-balance')).toContainText('12.5');
 for(const width of [320,390,768,1440]){
  await page.setViewportSize({width,height:940});
  await page.mouse.move(0,0);
  const metrics=await summary.evaluate(el=>{
   const buttons=Array.from(el.querySelectorAll('.wallet-shortcuts button'),n=>n.getBoundingClientRect());
   const balance=el.querySelector('.wallet-balance')!.getBoundingClientRect();
   return {top:buttons.map(b=>b.top),wide:buttons.map(b=>b.width),fits:el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1,
    aligned:innerWidth>1000?balance.right<buttons[0].left:balance.bottom<buttons[0].top};
  });
  expect(metrics.fits).toBe(true);expect(metrics.aligned).toBe(true);
  expect(metrics.top).toHaveLength(4);expect(new Set(metrics.top).size).toBe(1);
  expect(Math.max(...metrics.wide)).toBeLessThan(104);expect(Math.min(...metrics.wide)).toBeGreaterThanOrEqual(44);
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  await page.screenshot({path:info.outputPath('wallet-'+lang+'-'+width+'.png')});
 }
 await summary.getByRole('button',{name:en?/Copy wallet address/:/Sao chép địa chỉ ví/}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).copied)).toBe(principal);
 expect(state.errors).toEqual([]);expect(state.signs).toBe(0);
});

for(const width of [375,1440])test('wallet layout and shared page widths stay consistent at '+width+'px',async({page},info)=>{
 await page.setViewportSize({width,height:1000});const f=await fixture(page);
 await expect(page.locator('.wallet-page').getByText('Fund USDC',{exact:true})).toHaveCount(0);await expect(page.locator('#wallet-swap-amount')).toHaveCount(0);
 await page.getByRole('button',{name:'Swap',exact:true}).click();await page.getByLabel('You swap',{exact:true}).fill('1');const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Swap',exact:true})).toBeFocused();
 const saved=f.records[0];f.records=Array.from({length:24},(_,i)=>({...saved,id:'wop_'+String(i+100).padStart(64,'0'),steps:saved.steps.map((step:any,index:number)=>({...step,state:index===0?'SIGNING':'PLANNED',...(index===0?{nonce:'0'}:{})}))}));await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await expect(page.locator('.wallet-activity')).toHaveCount(20);await page.locator('.wallet-history').getByRole('button',{name:'Next',exact:true}).click();await expect(page.locator('.wallet-activity')).toHaveCount(4);await page.locator('.wallet-history').getByRole('button',{name:'Previous',exact:true}).click();await expect(page.locator('.wallet-activity')).toHaveCount(20);
 const boxes=await page.locator('.wallet-workspace').evaluate(el=>{const a=el.querySelector('.wallet-summary')!.getBoundingClientRect(),b=el.querySelector('.wallet-history')!.getBoundingClientRect(),sc=el.querySelector('.wallet-activity-list')!;return{summary:{x:a.x,bottom:a.bottom,width:a.width},history:{x:b.x,y:b.y,width:b.width},scroll:sc.scrollHeight>sc.clientHeight};});expect(boxes.scroll).toBe(true);expect(boxes.history.y).toBeGreaterThanOrEqual(boxes.summary.bottom+16);expect(Math.abs(boxes.summary.x-boxes.history.x)).toBeLessThan(1);expect(Math.abs(boxes.summary.width-boxes.history.width)).toBeLessThan(1);
 const card=page.locator('.wallet-summary');await page.mouse.move(0,0);const before=await card.evaluate(el=>({bg:getComputedStyle(el).backgroundColor,border:getComputedStyle(el).borderColor}));await card.hover();await expect.poll(()=>card.evaluate(el=>({bg:getComputedStyle(el).backgroundColor,border:getComputedStyle(el).borderColor}))).toEqual(before);await expect.poll(()=>card.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
 const button=page.getByRole('button',{name:'Receive',exact:true});await button.hover();await expect.poll(()=>button.evaluate(el=>getComputedStyle(el).borderTopColor)).toBe('rgb(23, 87, 229)');await expect.poll(()=>button.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(241, 245, 252)');expect(await button.evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('1px');
 const walletBox=await page.locator('.wallet-page').boundingBox();await page.screenshot({path:info.outputPath('wallet-layout-'+width+'.png'),fullPage:true});
 for(const [url,selector] of [['/account','.account-page'],['/support','.support-page'],['/explore','.catalog-page']]){await page.goto(url);await expect(page.locator(selector)).toBeVisible();const box=await page.locator(selector).boundingBox();expect(Math.abs(box!.width-walletBox!.width)).toBeLessThan(1);expect(Math.abs(box!.x-walletBox!.x)).toBeLessThan(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);}
 expect(f.signs).toBe(0);expect(f.readies).toBe(0);expect(f.errors).toEqual([]);
});

for(const width of [375,1440])test('swap popup calculates output and renews expired fees without signing at '+width+'px',async({page},info)=>{
 await page.setViewportSize({width,height:900});const f=await fixture(page);f.quoteTtl=1800;
 await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.locator('output')).toHaveText('1');await expect(d).toContainText('0.00012 USDC');expect(f.quotes).toBe(1);
 f.feePerGas='2000000000';f.output='1100000';f.quoteTtl=60000;await expect(d.locator('output')).toHaveText('1.1',{timeout:6000});await expect(d).toContainText('0.00024 USDC');expect(f.quotes).toBe(2);expect(f.readies).toBe(0);expect(f.signs).toBe(0);await expect(d).not.toContainText(principal);expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);const actionBox=await d.getByRole('button',{name:'Approve exact amount',exact:true}).boundingBox();expect(actionBox!.y+actionBox!.height).toBeLessThanOrEqual(900);await d.screenshot({path:info.outputPath('swap-popup-'+width+'.png')});
 const review=d;await expect(review).toContainText('1.1');await expect(review).not.toContainText('Sender');await expect(review).not.toContainText('Receiving wallet');expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

test('swap popup ignores stale quotes and stops when closed or invalid',async({page})=>{
 const f=await fixture(page);f.quoteDelay=1600;await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await expect.poll(()=>f.quotes).toBe(1);f.quoteDelay=0;f.output='2200000';await d.getByLabel('You swap',{exact:true}).fill('2');await expect(d.locator('output')).toHaveText('2.2');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();await page.waitForTimeout(1000);await expect(d.locator('output')).toHaveText('2.2');await d.getByLabel('You swap',{exact:true}).fill('0.0000001');await expect(d.locator('output')).toHaveText('—');await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeDisabled();await page.waitForTimeout(900);expect(f.quotes).toBe(2);
 await d.getByLabel('You swap',{exact:true}).fill('3');await page.keyboard.press('Escape');await page.waitForTimeout(900);expect(f.quotes).toBe(2);expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

for(const circle of [true,false])test('DEX swap reviews the ArcSwap path and exact approval '+(circle?'email':'external'),async({page})=>{
 await page.setViewportSize({width:375,height:850});
 const f=await fixture(page,circle);f.dex=true;
 await page.getByRole('button',{name:'Swap',exact:true}).click();
 const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});
 await d.getByLabel('You swap',{exact:true}).fill('1');
 await expect(d.getByText('ArcSwap V2 · USDC → EURC')).toBeVisible();
 await expect(d.locator('a[href$="'+ARC_DEX_ROUTER+'"]')).toBeVisible();
 expect(f.signs).toBe(0);
 await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();
 await d.getByRole('button',{name:'Swap tokens',exact:true}).click();
 await expect(d.getByRole('heading',{name:'Swap complete',exact:true})).toBeVisible();
 expect(f.errors).toEqual([]);
});
test('DEX swap rejects a changed beneficiary before approval',async({page})=>{
 const f=await fixture(page);f.dex=true;f.wrongDexRecipient=true;
 await page.getByRole('button',{name:'Swap',exact:true}).click();
 const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});
 await d.getByLabel('You swap',{exact:true}).fill('1');
 await expect(d.getByRole('alert')).toBeVisible();
 await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toHaveCount(0);
 expect(f.starts).toBe(0);expect(f.signs).toBe(0);
});
test('swap quote failure needs an explicit retry and cannot sign stale output',async({page})=>{
 const f=await fixture(page);f.unavailable=true;await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.getByRole('alert')).toContainText('No route is available from Circle on Arc Testnet');await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeDisabled();await page.waitForTimeout(1200);expect(f.quotes).toBe(1);f.unavailable=false;await d.getByRole('button',{name:'Retry quote',exact:true}).click();await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.quotes).toBe(2);expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

test('swap popup changes token direction and respects token precision',async({page})=>{
 const f=await fixture(page);await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('Input token',{exact:true}).selectOption('EURC');await expect(d.getByLabel('Output token',{exact:true})).toHaveValue('USDC');await d.getByLabel('You swap',{exact:true}).fill('1');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.records[0].intent).toMatchObject({tokenIn:'EURC',tokenOut:'USDC',amount:'1'});
 await d.getByLabel('Input token',{exact:true}).selectOption('cirBTC');await d.getByLabel('You swap',{exact:true}).fill('0.00000001');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.records[0].quote.amount).toBe('1');await d.getByLabel('Output token',{exact:true}).selectOption('EURC');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.records[0].intent.tokenOut).toBe('EURC');await d.getByLabel('Slippage limit',{exact:true}).selectOption('50');await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toBeEnabled();expect(f.records[0].quote.slippageBps).toBe(50);expect(f.readies).toBe(0);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

test('swap expiry after approval refreshes inline and never repeats approval',async({page})=>{const f=await fixture(page);f.quoteTtl=2400;await page.getByRole('button',{name:'Swap',exact:true}).click();const d=page.getByRole('dialog',{name:'Swap tokens',exact:true});await d.getByLabel('You swap',{exact:true}).fill('1');await d.getByRole('button',{name:'Approve exact amount',exact:true}).click();await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeEnabled();const approved=f.records[0],quote=JSON.stringify(approved.quote);f.quoteTtl=60000;await expect.poll(()=>f.quotes,{timeout:6500}).toBe(2);await expect(d.getByRole('button',{name:'Swap tokens',exact:true})).toBeEnabled();await expect(d.getByRole('button',{name:'Approve exact amount',exact:true})).toHaveCount(0);expect(f.signs).toBe(1);expect(f.starts).toBe(1);expect(f.readies).toBe(1);expect(approved.steps[0].state).toBe('CONFIRMED');expect(JSON.stringify(approved.quote)).toBe(quote);await d.getByRole('button',{name:'Swap tokens',exact:true}).click();await expect(d.getByRole('heading',{name:'Swap complete'})).toBeVisible();expect(f.signs).toBe(2);expect(f.providerCalls[1].nonce).toBe('0x1');expect(f.errors).toEqual([]);});
for(const width of [375,1440])test('transfer automatically waits for receipts and shows success at '+width+'px',async({page},info)=>{await page.setViewportSize({width,height:900});const f=await fixture(page);f.pendingReceipts=2;const d=await openTransfer(page);await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d).toContainText('Waiting for transaction confirmation');await expect(d.getByRole('button',{name:'Close',exact:true})).toBeEnabled();await expect(d.getByRole('heading',{name:'USDC transfer complete'})).toBeVisible({timeout:15000});await expect(d).toContainText('0.000042 USDC');await expect(d).toContainText(recipient);expect(f.signs).toBe(1);expect(f.readies).toBe(1);expect(await d.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);await page.screenshot({path:info.outputPath('transfer-success-'+width+'.png'),fullPage:true});expect(f.errors).toEqual([]);});
test('reopening a submitted transfer resumes observation after quote expiry without another signature',async({page})=>{const f=await fixture(page);f.pendingReceipts=100;let d=await openTransfer(page);await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d).toContainText('Waiting for transaction confirmation');await d.getByRole('button',{name:'Close',exact:true}).click();const q=f.records[0].quote;q.requestedAt=Date.now()-70000;q.expiresAt=q.requestedAt+60000;f.pendingReceipts=0;await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await expect(d).toContainText('Transaction completion verified');expect(f.signs).toBe(1);expect(f.readies).toBe(1);});
test('Circle submission is observed until hash and receipt without replaying challenge creation',async({page})=>{const f=await fixture(page,true);f.pendingCircleHashes=2;f.pendingReceipts=1;const d=await openTransfer(page);await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d.getByRole('heading',{name:'USDC transfer complete'})).toBeVisible({timeout:15000});expect(f.signs).toBe(1);expect(f.writes.filter(p=>p.endsWith('/circle/challenge'))).toHaveLength(1);});
test('Circle email reauthentication stays in the transfer with real AuthContext and SDK',async({page},info)=>{const f=await fixture(page,'reauth');const d=await openTransfer(page);const email=d.getByLabel('Circle login email');await expect(email).toHaveValue('wallet@example.test');await expect(email).toHaveAttribute('readonly','');await page.setViewportSize({width:375,height:900});await page.screenshot({path:info.outputPath('transfer-inline-email.png'),fullPage:true});await d.getByRole('button',{name:'Send code',exact:true}).click();await expect(email).toHaveCount(0);await expect(d).toContainText(recipient);await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeEnabled();expect(f.otpRequests).toBe(1);expect(f.reauthRequests).toBe(1);expect(f.writes.filter(p=>p==='/api/circle/session'||p==='/api/circle/wallet/initialize')).toHaveLength(0);expect(f.signs).toBe(0);expect(await page.evaluate(()=>localStorage.getItem('groupdeal_token'))).toBe('wallet-ui-fixture');expect(f.errors).toEqual([]);});
test('foreign Circle reauthentication ACK cannot enable transfer signing',async({page})=>{const f=await fixture(page,'reauth');f.foreignReauth=true;const d=await openTransfer(page);await d.getByRole('button',{name:'Send code',exact:true}).click();await expect(d.getByRole('alert')).toContainText('Email verification is incomplete');await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeDisabled();expect(f.signs).toBe(0);});

for(const foreign of [false,true])test('Circle missing profile email reauthenticates a saved request '+(foreign?'and rejects a foreign ACK':'and resumes only its status read'),async({page},info)=>{
 const f=await fixture(page,'reauth',true);f.foreignReauth=foreign;let d=await openTransfer(page);await expect(d).toBeVisible();f.records[0].steps[0].state='SIGNING';f.records[0].steps[0].nonce='0';await d.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.wallet-activity')).toContainText('Result needs checking');await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});
 const email=d.getByLabel('Circle login email');await expect(email).toBeEditable();await expect(email).toHaveValue('');await expect(d.getByRole('button',{name:'Send code',exact:true})).toBeDisabled();await d.getByRole('button',{name:'Check result',exact:true}).click();await expect(d.getByRole('alert')).toContainText('Authenticate your Circle signing session');expect(f.writes.filter(p=>p.endsWith('/circle/status'))).toHaveLength(0);
 await email.fill('wallet@example.test');await page.setViewportSize({width:375,height:900});await page.screenshot({path:info.outputPath('missing-profile-email.png'),fullPage:true});await d.getByRole('button',{name:'Send code',exact:true}).click();
 if(foreign){await expect(d.locator('.wallet-inline-auth').getByRole('alert')).toContainText('Email verification is incomplete');await expect(d.getByRole('button',{name:'Resume the same signing request',exact:true})).toBeDisabled();expect(f.writes.filter(p=>p.endsWith('/circle/status'))).toHaveLength(0);}else{await expect(email).toHaveCount(0);await expect(d).toContainText('Circle challenge creation is unconfirmed');expect(f.writes.filter(p=>p.endsWith('/circle/status'))).toHaveLength(1);await expect(d.getByRole('button',{name:'Resume the same signing request',exact:true})).toBeEnabled();}
 expect(f.otpRequests).toBe(1);expect(f.reauthRequests).toBe(1);expect(f.signs).toBe(0);expect(f.readies).toBe(0);expect(f.writes.filter(p=>p.endsWith('/circle/challenge')||p==='/api/circle/session'||p==='/api/circle/wallet/initialize')).toHaveLength(0);expect(await page.evaluate(()=>localStorage.getItem('groupdeal_token'))).toBe('wallet-ui-fixture');expect(f.errors).toEqual([]);
 if(!foreign){await d.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});await expect(d.getByLabel('Circle login email')).toHaveValue('wallet@example.test');await d.getByRole('button',{name:'Check result',exact:true}).click();await d.getByRole('button',{name:'Send code',exact:true}).click();await expect(d.getByLabel('Circle login email')).toHaveCount(0);await expect(d).toContainText('Circle challenge creation is unconfirmed');expect(f.otpRequests).toBe(2);expect(f.reauthRequests).toBe(2);expect(f.signs).toBe(0);expect(f.writes.filter(p=>p.endsWith('/circle/status'))).toHaveLength(2);}else{expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('groupdeal_circle_login_email:')).length)).toBe(0);}
});

for(const code of ['WALLET_CIRCLE_STATUS_UNAVAILABLE','WALLET_SERVICE_UNAVAILABLE'])test('missing Circle challenge with '+code+' never claims an active observer',async({page})=>{const f=await fixture(page,true);let d=await openTransfer(page);await expect(d).toBeVisible();f.records[0].steps[0].state='SIGNING';f.records[0].steps[0].nonce='0';await d.getByRole('button',{name:'Close',exact:true}).click();await expect(page.locator('.wallet-activity')).toContainText('Result needs checking');await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});f.readFailureCode=code;await d.getByRole('button',{name:'Check result',exact:true}).click();await expect(d.getByRole('alert')).toContainText('unavailable');await expect(d).not.toContainText('updating automatically');await expect(d).not.toContainText('Waiting for transaction confirmation');await expect(d.getByRole('button',{name:'Check result',exact:true})).toBeEnabled();expect(f.signs).toBe(0);expect(f.readies).toBe(0);expect(f.writes.filter(p=>p.endsWith('/circle/challenge'))).toHaveLength(0);});

test('successful Circle login prefills its OTP email after a reload without a profile email claim',async({page})=>{
 const f=await fixture(page,'reauth',true,false);await page.getByRole('button',{name:'Sign in',exact:true}).first().click();const auth=page.getByRole('dialog',{name:'Log in to GroupDeal',exact:true});await auth.getByLabel('Email address',{exact:true}).fill('wallet@example.test');await auth.getByRole('button',{name:'Log in',exact:true}).click();await expect(auth).toHaveCount(0);await expect(page.locator('.wallet-balance')).toContainText('12.5');await page.reload();await page.getByRole('button',{name:'Transfers & swaps',exact:true}).click();const d=await openTransfer(page);await expect(d.getByLabel('Circle login email')).toHaveValue('wallet@example.test');await expect(d.getByRole('button',{name:'Send code',exact:true})).toBeEnabled();expect(f.otpRequests).toBe(1);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

test('Circle inline connection failure retries initialization before requesting any OTP',async({page})=>{
 const f=await fixture(page,'reauth');f.failDeviceOnce=true;const d=await openTransfer(page);await expect(d.getByRole('button',{name:'Send code',exact:true})).toBeDisabled();await expect(d.getByRole('button',{name:'Retry Circle connection',exact:true})).toBeVisible({timeout:20000});expect(f.otpRequests).toBe(0);await d.getByRole('button',{name:'Retry Circle connection',exact:true}).click();await expect(d.getByRole('button',{name:'Send code',exact:true})).toBeEnabled();expect(f.otpRequests).toBe(0);await d.getByRole('button',{name:'Send code',exact:true}).click();await expect(d.getByLabel('Circle login email')).toHaveCount(0);await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeEnabled();expect(f.otpRequests).toBe(1);expect(f.reauthRequests).toBe(1);expect(f.signs).toBe(0);
});

for(const mode of ['blank','ready'] as const)test('Circle '+mode+' OTP window releases the blocked login and retries the same code',async({page},info)=>{
 const f=await fixture(page,'reauth',true,false);f.otpWindowMode=mode;
 await page.getByRole('button',{name:'Sign in',exact:true}).first().click();const auth=page.getByRole('dialog',{name:'Log in to GroupDeal',exact:true});
 await auth.getByLabel('Email address',{exact:true}).fill('wallet@example.test');await expect(auth.getByRole('button',{name:'Log in',exact:true})).toBeEnabled();await page.clock.install();await auth.getByRole('button',{name:'Log in',exact:true}).click();await expect(page.locator('#sdkIframe')).toBeVisible();
 // A message from the application frame cannot stand in for the Circle frame.
 if(mode==='blank')await page.evaluate(()=>window.postMessage({onFrameReady:true},location.origin));
 else await expect(page.frameLocator('#sdkIframe').locator('script')).toHaveCount(1);
 await page.clock.fastForward(mode==='blank'?15_100:120_100);
 await expect(page.locator('#sdkIframe')).toHaveCount(0);await expect(auth.getByRole('button',{name:'Log in',exact:true})).toBeEnabled();
 await expect(auth.getByRole('alert')).toContainText(mode==='blank'?'window did not load':'timeout');expect(f.otpRequests).toBe(1);expect(f.signs).toBe(0);expect(f.reauthRequests).toBe(0);
 await page.screenshot({path:info.outputPath('otp-'+mode+'-recovered.png')});f.otpWindowMode='normal';await auth.getByRole('button',{name:'Log in',exact:true}).click();
 // Circle temporarily hides the app dialog. Wait for the accepted account and
 // actual dialog removal, rather than mistaking that handoff for completion.
 await expect(page.locator('.account-pill-btn')).toBeVisible();await expect(page.locator('.auth-dialog')).toHaveCount(0);
 expect(f.otpRequests).toBe(1);expect(f.writes.filter(p=>p==='/api/circle/session')).toHaveLength(1);expect(f.signs).toBe(0);expect(f.errors).toEqual([]);
});

test('saved Circle signing request resumes directly without granting READY again',async({page})=>{
 const f=await fixture(page,true);let dialog=await openTransfer(page);await expect(dialog).toBeVisible();const record=f.records[0];Object.assign(record.steps[0],{state:'SIGNING',nonce:'0'});record.revision=2;
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'View request',exact:true}).click();dialog=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});
 await dialog.getByRole('button',{name:'Resume the same signing request',exact:true}).click();await expect(dialog.getByRole('heading',{name:'USDC transfer complete'})).toBeVisible();
 expect(f.readies).toBe(0);expect(f.quotes).toBe(1);expect(f.signs).toBe(1);expect(f.writes.filter(p=>p.endsWith('/circle/resume'))).toHaveLength(1);expect(f.writes.filter(p=>p.endsWith('/circle/challenge'))).toHaveLength(0);expect(record.steps[0].nonce).toBe('0');expect(f.errors).toEqual([]);
});

test('Circle rejection shows a safe diagnostic and keeps the request without automatic retry',async({page})=>{const f=await fixture(page,true),d=await openTransfer(page),diagnosticId='22222222-2222-4222-8222-222222222222';let creates=0;await page.route('**/circle/challenge',route=>{creates++;return route.fulfill({status:409,json:{code:'WALLET_CIRCLE_REQUEST_REJECTED',diagnosticId}});});await d.getByRole('button',{name:'Send USDC',exact:true}).click();await expect(d.getByRole('alert')).toContainText('Diagnostic ID: '+diagnosticId);await expect(d.getByRole('button',{name:'Check result',exact:true})).toBeEnabled();await expect(d).not.toContainText('updates automatically');expect(creates).toBe(1);expect(f.signs).toBe(0);expect(f.quotes).toBe(1);expect(f.records[0].steps[0].nonce).toBe('0');expect(f.errors).toEqual([]);});

for(const outcome of ['complete','unknown'] as const)test('legacy Circle fee review '+outcome+' is explicit and keeps the saved transfer',async({page},info)=>{await page.setViewportSize({width:outcome==='complete'?1280:375,height:outcome==='complete'?1200:850});const f=await fixture(page,true);let d=await openTransfer(page);await expect(d.getByRole('button',{name:'Send USDC',exact:true})).toBeVisible();const record=f.records[0],before=JSON.stringify(record.quote);Object.assign(record.steps[0],{state:'SIGNING',nonce:'0',circleStatus:'REQUESTED',feeRepairAvailable:true});record.revision=2;await d.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'View request',exact:true}).click();d=page.getByRole('dialog',{name:'Review wallet transaction',exact:true});let repairs=0;await page.route('**/circle/repair',route=>{repairs++;expect(route.request().postDataJSON()).toEqual({userToken:'fixture-circle-user-token-123456789',revision:2,feeMode:'EIP1559'});record.steps[0].feeRepairAvailable=undefined;record.steps[0].feeRepairApplied=true;record.revision++;if(outcome==='unknown')return route.fulfill({status:503,json:{code:'WALLET_CIRCLE_RESULT_UNKNOWN'}});record.steps[0].challengeId='circle-challenge-ui-fixture';record.steps[0].circleStatus='ISSUED';return route.fulfill({json:record});});await d.getByRole('button',{name:'Check result',exact:true}).click();expect(repairs).toBe(0);await d.getByRole('button',{name:'Review Circle fees',exact:true}).click();await expect(d.getByRole('region',{name:'Review Circle fees'})).toContainText('Nonce: 0');await expect(d.getByRole('heading',{name:'Update Circle fees'})).toBeFocused();await expect(d).toContainText(recipient);expect(repairs).toBe(0);expect(f.signs).toBe(0);expect(await d.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);await d.screenshot({path:info.outputPath(outcome==='complete'?'legacy-circle-fee-review.png':'legacy-circle-fee-review-mobile.png')});await d.getByRole('button',{name:'Confirm fees and continue to Circle',exact:true}).click();if(outcome==='complete'){await expect(d.getByRole('heading',{name:'USDC transfer complete'})).toBeVisible();expect(f.signs).toBe(1);}else{await expect(d.getByRole('alert')).toContainText('unknown');await expect(d.getByRole('button',{name:'Resume the same signing request',exact:true})).toBeEnabled();expect(f.signs).toBe(0);}expect(repairs).toBe(1);expect(f.readies).toBe(0);expect(f.quotes).toBe(1);expect(JSON.stringify(record.quote)).toBe(before);expect(f.errors).toEqual([]);});

for(const language of ['en','vi'] as const)test('wallet field errors and review keyboard focus in '+language,async({page},info)=>{
 await page.setViewportSize({width:375,height:900});const f=await fixture(page,false,false,true,language),en=language==='en';
 const send=page.getByRole('button',{name:en?'Send':'Gửi',exact:true});await send.click();
 const d=page.getByRole('dialog',{name:en?'Send USDC':'Gửi USDC',exact:true}),address=d.locator('#wallet-send-recipient'),amount=d.locator('#wallet-send-amount'),submit=d.getByRole('button',{name:en?'Review transfer':'Kiểm tra giao dịch',exact:true});
 await submit.click();await expect(address).toBeFocused();await expect(address).toHaveAttribute('aria-invalid','true');await expect(amount).toHaveAttribute('aria-invalid','true');await expect(d.getByRole('alert')).toHaveCount(2);expect(f.quotes).toBe(0);
 await address.fill(principal);await amount.fill('1.0000001');await submit.click();await expect(address).toBeFocused();await expect(address).toHaveAccessibleDescription(en?'Choose an address other than the sending wallet.':'Chọn địa chỉ khác với ví đang gửi.');
 await address.fill(ethers.ZeroAddress);await submit.click();await expect(address).toHaveAccessibleDescription(en?'Enter a valid EVM wallet address other than the zero address.':'Nhập địa chỉ ví EVM hợp lệ, khác địa chỉ 0.');
 await address.fill(recipient);await submit.click();await expect(amount).toBeFocused();await expect(amount).toHaveAccessibleDescription(/6/);expect(f.quotes).toBe(0);
 await amount.fill('1.25');await page.keyboard.press('Escape');await expect(send).toBeFocused();await page.keyboard.press('Enter');await expect(amount).toHaveValue('1.25');await expect(address).toHaveValue(recipient);
 await submit.click();const review=page.getByRole('dialog',{name:en?'Review wallet transaction':'Kiểm tra giao dịch ví',exact:true});await expect(review).toContainText(recipient);await expect(review).toContainText('1.25 USDC');expect(f.starts).toBe(0);expect(f.readies).toBe(0);expect(f.signs).toBe(0);
 for(let i=0;i<16;i++){await page.keyboard.press('Tab');expect(await review.evaluate(e=>e.contains(document.activeElement))).toBe(true);}
 await page.keyboard.press('Escape');await expect(send).toBeFocused();await page.keyboard.press('Enter');await expect(amount).toHaveValue('1.25');await expect(address).toHaveValue(recipient);
 await page.screenshot({path:info.outputPath('send-draft-'+language+'.png'),fullPage:true});expect(f.errors).toEqual([]);
});
for(const language of ['en','vi'] as const)test('wallet amount error and 200 percent text reflow in '+language,async({page},info)=>{
 await page.setViewportSize({width:375,height:900});const f=await fixture(page,false,false,true,language),en=language==='en';await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 await page.getByRole('button',{name:en?'Swap':'Hoán đổi',exact:true}).click();const d=page.getByRole('dialog',{name:en?'Swap tokens':'Hoán đổi',exact:true}),amount=d.locator('#wallet-swap-amount');await amount.fill('1.0000001');await expect(amount).toHaveAttribute('aria-invalid','true');await expect(amount).toHaveAccessibleDescription(/6/);expect(f.quotes).toBe(0);
 await expect(d.getByRole('alert')).toBeVisible();expect(await d.getByRole('heading',{level:2}).evaluate(e=>{const s=getComputedStyle(e);return e.getBoundingClientRect().height<=parseFloat(s.fontSize)*4.5;})).toBe(true);expect(await d.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.screenshot({path:info.outputPath('swap-text-zoom-'+language+'.png'),fullPage:true});await amount.fill('1');await expect(amount).toHaveAttribute('aria-invalid','false');await expect(d.getByRole('button',{name:en?'Approve exact amount':'Cấp quyền',exact:true})).toBeEnabled();
 expect(f.starts).toBe(0);expect(f.signs).toBe(0);await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:en?'Swap':'Hoán đổi',exact:true})).toBeFocused();expect(f.errors).toEqual([]);
});
