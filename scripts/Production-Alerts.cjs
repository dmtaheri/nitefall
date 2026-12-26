'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process');
const C=require(fs.existsSync(path.join(__dirname,'production-alerts.js'))?'./production-alerts.js':'../production-alerts.js'); // installed stable runner copies the shared module beside this file
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const root=path.join(process.env.LOCALAPPDATA||'','Nitefall-Production'),dir=path.join(root,'Alerts');
function validateAudit(raw,exit){
 if(!raw||raw.error||raw.auditReportVersion!==2||!raw.metadata?.vulnerabilities)throw Error('Invalid audit');
 const v=raw.metadata.vulnerabilities,keys=['info','low','moderate','high','critical'];if(!keys.every(k=>Number.isSafeInteger(v[k])&&v[k]>=0&&v[k]<=100000)||v.total!==keys.reduce((sum,k)=>sum+v[k],0)||exit!==(v.total?1:0))throw Error('Invalid audit');
 return {critical:v.critical,high:v.high,total:v.total};
}
function npmAudit(project,npm){
 const keep=new Set('PATH SYSTEMROOT WINDIR COMSPEC PATHEXT HOME USERPROFILE LOCALAPPDATA APPDATA TEMP TMP LANG TZ USERNAME USERDOMAIN OS SYSTEMDRIVE PROGRAMFILES PROGRAMFILES(X86) PROGRAMDATA'.split(' '));
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>keep.has(k.toUpperCase())));
 return new Promise((resolve,reject)=>execFile(process.execPath,[npm,'audit','--json','--omit=dev','--package-lock-only','--ignore-scripts','--audit-level=info','--fetch-retries=1','--fetch-timeout=30000','--no-update-notifier'],{cwd:project,env,timeout:120000,maxBuffer:4*1024*1024,windowsHide:true,encoding:'utf8'},(err,out)=>{
  try{if(err&&err.code!==1)throw Error('Audit failed');resolve(validateAudit(JSON.parse(out),err?1:0))}catch{reject(Error('Audit failed'))}
 }));
}
async function audit(){
 const dep=path.join(root,'Deployment');C.safeDir(dep);
 const current=()=>C.validRelease(C.json(path.join(dep,'state.json')));
 const active=current();if(!active)throw Error('No confirmed production release');
 const file=path.join(dir,'audit.json');let prior;try{prior=C.json(file)}catch{}
 if(prior?.sha===active.sha&&prior.status==='success'&&Date.now()-Date.parse(prior.time)<24*3600000)return;
 try{
  const base=active.kind==='release'?path.join(root,'Releases'):path.join(os.homedir(),'Documents','Nitefall');
  C.safeDir(base);const project=path.join(base,active.kind==='release'?active.sha:'Nitefall-Production');C.safeDir(project);
  const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  const result=await npmAudit(project,npm);
  if(current()?.sha!==active.sha)return;
  C.atomic(file,{version:1,sha:active.sha,status:'success',time:new Date().toISOString(),...result});
 }catch{if(current()?.sha===active.sha)C.atomic(file,{version:1,sha:active.sha,status:'failed',time:new Date().toISOString()});throw Error('Production dependency scan failed')}
}
async function monitor(){
 const file=path.join(dir,'status.json'),now=Date.now();const s=C.loadState(file,now);
 const url=C.webhookUrl(process.env.NITEFALL_ALERT_WEBHOOK);delete process.env.NITEFALL_ALERT_WEBHOOK;
 const sample=await C.collect(root,s,now);C.update(s,sample,now);
 const flag=path.join(dir,'test-request');
 if(fs.existsSync(flag)){
  const f=fs.lstatSync(flag);if(!f.isFile()||f.isSymbolicLink())throw Error('Invalid test request');
  // Remove the request only after journal publication. A process interruption could repeat a test.
  C.add(s,'manual-test','info',now);C.atomic(file,s);fs.unlinkSync(flag);
 }
 await C.deliver(s,url,now,v=>C.atomic(file,v));
}
async function main(){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA)throw Error('Windows production runner required');
 C.safeDir(root);C.safeDir(dir);C.safeDir(__dirname);
 if(path.resolve(__dirname).toLowerCase()!==path.join(dir,'Runner').toLowerCase())throw Error('Use installed runner');
 const mode=process.argv[2];if(mode==='audit')await audit();else if(mode==='monitor')await monitor();else throw Error('Invalid mode');
}
if(require.main===module)main().catch(()=>{console.error('Production alert task failed; check local task status.');process.exitCode=1});
module.exports={validateAudit};
