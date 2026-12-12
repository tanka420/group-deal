'use strict';
const path=require('node:path'),{observeBackup}=require('./hosted_backup.cjs'),{observeOffhost}=require('./hosted_offhost_backup.cjs');
const defaultEndpoint='https://groupdeal.tech/api/health';
const allowedEndpoints=new Set(['https://groupdeal.tech/api/health','https://testnet.groupdeal.tech/api/health']);
const deployment={chainId:5042002,protocolVersion:1,hub:'0x2a7aecd1ce90f1284eb060488c8ddef4b1be0574',usdc:'0x3600000000000000000000000000000000000000'};
/** Only public liveness fields (and optional public catalog read probe) are inspected. Provider bodies and errors never enter output. */
async function observe(fetchRequest=globalThis.fetch,test404=false,backupStateFile=null,offhostStateFile=null,options={}){
 const endpoint=options.endpoint||defaultEndpoint;
 if(!allowedEndpoints.has(endpoint))throw Error('PROBE_ENDPOINT_INVALID');
 const origin=new URL(endpoint).origin;
 const started=Date.now();let code='HTTP_REQUEST_UNAVAILABLE',httpStatus=null,catalog=null;
 try{
  const response=await fetchRequest(test404?origin+'/api/__groupdeal_alert_probe__':endpoint,{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
  httpStatus=response.status;
  if(httpStatus!==200)code='HTTP_STATUS_UNEXPECTED';
  else{
   const body=await response.json();
   if(body.chainId!==deployment.chainId||body.protocolVersion!==deployment.protocolVersion||body.hubAddress?.toLowerCase()!==deployment.hub||body.usdcAddress?.toLowerCase()!==deployment.usdc)code='DEPLOYMENT_MISMATCH';
   else if(body.status!=='OK'||body.scope!=='PROCESS_LIVENESS_ONLY'||body.financialAccountingVerified!==false)code='LIVENESS_CONTRACT_INVALID';
   else code='LIVENESS_OBSERVED';
  }
 }catch{ /* Do not expose a URL, response body, exception or credential. */ }
 if(options.catalogCheck&&code==='LIVENESS_OBSERVED'){
  try{
   const catRes=await fetchRequest(origin+'/api/v1/catalog?limit=1',{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
   if(catRes.status!==200){catalog={status:'ATTENTION',httpStatus:catRes.status};code='CATALOG_CHECK_FAILED';}
   else{
    const catBody=await catRes.json();
    if(catBody.version==='1.0'&&catBody.chainId===deployment.chainId&&catBody.hubAddress?.toLowerCase()===deployment.hub&&Array.isArray(catBody.campaigns))catalog={status:'UP',httpStatus:200,campaignCount:catBody.summary?.campaignCount??catBody.campaigns.length};
    else{catalog={status:'ATTENTION',httpStatus:200};code='CATALOG_CHECK_FAILED';}
   }
  }catch{catalog={status:'ATTENTION',httpStatus:null};code='CATALOG_CHECK_FAILED';}
 }
 const backup=backupStateFile===null?null:observeBackup(backupStateFile),offhost=offhostStateFile===null?null:observeOffhost(offhostStateFile);
 return{schemaVersion:1,observedAt:new Date().toISOString(),scope:offhost?'HOSTED_PUBLIC_LIVENESS_BACKUP_AND_OFFHOST_FRESHNESS':backup?'HOSTED_PUBLIC_LIVENESS_AND_BACKUP_FRESHNESS':'HOSTED_PUBLIC_LIVENESS',endpoint,status:code==='LIVENESS_OBSERVED'&&(!backup||backup.status==='UP')&&(!offhost||offhost.status==='UP')?'UP':'ATTENTION',code:code==='LIVENESS_OBSERVED'&&backup?.status==='ATTENTION'?backup.code:code==='LIVENESS_OBSERVED'&&offhost?.status==='ATTENTION'?offhost.code:code,httpStatus,...(catalog?{catalog}:{}),backup,offhost,durationMs:Date.now()-started,test404,financialAccountingVerified:false,credentialsRead:false,emailSent:false};
}
async function main(){
 const args=process.argv.slice(2);let test404=false,backupStateFile=null,offhostStateFile=null,endpoint=defaultEndpoint,catalogCheck=false;
 for(let i=0;i<args.length;i++){
  if(args[i]==='--test-404'&&!test404)test404=true;
  else if(args[i]==='--catalog-check'&&!catalogCheck)catalogCheck=true;
  else if(args[i]==='--endpoint'&&typeof args[i+1]==='string'&&allowedEndpoints.has(args[i+1]))endpoint=args[++i];
  else if(args[i]==='--backup-state-file'&&backupStateFile===null&&typeof args[i+1]==='string'&&path.isAbsolute(args[i+1])&&path.basename(args[i+1])==='LATEST.json')backupStateFile=args[++i];
  else if(args[i]==='--offhost-state-file'&&offhostStateFile===null&&typeof args[i+1]==='string'&&path.isAbsolute(args[i+1])&&path.basename(args[i+1])==='LATEST.json')offhostStateFile=args[++i];
  else{console.error(JSON.stringify({code:'PROBE_ARGUMENTS_INVALID'}));process.exitCode=2;return;}
 }
 const result=await observe(globalThis.fetch,test404,backupStateFile,offhostStateFile,{endpoint,catalogCheck});console.log(JSON.stringify(result));if(result.status!=='UP')process.exitCode=1;
}
if(require.main===module)void main();module.exports={observe};
