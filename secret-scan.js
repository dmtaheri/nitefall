'use strict';
// A bounded, offline scanner. Never return matched bytes, snippets or filenames to CI/admin.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const SHA=/^[0-9a-f]{40}$/,MAX_FILE=8*1024*1024,MAX_BYTES=256*1024*1024,MAX_TREES=200,MAX_OBJECTS=25000;
const STEP='Scan for committed secrets',TEST_STEP='Verify secret scanning safety';
const RULES={
 'github-token':/\b(?:github_pat_[A-Za-z0-9_]{40,255}|gh[pousr]_[A-Za-z0-9]{30,255})\b/g,
 'discord-webhook':/https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d{17,22}\/[A-Za-z0-9_-]{20,180}/gi,
 'private-key':/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
 'aws-access-key':/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
 'openai-key':/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{35,255}\b/g,
 'stripe-live-key':/\b(?:sk|rk)_live_[A-Za-z0-9]{16,255}\b/g,
 'slack-token':/\bxox[baprs]-[A-Za-z0-9-]{20,255}\b/g,
 'google-api-key':/\bAIza[A-Za-z0-9_-]{35}\b/g,
 'jwt-token':/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g,
 'credential-url':/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?):\/\/[^\s/:@'"]+:[^\s/@'"]{3,}@[^\s/'"]+/gi,
};
const EXTRA=['credential-assignment','credential-file'];
const NAMES=Object.freeze([...Object.keys(RULES),...EXTRA]);
const codes=['git-error','scope-too-large','unsupported-object','invalid-report','scan-error'];
function fail(code){throw Object.assign(Error(code),{scanCode:code})}
const zero=()=>Object.fromEntries(NAMES.map(x=>[x,0]));
// Explicit Nitefall/provider credential assignment names, not every variable named password.
// The disposable CI password is public by design; templates with variable references are excluded.
const names='(?:PGPASSWORD|POSTGRES_PASSWORD|NITEFALL_ADMIN_PASSWORD|NITEFALL_ADMIN_DB_PASSWORD|NITEFALL_WATCHDOG_TOKEN|NITEFALL_BETA_INVITE|NITEFALL_TURN_KEY_API_TOKEN|TURN_KEY_API_TOKEN|GH_TOKEN|GITHUB_TOKEN|DISCORD_WEBHOOK_URL|OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|API_KEY|CLIENT_SECRET|ACCESS_TOKEN|SECRET_KEY|DATABASE_PASSWORD)';
function assignments(s){
 const re=new RegExp('(?:^|[^A-Za-z0-9_.])'+names+'["\\\']?\\s*[:=]\\s*(?:"([^"\\r\\n]{8,512})"|\\\'([^\\\'\\r\\n]{8,512})\\\'|([A-Za-z0-9_./+!@#%-]{8,512})(?=\\s*(?:$|#|[,;}])))','gim');
 const found=[];for(const m of s.matchAll(re)){
  const v=m[1]??m[2]??m[3];
  if(v==='nitefall-ci-disposable-only'||/^(?:example|sample|placeholder|changeme|change_me|replace_me|your_[a-z0-9_]+|dummy|test-only|undefined|null)$/i.test(v)||/^[$%<{]/.test(v)||/^[a-zA-Z0-9_]+\.repeat\(/.test(v))continue;
  if(/^[a-z0-9_]+$/i.test(v)&&/^(?:appPassword|backupPassword|adminPassword|password|secret|token|undefined|development|production|process|value)$/i.test(v))continue;
  // Ignore known unquoted source member references (not literal credentials).
  if(!m[1]&&!m[2]&&/^(?:process\.env|prod|env|config|base)\.[A-Z_]+$/.test(v))continue;
  if(/[\\\r\n]/.test(v))continue;
  found.push(m.index);
 }
 return found;
}
function pathForbidden(name){
 const parts=name.replaceAll('\\','/').toLowerCase().split('/'),base=parts.at(-1);
 if(parts.some(x=>['nitefall-secrets','nitefall-backups'].includes(x)))return true;
 if(/^\.env(?:\.|$)/.test(base))return !/^\.env\.(?:example|sample|template)$/.test(base);
 return /\.env$/.test(base)||/\.(?:pem|pfx|p12|key|dump|p8|ppk)$/.test(base)||/^(?:\.pgpass|pgpass\.conf|id_rsa|id_ed25519|id_ecdsa|credentials\.json|credential\.xml)$/.test(base);
}
function decodeBlob(raw){
 // Inspect normal UTF-8 and Windows UTF-16 source files, without interpreting archives.
 const utf16le=raw.length>=2&&raw[0]===255&&raw[1]===254;
 const utf16be=raw.length>=2&&raw[0]===254&&raw[1]===255;
 if(utf16le)return raw.subarray(2).toString('utf16le');
 if(utf16be){const b=Buffer.from(raw.subarray(2,raw.length-(raw.length%2)));return b.swap16().toString('utf16le')}
 return raw.toString('utf8');
}
function scanText(s){const hits=[];for(const [rule,re] of Object.entries(RULES)){for(const m of s.matchAll(re))hits.push({rule,index:m.index})}
 for(const index of assignments(s))hits.push({rule:'credential-assignment',index});return hits;
}
function git(cwd,args,input,max=32*1024*1024,timeout=60000){
 const r=spawnSync('git',['--no-replace-objects',...args],{cwd,input,encoding:null,windowsHide:true,maxBuffer:max,timeout,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}});
 if(r.error||r.status!==0)fail('git-error');return r.stdout;
}
const str=b=>b.toString('utf8').trim();
function objectId(v){if(!SHA.test(v))fail('git-error');return v}
function scanGit({cwd,mode='head',base='',sha,locations=false}={}){
 const counts=zero(),seen=new Map(),paths=new Set(),loc=[],commits=[];
 let objects=0,bytes=0,scanned=0;
 function finding(rule,oid,line){counts[rule]++;if(locations&&loc.length<100)loc.push({rule,object:oid,line})}
 const head=mode==='staged'?objectId(str(git(cwd,['write-tree']))):objectId(sha||str(git(cwd,['rev-parse','HEAD'])));
 if(mode==='ci'&&base){
  if(!SHA.test(base))fail('git-error');
  const args=['rev-list','--max-count='+String(MAX_TREES+1),head];
  if(!/^0{40}$/.test(base))args.push('^'+base);
  commits.push(...str(git(cwd,args)).split('\n').filter(Boolean).map(objectId));
 }
 if(!commits.includes(head))commits.unshift(head);
 if(commits.length>MAX_TREES)fail('scope-too-large');
 for(const commit of commits){
  const entries=git(cwd,['ls-tree','-r','-z','--full-tree',commit]).toString('utf8').split('\0').filter(Boolean);
  for(const entry of entries){
   const tab=entry.indexOf('\t'),m=/^(\d{6}) (blob|commit) ([a-f0-9]{40})$/.exec(entry.slice(0,tab));
   if(!m||tab<0||m[2]!=='blob')fail('unsupported-object');
   const name=entry.slice(tab+1),oid=m[3];
   if(!paths.has(name+'\0'+oid)){
    paths.add(name+'\0'+oid);if(paths.size>MAX_OBJECTS*2)fail('scope-too-large');
    if(pathForbidden(name))finding('credential-file',oid,0);
    for(const hit of scanText(name))finding(hit.rule,oid,0);
   }
   if(!seen.has(oid)){seen.set(oid,true);if(++objects>MAX_OBJECTS)fail('scope-too-large')}
  }
 }
 const ids=[...seen.keys()];
 // Check sizes before loading; never silently skip large blobs or binary files.
 for(let i=0;i<ids.length;i+=32){
  const group=ids.slice(i,i+32),info=str(git(cwd,['cat-file','--batch-check'],group.join('\n')+'\n')).split('\n');
  if(info.length!==group.length)fail('git-error');
  for(let j=0;j<group.length;j++){const m=/^([a-f0-9]{40}) blob (\d+)$/.exec(info[j]);if(!m||m[1]!==group[j])fail('unsupported-object');const size=Number(m[2]);if(!Number.isSafeInteger(size)||size>MAX_FILE||(bytes+=size)>MAX_BYTES)fail('scope-too-large');seen.set(group[j],size);}
  // Individual reads stay bounded even on Windows; Git output is never echoed.
  for(const oid of group){const raw=git(cwd,['cat-file','blob',oid],undefined,MAX_FILE+1024);if(raw.length!==seen.get(oid))fail('git-error');
   const s=decodeBlob(raw);for(const h of scanText(s)){const line=1+s.slice(0,h.index).split('\n').length-1;finding(h.rule,oid,line)}scanned++;
  }
 }
 const total=Object.values(counts).reduce((a,b)=>a+b,0);
 return {version:1,sha:head,scope:mode,status:total?'findings':'clear',completedAt:new Date().toISOString(),commits:commits.length,objects:scanned,total,counts,...(locations?{locations:loc}:{})};
}
function verifyChecks(details){
 const job=details.jobs?.find(j=>j.name==='Regression checks'&&j.conclusion==='success');
 if(![STEP,TEST_STEP].every(name=>job?.steps?.some(s=>s.name===name&&s.conclusion==='success')))throw Error('Required secret scanning CI checks did not pass');
}
function privateRoot(environment){return path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),environment==='production'?'Nitefall-Production':'Nitefall','SecretScan')}
function ensureDir(dir){fs.mkdirSync(dir,{recursive:true});for(const p of [path.dirname(dir),dir]){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())fail('invalid-report')}}
function saveReport(report,{environment='development',dir=privateRoot(environment),runId=null}={}){
 ensureDir(dir);const clean=sanitize({...report,runId});if(!clean)fail('invalid-report');
 const file=path.join(dir,environment==='production'?clean.sha+'.json':'latest.json'),tmp=path.join(dir,'.scan-'+crypto.randomUUID()+'.tmp');
 try{fs.writeFileSync(tmp,JSON.stringify(clean)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}finally{try{fs.unlinkSync(tmp)}catch{}}
}
function sanitize(v){
 if(v?.version!==1||!SHA.test(v.sha)||!['head','candidate','ci'].includes(v.scope)||!['clear','findings','failed'].includes(v.status)||!Number.isFinite(Date.parse(v.completedAt)))return null;
 const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=10000000;
 if(!count(v.commits)||!count(v.objects)||!count(v.total)||!NAMES.every(k=>count(v.counts?.[k])))return null;
 const counts=Object.fromEntries(NAMES.map(k=>[k,v.counts[k]]));if(Object.values(counts).reduce((a,b)=>a+b,0)!==v.total||v.status==='clear'&&v.total!==0||v.status==='findings'&&v.total===0)return null;
 return {version:1,sha:v.sha,scope:v.scope,status:v.status,completedAt:new Date(v.completedAt).toISOString(),commits:v.commits,objects:v.objects,total:v.total,counts,runId:Number.isSafeInteger(v.runId)&&v.runId>0?v.runId:null,error:codes.includes(v.error)?v.error:null};
}
function readDashboard({environment=process.env.NITEFALL_ENV||'development',project=__dirname,dir=privateRoot(environment)}={}){
 try{
  const current=environment==='production'?path.basename(project):objectId(str(git(project,['rev-parse','HEAD'],undefined,4096,2000)));
  if(!SHA.test(current))return {status:'not-scanned'};
  const file=path.join(dir,environment==='production'?current+'.json':'latest.json');
  for(const p of [path.dirname(dir),dir]){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())return {status:'unavailable'}}
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>8192)return {status:'unavailable'};
  const r=sanitize(JSON.parse(fs.readFileSync(file,'utf8')));if(!r)return {status:'unavailable'};
  if(environment==='production'&&(r.sha!==current||r.scope!=='candidate'||!r.runId))return {status:'unavailable'};
  return {status:r.sha!==current?'different-commit':r.status,report:r,ci:environment==='production'?'verified':'not-recorded'};
 }catch(e){return {status:e.code==='ENOENT'?'not-scanned':'unavailable'}}
}
function failedReport(sha,scope,e){return {version:1,sha,scope,status:'failed',completedAt:new Date().toISOString(),commits:0,objects:0,total:0,counts:zero(),error:codes.includes(e?.scanCode)?e.scanCode:'scan-error'}}
function deploymentCheck({cwd,sha,runId,dir}){
 let report;
 try{report=scanGit({cwd,mode:'candidate',sha})}catch(e){report=failedReport(sha,'candidate',e)}
 saveReport(report,{environment:'production',dir,runId});
 if(report.status!=='clear')throw Error('Production secret scan refused candidate: '+report.status+'; inspect locally without exposing secrets.');
 console.log('Production secret scan clear: '+report.objects+' Git blobs checked');
}
module.exports={NAMES,STEP,TEST_STEP,scanText,pathForbidden,scanGit,verifyChecks,saveReport,readDashboard,failedReport,deploymentCheck};
