'use strict';
// Local production locks only. Never signals, stops, or kills another process.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const {spawnSync}=require('node:child_process');
const {readState}=require('./production-release-core.cjs');
const MIN_AGE=30000;
const recoveryCode=(code,message)=>Object.assign(Error(message),{recoveryCode:code});
const statuses=new Set(['starting','healthy','unresponsive','waiting','cooldown','paused','port-in-use','stopping','failed']);
const events=new Set(['watchdog-started','server-launched','server-ready','server-exited','launch-failed','server-unresponsive','restart-requested','restart-limit','paused','port-in-use','stop-timeout','test-crash','stale-lock-recovered']);
const diagnosticCodes=new Set(['EACCES','EPERM','ENOENT','EEXIST','EBUSY','ENOSPC','MODULE_NOT_FOUND','backup-operation','lock-too-recent','lock-owner-uncertain','production-listeners','production-database','production-processes','lock-changed','upgrade-changed']);
function localDir(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe production directory');return p}
function file(p,max=4096){
 const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>max||s.size<1)throw Error('Unsafe production lock or state file');
 return fs.readFileSync(p,'utf8');
}
function optionalLock(p,now=Date.now()){
 let raw;try{raw=file(p)}catch(e){if(e.code==='ENOENT')return null;throw e}
 const o=JSON.parse(raw),t=Date.parse(o.time);
 if(!Number.isSafeInteger(o.pid)||o.pid<1||o.pid>2147483647||typeof o.time!=='string'||!Number.isFinite(t)||t>now)throw Error('Malformed or future-dated lock');
 return {p,raw,pid:o.pid,t};
}
function absent(pid){
 try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}
}
function windowsBoot(){
 const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime().ToString('yyyyMMddHHmmssfff')"],{windowsHide:true,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});
 const id=(r.stdout||'').trim();
 if(r.error||r.status!==0||!/^\d{17}$/.test(id))throw Error('Windows boot identity unavailable; refusing lock recovery');
 return id;
}
// One exclusive, per-boot gate coordinates automatic recovery with manual
// controller acquisition/recovery. A hard crash inside the gate fails closed
// for the same boot; the next Windows boot uses a different gate name.
function acquireGate(deployment,boot){
 localDir(deployment);if(!/^\d{17}$/.test(boot))throw Error('Invalid boot identity');
 const p=path.join(deployment,'lock-recovery-'+boot+'.gate');
 const fd=fs.openSync(p,'wx',0o600);
 let released=false;
 try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}))}
 catch(e){fs.closeSync(fd);try{fs.unlinkSync(p)}catch{}throw e}
 return ()=>{if(released)return;released=true;fs.closeSync(fd);fs.unlinkSync(p)};
}
function productionDbStopped(prod){
 const cfg=JSON.parse(file(path.join(prod,'cluster.json'),16384).replace(/^\uFEFF/,''));
 if(typeof cfg.PgBin!=='string'||!path.isAbsolute(cfg.PgBin))return false;
 localDir(cfg.PgBin);
 const exe=path.join(cfg.PgBin,'pg_ctl.exe'),data=localDir(path.join(localDir(path.join(prod,'PostgreSQL')),'data'));
 const es=fs.lstatSync(exe);if(!es.isFile()||es.isSymbolicLink())return false;
 const r=spawnSync(exe,['-D',data,'status'],{windowsHide:true,timeout:10000,stdio:'ignore'});
 return !r.error&&r.status===3;
}
function productionProcessesAbsent(){
 const cmd="$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Select-Object ProcessId,CommandLine); $ports=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(3100,3101,55432) }); ConvertTo-Json -InputObject @{processes=$p;occupied=$ports.Count} -Compress";
 const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
 if(r.error||r.status!==0)return false;
 let result;try{result=JSON.parse(r.stdout)}catch{return false}
 if(!result||result.occupied!==0||!Array.isArray(result.processes))return false;
 const rows=result.processes;
 const managed=/Production-(?:Release|Watchdog)\.cjs|Nitefall-Secrets[\\/]production[\\/]nitefall\.env/i;
 return rows.every(p=>Number.isInteger(p.ProcessId)&&(p.ProcessId===process.pid||(typeof p.CommandLine==='string'&&!managed.test(p.CommandLine))));
}
async function productionPortsFree(){
 for(const port of [3100,3101,55432]){
  const free=await new Promise(resolve=>{
   const s=net.createServer();
   s.once('error',()=>resolve(false));
   s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(()=>resolve(true)));
  });
  if(!free)return false;
 }
 return true;
}
function approvedState(deployment){
 const p=path.join(deployment,'state.json');file(p,65536);
 const s=readState(p);
 if(!s.active||s.pending)throw Error('No confirmed release or interrupted deployment; manual recovery required');
 return s;
}
// Must be invoked while holding acquireGate. Both lock records are checked
// before any changes. Preserve evidence by renaming rather than deleting.
async function recoverLocks({prod,dir,deployment,includeSupervisor=false,requireOffline=false,now=Date.now,aliveAbsent=absent,portsFree=productionPortsFree,dbStopped=()=>productionDbStopped(prod),processesAbsent=productionProcessesAbsent,recheck=()=>{}}){
 localDir(prod);localDir(dir);localDir(deployment);
 const files=[path.join(deployment,'controller.lock')];
 if(includeSupervisor)files.push(path.join(dir,'supervisor.lock'));
 const locks=files.map(p=>optionalLock(p,now())).filter(Boolean);
 if(!locks.length&&!requireOffline)return [];
 const approved=approvedState(deployment).active;
 const backup=path.join(prod,'DatabaseBackup','operation.lock');
 if(fs.existsSync(backup))throw recoveryCode('backup-operation','Backup or restore operation lock exists');
 for(const l of locks){
  if(now()-l.t<MIN_AGE)throw recoveryCode('lock-too-recent','A recovery lock is too recent');
  if(!aliveAbsent(l.pid))throw recoveryCode('lock-owner-uncertain','Lock owner is active or uncertain');
 }
 if(!await portsFree())throw recoveryCode('production-listeners','Production listeners are active or uncertain');
 if(!await dbStopped())throw recoveryCode('production-database','Production PostgreSQL is active or uncertain');
 if(!await processesAbsent())throw recoveryCode('production-processes','Production processes are active or uncertain');
 // Recheck all identities/state after asynchronous probes. No live owner,
 // newly written lock, pending deployment, or backup lock may be archived.
 const currentRelease=approvedState(deployment).active;
 if(currentRelease.sha!==approved.sha||currentRelease.kind!==approved.kind)throw recoveryCode('lock-changed','Approved release changed during recovery');
 if(fs.existsSync(backup))throw recoveryCode('backup-operation','Backup or restore operation lock exists');
 for(const p of files){
  const original=locks.find(l=>l.p===p),current=optionalLock(p,now());
  if(current?.raw!==original?.raw||(current&&!aliveAbsent(current.pid)))throw recoveryCode('lock-changed','Lock changed during recovery');
 }
 recheck();
 const archived=[];
 for(const l of locks){
  const dest=l.p+'.stale-'+crypto.randomUUID();
  fs.renameSync(l.p,dest);archived.push(path.basename(l.p));
 }
 return archived;
}
function effectiveStatus(s,taskRunning,now=Date.now()){
 if(!s||typeof s!=='object'||!statuses.has(s.status))return 'unknown';
 const t=Date.parse(s.updatedAt);
 if(!Number.isFinite(t)||t>now+5000||now-t>90000||!taskRunning)return 'stale';
 if(s.status==='healthy'){
  const h=Date.parse(s.lastHealthy);
  if(!Number.isFinite(h)||h>now+5000||now-h>90000)return 'stale';
 }
 return s.status;
}
function statusReport(s,taskState){
 const timestamp=t=>typeof t==='string'&&Number.isFinite(Date.parse(t))?new Date(t).toISOString():null;
 return {
  status:effectiveStatus(s,taskState==='Running'),
  updatedAt:timestamp(s?.updatedAt),lastHealthy:timestamp(s?.lastHealthy),
  attempts:Array.isArray(s?.attempts)?s.attempts.filter(t=>Number.isSafeInteger(t)&&t>=0).slice(-3):[],
  events:Array.isArray(s?.events)?s.events.filter(e=>events.has(e?.event)&&timestamp(e.time)).slice(-50).map(e=>({event:e.event,time:timestamp(e.time)})):[],
  failures:Number.isSafeInteger(s?.failures)&&s.failures>=0&&s.failures<=3?s.failures:null,
  childPid:Number.isSafeInteger(s?.childPid)&&s.childPid>0&&s.childPid<=2147483647?s.childPid:null,
  recordedStatus:statuses.has(s?.status)?s.status:'unknown',
  taskState:['Running','Ready','Disabled','Queued','Unknown'].includes(taskState)?taskState:'Unknown'
 };
}
module.exports={optionalLock,absent,windowsBoot,acquireGate,recoverLocks,productionDbStopped,productionProcessesAbsent,productionPortsFree,effectiveStatus,statusReport};

if(require.main===module){
 async function cli(){
  if(process.argv.length===3&&process.argv[2]==='recover-watchdog-upgrade'){
   if(process.platform!=='win32'||!path.isAbsolute(process.env.LOCALAPPDATA||''))throw Error('Windows production watchdog only');
   const prod=localDir(path.join(process.env.LOCALAPPDATA,'Nitefall-Production'));
   const dir=localDir(path.join(prod,'Watchdog')),deployment=localDir(path.join(prod,'Deployment'));
   const journal=path.join(dir,'upgrade.json'),original=file(journal,65536);
   function recheck(){
    const paused=fs.lstatSync(path.join(dir,'paused'));
    if(!paused.isFile()||paused.isSymbolicLink()||file(journal,65536)!==original)throw recoveryCode('upgrade-changed','Watchdog upgrade state changed');
   }
   recheck();
   const prior=optionalLock(path.join(dir,'supervisor.lock'));
   const remaining=prior?MIN_AGE-(Date.now()-prior.t):0;
   if(remaining>0&&absent(prior.pid))await new Promise(resolve=>setTimeout(resolve,remaining+100));
   const release=acquireGate(deployment,windowsBoot());
   try {
    recheck();
    const archived=await recoverLocks({prod,dir,deployment,includeSupervisor:true,requireOffline:true,recheck});
    console.log(archived.length?'Archived verified stale production lock records.':'Production is offline and no stale locks remain.');
   }finally{release()}
   return;
  }
  if(process.argv.length!==5||process.argv[2]!=='status')throw Error('Status command only');
  const s=JSON.parse(file(process.argv[3],32768));
  console.log(JSON.stringify(statusReport(s,process.argv[4]),null,2));
 }
 cli().catch(e=>{
  const code=e.recoveryCode||e.code;
  console.error('Watchdog operation failed:',diagnosticCodes.has(code)?code:'operation-refused');
  process.exitCode=1;
 });
}
