const path=require('node:path'),{spawnSync}=require('node:child_process');
const {localCheckEnvironment}=require('./local_check_runtime.cjs');
const root=path.resolve(__dirname,'..');
const result=spawnSync(process.execPath,[path.join(root,'backend/node_modules/tsx/dist/cli.mjs'),path.join(root,'backend/test/demo_operations.test.ts')],{cwd:path.join(root,'backend'),env:localCheckEnvironment(root),stdio:'inherit',windowsHide:true,timeout:180000});
if(result.status!==0||result.signal||result.error)process.exitCode=1;
