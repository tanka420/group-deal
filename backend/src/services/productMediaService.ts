import {createHash} from 'node:crypto';
import {store} from '../db/store';
import {SessionService,SessionError,SessionProof} from './sessionService';
import {assertNewBusinessAction} from '../domain/accountAccess';
import {inspectProductImage,productImageId,ProductImage} from '../domain/productMedia';
import {config} from '../config';

export function publicProductImageUrl(id:string){
 const origin=new URL(config.publicAppUrl);if(origin.protocol!=='https:')throw Error('MEDIA_UNAVAILABLE');
 return origin.origin+'/api/product-images/'+id;
}
export function uploadProductImage(proof:SessionProof,bytes:Buffer){
 const mimeType=inspectProductImage(bytes),sha256=createHash('sha256').update(bytes).digest('hex'),id=productImageId(proof.account.id,sha256);
 return store.mutateProduct({actorId:proof.account.id,sessionKey:proof.key,mediaKey:id},state=>{
  const user=SessionService.assertCommitted(proof,state.auth);if(!user.roles.includes('seller')||proof.record.realm==='ADMIN')throw new SessionError('SELLER_ROLE_REQUIRED',403);assertNewBusinessAction(user,'SELLER');
  const response={id,sha256,mimeType,byteLength:bytes.length,url:publicProductImageUrl(id)};
  if(state.image){if(state.image.sellerId!==user.id||state.image.sha256!==sha256||state.image.byteLength!==bytes.length||state.image.mimeType!==mimeType||state.image.dataBase64!==bytes.toString('base64'))throw Error('MEDIA_UNAVAILABLE');return {result:response,writes:[],audit:[],mediaReplay:true};}
  const sellerLimit=Number(process.env.PRODUCT_MEDIA_SELLER_QUOTA_BYTES||12*1024*1024),globalLimit=Number(process.env.PRODUCT_MEDIA_GLOBAL_QUOTA_BYTES||32*1024*1024);
  if(!state.imageQuota||state.imageQuota.sellerBytes+bytes.length>sellerLimit||state.imageQuota.totalBytes+bytes.length>globalLimit)throw Error('MEDIA_QUOTA_EXCEEDED');
  const value:ProductImage={id,sellerId:user.id,sha256,mimeType,byteLength:bytes.length,dataBase64:bytes.toString('base64'),createdAt:Date.now()};
  return {result:response,writes:[{kind:'INSERT',collection:'productImages',key:id,value}],audit:[{role:'seller',action:'PRODUCT_IMAGE_UPLOADED',details:{imageId:id,sha256,byteLength:bytes.length,mimeType}}]};
 });
}
export function readPublicProductImage(id:string){
 if(!/^img_[a-f0-9]{64}$/.test(id))return null;
 const image=store.readProductImage(id);if(!image)return null;
 const bytes=Buffer.from(image.dataBase64,'base64');
 // SHA-256 + seller-scoped ID verification guarantees exact integrity without repeating synchronous PNG CRC32 on every GET.
 if(bytes.length!==image.byteLength||createHash('sha256').update(bytes).digest('hex')!==image.sha256||productImageId(image.sellerId,image.sha256)!==id||!['image/png','image/jpeg'].includes(image.mimeType))throw Error('MEDIA_UNAVAILABLE');
 return {bytes,mimeType:image.mimeType,sha256:image.sha256};
}

/** Remove unreferenced product images older than minAgeMs (default 24h) to keep media quota healthy. */
export function gcUnreferencedProductImages(minAgeMs=86_400_000):number{
 const cutoff=Date.now()-minAgeMs;
 return store.transaction(()=>{
  const images=store.db.productImages;
  if(!images)return 0;
  const referenced=new Set<string>();
  const scan=(url:unknown)=>{if(typeof url==='string'){const m=url.match(/\/api\/product-images\/(img_[a-f0-9]{64})(?:$|[?#])/);if(m)referenced.add(m[1]);}};
  for(const v of Object.values(store.db.productVersions)){scan(v.thumbnailUrl);if(Array.isArray(v.media))for(const item of v.media)scan(item?.url);}
  for(const c of Object.values(store.db.campaigns)){scan(c.thumbnailUrl);scan((c.productSnapshot as any)?.thumbnailUrl);const snapMedia=(c.productSnapshot as any)?.media;if(Array.isArray(snapMedia))for(const item of snapMedia)scan(item?.url);}
  let removed=0;
  for(const [id,img] of Object.entries(images)){
   if(!referenced.has(id)&&img.createdAt<cutoff){delete images[id];removed++;}
  }
  return removed;
 });
}
