import {categoryId,categoryLabel} from '../../../shared/marketplace.mjs';
import crypto from "node:crypto";
import {z} from "zod";
import {config} from "../config";
import {CampaignRecord} from "../db/store";
import {accessiblePublicCampaignRecord, publicWidgetDto} from "./publicCampaign";
import {store} from '../db/store';
import type {PublicProjectionState} from '../db/rowPersistence';
import {campaignDto} from './campaignDto';
import {normalizeCatalogText, catalogPriceUnits} from '../../../shared/catalogQuery.mjs';

const price=z.string().max(85).refine(v=>catalogPriceUnits(v)!==null);
const querySchema=z.object({limit:z.string().regex(/^(?:[1-9]\d?|100)$/).optional(),cursor:z.string().max(512).optional(),status:z.enum(["PUBLISHED","ACTIVE","FINALIZED","CANCELLED"]).optional(),metric:z.enum(["BUYER_COUNT","UNITS_COUNT"]).optional(),sort:z.enum(["newest","oldest","ending","price-asc","price-desc"]).optional(),q:z.string().max(120).regex(/^[^\u0000-\u001f\u007f]*$/).optional(),category:z.string().max(80).regex(/^[^\u0000-\u001f\u007f]*$/).optional(),purchasable:z.enum(['1','0']).optional(),minPrice:price.optional(),maxPrice:price.optional()}).strict();

export function pagePublicCampaigns(records:CampaignRecord[],query:unknown,sellerId?:string,state:PublicProjectionState=store.readPublicProjectionState(sellerId===undefined?{}:{sellerId},config.arcChainId,config.hubAddress)){
  const parsed=querySchema.safeParse(query);if(!parsed.success)throw new Error("VALIDATION");
  const options=parsed.data,limit=Number(options.limit??20),sort=options.sort??"newest";
  const min=options.minPrice===undefined?null:catalogPriceUnits(options.minPrice),max=options.maxPrice===undefined?null:catalogPriceUnits(options.maxPrice);
  if(min!==null&&max!==null&&min>max)throw new Error('VALIDATION');
  const q=normalizeCatalogText(options.q??''),category=normalizeCatalogText(categoryId(options.category??''));
  const baseScope=[config.arcChainId,config.hubAddress.toLowerCase(),sort,options.status??null,options.metric??null];
  // Preserve issued scopes when these new, optional filters are absent.
  if(q||category)baseScope.push('CATALOG_FILTERS',q||null,category||null);
  if(options.purchasable!==undefined||min!==null||max!==null)baseScope.push('PRICE_AVAILABILITY',options.purchasable??null,min?.toString()??null,max?.toString()??null);
  const scope=crypto.createHash("sha256").update(JSON.stringify(sellerId===undefined?baseScope:[...baseScope,"SELLER",sellerId])).digest("hex");
  const extended=!['newest','oldest'].includes(sort);
  let boundary:{key:bigint;id:string}|undefined;
  if(options.cursor){
    try {
      if(!/^[A-Za-z0-9_-]+$/.test(options.cursor))throw new Error();
      const bytes=Buffer.from(options.cursor,"base64url");if(bytes.toString("base64url")!==options.cursor)throw new Error();
      const decoded=JSON.parse(bytes.toString("utf8"));
      if(!Array.isArray(decoded)||decoded.length!==4||decoded[0]!== (extended?2:1)||decoded[1]!==scope||typeof decoded[3]!=="string"||!/^[A-Za-z0-9_-]{1,160}$/.test(decoded[3]))throw new Error();
      if(extended?(typeof decoded[2]!=='string'||!/^(0|[1-9]\d{0,77})$/.test(decoded[2])||BigInt(decoded[2])>=2n**256n):(!Number.isSafeInteger(decoded[2])||decoded[2]<0))throw new Error();
      boundary={key:BigInt(decoded[2]),id:decoded[3]};
    }catch{throw new Error("VALIDATION");}
  }
  const publicRecords=records.map(c=>state.campaigns[c.id]).filter(c=>!!c&&c.visibility==="PUBLIC"&&accessiblePublicCampaignRecord(c,state.products));
  const cards=new Map<string,ReturnType<typeof publicWidgetDto>>();
  const card=(c:CampaignRecord)=>{let v=cards.get(c.id);if(!v){v=publicWidgetDto(c,state);cards.set(c.id,v);}return v;};
  const categories=new Map<string,{value:string;label:string;campaignCount:number}>();
  for(const c of publicRecords){
    if(typeof c.category!=='string'||c.category.length>80)throw new Error('PROJECTION_UNAVAILABLE');
    const key=normalizeCatalogText(categoryId(c.category)),previous=categories.get(key),label=previous?.label??c.category.trim();
    if(key)categories.set(key,{value:categoryId(c.category),label:categoryId(c.category),campaignCount:(previous?.campaignCount??0)+1});
  }
  const eligible=publicRecords.filter(c=>{
    if(options.status&&c.status!==options.status||options.metric&&c.metric!==options.metric||category&&normalizeCatalogText(categoryId(c.category))!==category)return false;
    if(options.purchasable==='1'&&card(c).purchaseHeld)return false;
    if(min!==null&&BigInt(card(c).currentPriceBaseUnits)<min||max!==null&&BigInt(card(c).currentPriceBaseUnits)>max)return false;
    if(!q)return true;
    const product=campaignDto(c,state).product;
    const text=normalizeCatalogText([c.title,c.description,c.category,categoryId(c.category),categoryLabel(c.category,'vi'),categoryLabel(c.category,'en'),product?.title,product?.vendor,product?.license?.edition].filter(v=>typeof v==='string').join(' '));
    return q.split(' ').every(term=>text.includes(term));
  });
  const key=(c:CampaignRecord)=>sort.startsWith('price-')?BigInt(card(c).currentPriceBaseUnits):BigInt(sort==='ending'?c.endTime:c.startTime);
  const compare=(a:{key:bigint;id:string},b:{key:bigint;id:string})=>((a.key<b.key?-1:a.key>b.key?1:0)||(a.id<b.id?-1:a.id>b.id?1:0))*(sort==='newest'||sort==='price-desc'?-1:1);
  eligible.sort((a,b)=>compare({key:key(a),id:a.id},{key:key(b),id:b.id}));
  const filtered=boundary?eligible.filter(c=>compare({key:key(c),id:c.id},boundary!)>0):eligible;
  const selected=filtered.slice(0,limit),last=selected.at(-1),hasMore=filtered.length>limit;
  const nextCursor=hasMore&&last?Buffer.from(JSON.stringify([extended?2:1,scope,extended?key(last).toString():last.startTime,last.id])).toString("base64url"):null;
  return {selected,matching:eligible,categories:[...categories.values()].sort((a,b)=>a.value<b.value?-1:a.value>b.value?1:0),filters:{q:(options.q??'').trim(),category:(options.category??'').trim(),status:options.status??null,metric:options.metric??null,sort,purchasable:options.purchasable??'0',minPrice:options.minPrice??null,maxPrice:options.maxPrice??null},pagination:{limit,sort,nextCursor,hasMore}};
}
