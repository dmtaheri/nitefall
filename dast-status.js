'use strict';
// Only sanitized local/CI status. No scanner or network access in admin runtime.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {head}=require('./sast-scan');
const {runtimeDirectory}=require('./runtime-config');
const SHA=/^[a-f0-9]{40}$/;
const STEPS=['Run isolated DAST HTTP and WebSocket checks','Verify DAST reporting safety','Run real-browser end-to-end checks','Run real PostgreSQL integration checks'];
const CHECKS=[
 'Public headers and response privacy','Private-file and admin route isolation',
 'Public host, origin, method and body guards','Session issuance, cookie attributes and throttling',
 'Socket transport and session authentication','Match isolation and malformed packets',
 'Admin authentication, proxy and origin isolation','Admin CSRF, input validation and session invalidation',
 'Admin login rate limit'
];
function verifyChecks(details,sha){
 if(!SHA.test(sha)||details?.headSha!==sha||details.status!=='completed'||details.conclusion!=='success')throw Error('Exact-commit DAST CI approval missing');
 const jobs=details.jobs?.filter(j=>j.name==='Regression checks'&&j.conclusion==='success')||[];
 if(jobs.length!==1||!STEPS.every(name=>jobs[0].steps?.filter(s=>s.name===name&&s.conclusion==='success').length===1))throw Error('Required DAST CI checks did not pass');
 return {version:1,steps:[...STEPS]};
}
function safeDir(dir){for(const p of [path.dirname(dir),dir]){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid DAST directory')}}
function load(dir,file){safeDir(dir);const f=path.join(dir,file),s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.size>8192)throw Error('Invalid DAST receipt');return JSON.parse(fs.readFileSync(f,'utf8'))}
function date(value){return typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null}
function localReceipt(r){
 if(r?.version!==1||!SHA.test(r.sha)||!date(r.completedAt)||!['passed','failed'].includes(r.outcome)||!Array.isArray(r.results)||r.results.length!==CHECKS.length)return null;
 if(!CHECKS.every((name,i)=>r.results[i]?.name===name&&['passed','failed','not-run'].includes(r.results[i].status)))return null;
 if(r.outcome==='passed'&&!r.results.every(x=>x.status==='passed'))return null;
 return {version:1,sha:r.sha,completedAt:date(r.completedAt),outcome:r.outcome,results:r.results.map(({name,status})=>({name,status}))};
}
function saveLocal(r,dir=runtimeDirectory('Dast')){
 const clean=localReceipt(r);if(!clean)throw Error('Invalid DAST report');
 fs.mkdirSync(dir,{recursive:true});safeDir(dir);
 const f=path.join(dir,'latest.json'),tmp=path.join(dir,'.dast-'+crypto.randomUUID()+'.tmp');
 try{fs.writeFileSync(tmp,JSON.stringify(clean)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,f)}finally{try{fs.unlinkSync(tmp)}catch{}}
}
function readDashboard({environment=process.env.NITEFALL_ENV||'development',project=__dirname,dir=runtimeDirectory(environment==='production'?'Deployment':'Dast',...(environment==='production'?['CI']:[]))}={}){
 try{
  const sha=environment==='production'?path.basename(project):head(project);
  if(!SHA.test(sha))return {status:'not-tested'};
  if(environment==='production'){
   const r=load(dir,sha+'.json');
   if(!r.dast)return {status:'not-tested'};
   if(r.version!==1||r.sha!==sha||!date(r.verifiedAt)||!Number.isSafeInteger(r.runId)||r.runId<1||r.dast.version!==1||!Array.isArray(r.dast.steps)||r.dast.steps.length!==STEPS.length||!STEPS.every((s,i)=>r.dast.steps[i]===s))return {status:'unavailable'};
   return {status:'passed',scope:'ci',sha,verifiedAt:date(r.verifiedAt),runId:r.runId,results:STEPS.map(name=>({name,status:'passed'}))};
  }
  const r=localReceipt(load(dir,'latest.json'));if(!r)return {status:'unavailable'};
  return {...r,scope:'local',status:r.sha!==sha?'different-commit':r.outcome};
 }catch(e){return {status:e.code==='ENOENT'?'not-tested':'unavailable'}}
}
module.exports={STEPS,CHECKS,verifyChecks,saveLocal,readDashboard};
