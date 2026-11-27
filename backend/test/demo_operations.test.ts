import assert from 'node:assert/strict';
import express from 'express';
import {config} from '../src/config';
import {store} from '../src/db/store';
import {SessionService} from '../src/services/sessionService';
import {ProductService} from '../src/services/productService';
import {demoOperationsRouter} from '../src/routes/demoOperationsRoutes';
import {operatorRouter} from '../src/routes/operatorRoutes';
import {canReviewDemoRights} from '../src/domain/demoOperations';
import {categoryId,dealSlug,campaignRouteId} from '../../shared/marketplace.mjs';

async function run(){
 assert.equal(categoryId('đÀO TẠO'),'education');
 assert.equal(dealSlug('draft_fixture','[Demo] Đào tạo AI'),'dao-tao-ai--draft_fixture');
 assert.equal(campaignRouteId('dao-tao-ai--draft_fixture'),'draft_fixture');
 assert.equal(campaignRouteId('draft_fixture'),'draft_fixture');
 assert.ok(store.isIsolated);
 Object.assign(config,{arcChainId:5042002,publicAppUrl:'https://testnet.groupdeal.tech'});
 process.env.TESTNET_DEMO_REVIEWER_EMAILS='reviewer@example.test';
 const initial=store.snapshot();
 store.transaction(()=>{
  for(const id of ['seller','reviewer','other'])store.db.users[id]={id,email:id+'@example.test',emailVerified:true,loginMethod:'CIRCLE_EMAIL',roles:id==='seller'?['seller']:['buyer'],activeWallet:null,createdAt:Date.now()};
 });
 const input={title:'Review fixture',description:'Fixture product',category:'software',vendor:'Fixture',thumbnailUrl:'https://example.test/cover.png',media:[],requirements:[],supportPolicy:'Demo policy',license:{edition:'Demo',seatsPerUnit:1,usageScope:'PERSONAL',durationDays:null,activationWindowDays:30,regions:['Worldwide'],transferable:false,supportDays:30,usageTerms:'Demo terms'}};
 const product=ProductService.createVersion('seller',input);
 const rights=ProductService.submitRights('seller',product.version.id,{declaration:'AUTHORIZED_RESELLER',declarationText:'Distribution permission fixture',evidenceRefs:['https://example.test/evidence']});
 const token=SessionService.issue(store.db.users.reviewer),other=SessionService.issue(store.db.users.other);
 const app=express();app.use(express.json());app.use('/api/demo-operations',demoOperationsRouter);app.use('/api/operator',operatorRouter);
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+(server.address() as any).port;
 const request=(path:string,bearer=token,body?:unknown)=>fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 try{
  assert.equal((await request('/api/demo-operations/rights',other)).status,403);
  const listing=await request('/api/demo-operations/rights');assert.equal(listing.status,200);assert.equal((await listing.json() as any).rights[0].id,rights.id);
  assert.equal((await request('/api/operator/permissions')).status,403);
  const decision={decision:'APPROVED',reason:'Verified fixture permission',validUntil:Math.floor(Date.now()/1000)+86400};
  assert.equal((await request('/api/demo-operations/rights/'+rights.id+'/review',token,{...decision,walletAddress:'unexpected'})).status,400);
  assert.equal((await request('/api/demo-operations/rights/'+rights.id+'/review',token,decision)).status,200);
  assert.equal((await request('/api/demo-operations/rights/'+rights.id+'/review',token,decision)).status,409);
  assert.equal(store.db.rights[rights.id].decisions[0].actorId,'reviewer');
  assert.deepEqual(store.db.users.reviewer.roles,['buyer']);
  store.transaction(()=>{store.db.users.reviewer.emailVerified=false;});
  assert.equal((await request('/api/demo-operations/rights')).status,403);
  assert.equal(canReviewDemoRights({...store.db.users.other,email:'reviewer@example.test',loginMethod:'EVM_WALLET'}),false);
  Object.assign(config,{arcChainId:5042});assert.equal(canReviewDemoRights({...store.db.users.other,email:'reviewer@example.test'}),false);
  console.log('PASS demo operations authorization, review, audit and revocation');
 }finally{server.close();store.replace(initial);}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
