import {Router} from 'express';
import {authMiddleware,AuthenticatedRequest} from '../middleware/auth';
import {store} from '../db/store';
import {SessionService,SessionError} from '../services/sessionService';
import {canReviewDemoRights} from '../domain/demoOperations';
import {ProductService} from '../services/productService';
import {rightsInventory,reviewedProductInventory} from '../domain/product';
import {ZodError} from 'zod';

export const demoOperationsRouter=Router();
demoOperationsRouter.use((_req,res,next)=>{res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});next();});
demoOperationsRouter.use(authMiddleware);
demoOperationsRouter.use((req:AuthenticatedRequest,res,next)=>{
 try {
  const user=SessionService.assertCommitted(req.sessionProof!,store.readAuthState(req.user!.userId,req.sessionProof!.key));
  if(req.sessionProof!.record.realm==='ADMIN'||!canReviewDemoRights(user,req.sessionProof!.record))throw new SessionError('DEMO_OPERATIONS_FORBIDDEN',403);
  if(Object.keys(req.query).length)throw new SessionError('DEMO_OPERATIONS_INVALID_INPUT',400);
  next();
 }catch(error){res.status(error instanceof SessionError?error.status:503).json({error:error instanceof SessionError?error.code:'DEMO_OPERATIONS_UNAVAILABLE'});}
});
demoOperationsRouter.get('/rights',(req:AuthenticatedRequest,res)=>{
 try {
  const state=store.readProductInventoryState(req.user!.userId,req.sessionProof!.key,true);
  const user=SessionService.assertCommitted(req.sessionProof!,state.auth);
  if(!canReviewDemoRights(user,req.sessionProof!.record))throw new SessionError('DEMO_OPERATIONS_FORBIDDEN',403);
  res.json({scope:'TESTNET_EMAIL_OPERATIONS',rights:state.rights.map(row=>({...rightsInventory(row.rights),product:row.version&&row.license?reviewedProductInventory(row.version,row.license):null}))});
 }catch(error){res.status(error instanceof SessionError?error.status:503).json({error:'DEMO_OPERATIONS_UNAVAILABLE'});}
});
demoOperationsRouter.post('/rights/:id/review',(req:AuthenticatedRequest,res)=>{
 try {res.json({rights:ProductService.reviewRights(req.user!.userId,req.params.id,req.body,{proof:req.sessionProof!,demoOperations:true})});}
 catch(error){const message=error instanceof Error?error.message:'';res.status(error instanceof SessionError?error.status:error instanceof ZodError||message.startsWith('VALIDATION')?400:message.startsWith('FORBIDDEN')?403:message.startsWith('NOT_FOUND')?404:message.startsWith('CONFLICT')?409:503).json({error:'DEMO_REVIEW_FAILED'});}
});
