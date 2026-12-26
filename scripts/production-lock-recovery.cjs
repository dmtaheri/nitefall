'use strict';
// Local production locks only. Never signals, stops, or kills another process.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {readState}=require('./production-release-core.cjs');
const MIN_AGE=30000;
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
function approvedState(deployment){
 const p=path.join(deployment,'state.json');file(p,65536);
 const s=readState(p);
 if(!s.active||s.pending)throw Error('No confirmed release or interrupted deployment; manual recovery required');
 return s;
}
// Must be invoked while holding acquireGate. Both lock records are checked
// before any changes. Preserve evidence by renaming rather than deleting.
async function recoverLocks({prod,dir,deployment,includeSupervisor=false,now=Date.now,aliveAbsent=absent,portsFree,dbStopped=()=>productionDbStopped(prod),processesAbsent=productionProcessesAbsent}){
 localDir(prod);localDir(dir);localDir(deployment);
 const files=[path.join(deployment,'controller.lock')];
 if(includeSupervisor)files.push(path.join(dir,'supervisor.lock'));
 const locks=files.map(p=>optionalLock(p,now())).filter(Boolean);
 if(!locks.length)return [];
 approvedState(deployment);
 const backup=path.join(prod,'DatabaseBackup','operation.lock');
 if(fs.existsSync(backup))throw Error('Backup or restore operation lock exists');
 for(const l of locks)if(now()-l.t<MIN_AGE||!aliveAbsent(l.pid))throw Error('Lock owner is active, uncertain, or too recent');
 if(!await portsFree()||!await dbStopped()||!await processesAbsent())throw Error('Production listeners, processes or PostgreSQL are still active or uncertain');
 // Recheck all identities/state after asynchronous probes. No live owner,
 // newly written lock, pending deployment, or backup lock may be archived.
 approvedState(deployment);
 if(fs.existsSync(backup))throw Error('Backup or restore operation lock exists');
 for(const l of locks){
  const current=optionalLock(l.p,now());
  if(!current||current.raw!==l.raw||!aliveAbsent(l.pid))throw Error('Lock changed during recovery');
 }
 const archived=[];
 for(const l of locks){
  const dest=l.p+'.stale-'+crypto.randomUUID();
  fs.renameSync(l.p,dest);archived.push(path.basename(l.p));
 }
 return archived;
}
function effectiveStatus(s,taskRunning,now=Date.now()){
 if(!s||typeof s!=='object'||!['starting','healthy','unresponsive','waiting','cooldown','paused','port-in-use','stopping','failed'].includes(s.status))return 'unknown';
 const t=Date.parse(s.updatedAt);
 if(!Number.isFinite(t)||t>now+5000||now-t>90000||!taskRunning)return 'stale';
 if(s.status==='healthy'){
  const h=Date.parse(s.lastHealthy);
  if(!Number.isFinite(h)||h>now+5000||now-h>90000)return 'stale';
 }
 return s.status;
}
module.exports={optionalLock,absent,windowsBoot,acquireGate,recoverLocks,productionDbStopped,productionProcessesAbsent,effectiveStatus};

if(require.main===module){
 try{
  if(process.argv.length!==5||process.argv[2]!=='status')throw Error('Status command only');
  const s=JSON.parse(file(process.argv[3],32768));
  const status=effectiveStatus(s,process.argv[4]==='Running');
  console.log(JSON.stringify({...s,recordedStatus:s.status,status,taskState:process.argv[4]},null,2));
 }catch(e){console.error('Watchdog status unavailable:',e.message);process.exitCode=1}
}
