import {WalletFlowError,parseWalletSwapQuote,swapServiceRequest,type WalletIntent} from '../domain/walletQuote';

/** Circle Swap Kit's permissionless quote endpoint.
 * The response is an unsigned user transaction plus the route service signature.
 * No key or user-controlled-wallet credentials are sent to this endpoint. */
export class WalletSwapService {
 constructor(private readonly request:typeof fetch=fetch){}
 async quote(intent:Extract<WalletIntent,{kind:'SWAP'}>,principal:string){
  const body=swapServiceRequest(intent,principal),startedAt=Date.now();
  try{
   const response=await this.request('https://api.circle.com/v1/stablecoinKits/swap',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000),redirect:'error'});
   if(response.status===429){await response.body?.cancel();throw new WalletFlowError('WALLET_QUOTE_RATE_LIMITED',429);}
   if(!response.ok&&response.status!==404){await response.body?.cancel();throw new WalletFlowError('WALLET_SWAP_PROVIDER_UNAVAILABLE',503);}
   const reader=response.body?.getReader();if(!reader)throw Error();const chunks:Uint8Array[]=[];let size=0;try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>262144)throw Error();chunks.push(r.value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   if(Date.now()-startedAt>20000)throw Error();
   const payload=JSON.parse(Buffer.concat(chunks.map(c=>Buffer.from(c))).toString('utf8'));
   if(!response.ok){
    if(payload?.code===331001)throw new WalletFlowError('WALLET_SWAP_ROUTE_UNAVAILABLE',409);
    throw new WalletFlowError('WALLET_SWAP_PROVIDER_UNAVAILABLE',503);
   }
   return parseWalletSwapQuote(payload,intent,principal,Date.now());
  }catch(e){if(e instanceof WalletFlowError)throw e;throw new WalletFlowError('WALLET_SWAP_PROVIDER_UNAVAILABLE',503);}
 }
}
export const walletSwapService=new WalletSwapService();
