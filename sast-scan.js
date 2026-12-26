'use strict';
// Read-only Git snapshot scanner and bounded local dashboard receipt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {RULES,analyzeSource,loadParser}=require('./sast-rules');
const SHA=/^[a-f0-9]{40}$/,STEPS=['Install pinned SAST parser','Scan application code for security risks','Verify SAST safety'];
const MAX_FILE=2*1024*1024,MAX_TOTAL=64*1024*1024,MAX_FILES=2000;
const ERROR_CODES=['git-error','scope-too-large','unsupported-source','parse-error','ast-limit','parser-unavailable','scan-error'];
const emptyCounts=()=>Object.fromEntries(Object.keys(RULES).map(k=>[k,0]));
function fail(code){throw Object.assign(Error(code),{sastCode:code})}
function git(cwd,args,max=16*1024*1024,timeout=60000){
 const r=spawnSync('git',['--no-replace-objects',...args],{cwd,encoding:null,windowsHide:true,maxBuffer:max,timeout,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}});
 if(r.error||r.status!==0)fail('git-error');return r.stdout;
}
function head(cwd){const sha=git(cwd,['rev-parse','HEAD'],4096,3000).toString('utf8').trim();if(!SHA.test(sha))fail('git-error');return sha}
function scope(name){
 const parts=name.split('/'),base=parts.at(-1);
 if(parts.some(x=>['node_modules','tests','integration','e2e','test','fixtures'].includes(x)))return 'excluded';
 if(/^test-.*\.(?:cjs|mjs|js)$/i.test(base)||/\.(?:test|spec)\.(?:js|mjs|cjs)$/i.test(base))return 'excluded';
 if(/\.(?:jsx|ts|tsx|mts|cts)$/i.test(base))return 'unsupported';
 return /\.(?:js|cjs|mjs)$/i.test(base)?'source':'excluded';
}
function scanGit({cwd,mode='head',sha,locations=false,parser}={}){
 if(!['head','staged','candidate','ci'].includes(mode))fail('git-error');
 try{parser=parser||loadParser()}catch{fail('parser-unavailable')}
 const ref=mode==='staged'?git(cwd,['write-tree']).toString('utf8').trim():sha||head(cwd);
 if(!SHA.test(ref))fail('git-error');
 const entries=git(cwd,['ls-tree','-r','-z','--full-tree',ref]).toString('utf8').split('\0').filter(Boolean);
 if(entries.length>50000)fail('scope-too-large');
 let checked=0,bytes=0;const counts=emptyCounts(),loc=[],cache=new Map();
 for(const entry of entries){
  const tab=entry.indexOf('\t'),m=/^(\d{6}) (blob|commit) ([a-f0-9]{40})$/.exec(entry.slice(0,tab));
  if(!m||tab<0)fail('git-error');
  const name=entry.slice(tab+1),modeName=scope(name),oid=m[3];
  if(m[2]!=='blob')fail('unsupported-source'); // no silently unscanned submodules
  if(modeName==='excluded')continue;if(modeName==='unsupported'||!['100644','100755'].includes(m[1]))fail('unsupported-source');
  if(++checked>MAX_FILES)fail('scope-too-large');
  const ext=path.extname(name).toLowerCase(),cacheKey=oid+':'+ext;
  let findings=cache.get(cacheKey);
  if(!findings){
   const size=Number(git(cwd,['cat-file','-s',oid],1024).toString('utf8').trim());
   if(!Number.isSafeInteger(size)||size<0||size>MAX_FILE||(bytes+=size)>MAX_TOTAL)fail('scope-too-large');
   const raw=git(cwd,['cat-file','blob',oid],MAX_FILE+1024);if(raw.length!==size)fail('git-error');
   let source;try{source=new TextDecoder('utf-8',{fatal:true}).decode(raw)}catch{fail('unsupported-source')}
   try{findings=analyzeSource(source,{parser,file:'source'+ext})}catch(e){fail(e.message==='ast-limit'?'ast-limit':'parse-error')}
   cache.set(cacheKey,findings);
  }
  for(const f of findings){counts[f.rule]++;if(locations&&loc.length<300)loc.push({...f,object:oid})}
 }
 if(checked===0)fail('unsupported-source');
 const block=Object.keys(counts).filter(k=>RULES[k].level==='block').reduce((a,k)=>a+counts[k],0);
 const review=Object.keys(counts).filter(k=>RULES[k].level==='review').reduce((a,k)=>a+counts[k],0);
 return {version:1,ruleSet:'nitefall-ast-v1',parser:'acorn-8.15.0',sha:ref,scope:mode,status:block?'blocked':review?'review':'clear',completedAt:new Date().toISOString(),checked,block,review,counts,...(locations?{locations:loc}:{})};
}
function failedReport(sha,mode,error){
 return {version:1,ruleSet:'nitefall-ast-v1',parser:'acorn-8.15.0',sha,scope:mode,status:'failed',completedAt:new Date().toISOString(),checked:0,block:0,review:0,counts:emptyCounts(),error:ERROR_CODES.includes(error?.sastCode)?error.sastCode:'scan-error'};
}
function verifyChecks(details){
 const job=details.jobs?.find(j=>j.name==='Regression checks'&&j.conclusion==='success');
 if(!STEPS.every(name=>job?.steps?.some(s=>s.name===name&&s.conclusion==='success')))throw Error('Required SAST CI checks did not pass');
}
function privateRoot(env){return path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),env==='production'?'Nitefall-Production':'Nitefall','Sast')}
function sanitize(r){
 if(r?.version!==1||r.ruleSet!=='nitefall-ast-v1'||r.parser!=='acorn-8.15.0'||!SHA.test(r.sha)||!['head','candidate','ci'].includes(r.scope)||!['clear','review','blocked','failed'].includes(r.status)||!Number.isFinite(Date.parse(r.completedAt)))return null;
 const valid=n=>Number.isSafeInteger(n)&&n>=0&&n<=10000000;
 if(!valid(r.checked)||r.checked>MAX_FILES||!valid(r.block)||!valid(r.review)||!Object.keys(RULES).every(k=>valid(r.counts?.[k])))return null;
 const counts=Object.fromEntries(Object.keys(RULES).map(k=>[k,r.counts[k]]));
 const block=Object.keys(counts).filter(k=>RULES[k].level==='block').reduce((a,k)=>a+counts[k],0),review=Object.keys(counts).filter(k=>RULES[k].level==='review').reduce((a,k)=>a+counts[k],0);
 if(block!==r.block||review!==r.review||r.status!=='failed'&&(r.checked===0||r.status!==(block?'blocked':review?'review':'clear'))||r.status==='failed'&&(r.checked!==0||block||review))return null;
 return {version:1,ruleSet:r.ruleSet,parser:r.parser,sha:r.sha,scope:r.scope,status:r.status,completedAt:new Date(r.completedAt).toISOString(),checked:r.checked,block,review,counts,runId:Number.isSafeInteger(r.runId)&&r.runId>0?r.runId:null,error:ERROR_CODES.includes(r.error)?r.error:null};
}
function ensureDir(dir){fs.mkdirSync(dir,{recursive:true});for(const p of [path.dirname(dir),dir]){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid SAST report directory')}}
function saveReport(r,{environment='development',dir=privateRoot(environment),runId=null}={}){
 const clean=sanitize({...r,runId});if(!clean)throw Error('Invalid SAST receipt');
 ensureDir(dir);const file=path.join(dir,environment==='production'?clean.sha+'.json':'latest.json'),tmp=path.join(dir,'.sast-'+crypto.randomUUID()+'.tmp');
 try{fs.writeFileSync(tmp,JSON.stringify(clean)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}finally{try{fs.unlinkSync(tmp)}catch{}}
}
function readDashboard({environment=process.env.NITEFALL_ENV||'development',project=__dirname,dir=privateRoot(environment)}={}){
 try{
  const current=environment==='production'?path.basename(project):head(project);
  if(!SHA.test(current))return {status:'not-scanned'};
  for(const p of [path.dirname(dir),dir]){const d=fs.lstatSync(p);if(!d.isDirectory()||d.isSymbolicLink())return {status:'unavailable'}}
  const file=path.join(dir,environment==='production'?current+'.json':'latest.json'),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>8192)return {status:'unavailable'};
  const r=sanitize(JSON.parse(fs.readFileSync(file,'utf8')));if(!r)return {status:'unavailable'};
  if(environment==='production'&&(r.sha!==current||r.scope!=='candidate'||!r.runId))return {status:'unavailable'};
  return {status:r.sha!==current?'different-commit':r.status,report:r,ci:environment==='production'?'verified':'not-recorded',rules:Object.entries(RULES).map(([id,v])=>({id,...v}))};
 }catch(e){return {status:e.code==='ENOENT'?'not-scanned':'unavailable'}}
}
function deploymentCheck({cwd,sha,runId,dir}){
 if(!SHA.test(sha)||!Number.isSafeInteger(runId)||runId<1)throw Error('Invalid SAST deployment identity');
 let r;try{r=scanGit({cwd,mode:'candidate',sha})}catch(e){r=failedReport(sha,'candidate',e)}
 saveReport(r,{environment:'production',dir,runId});
 if(!['clear','review'].includes(r.status))throw Error('Production SAST refused candidate: '+r.status+'. Inspect local SAST results.');
 console.log('Production SAST: '+r.checked+' files, '+r.block+' blocking, '+r.review+' review finding(s)');
}
module.exports={RULES,STEPS,scanGit,scope,head,failedReport,verifyChecks,saveReport,readDashboard,deploymentCheck};
