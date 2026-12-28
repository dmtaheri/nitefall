'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fork}=require('node:child_process');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function safeDir(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe watchdog folder')}
const knownCodes=new Set(['EACCES','EPERM','ENOENT','EEXIST','EBUSY','ENOSPC','MODULE_NOT_FOUND','backup-operation','lock-too-recent','lock-owner-uncertain','production-listeners','production-database','production-processes','lock-changed']);
function startupFailure(dir,stage,error){
 const reason=error?.recoveryCode||error?.code;
 const record={time:new Date().toISOString(),stage,code:knownCodes.has(reason)?reason:'failed'};
 if(dir){
  const file=path.join(dir,'startup-error.json'),tmp=file+'.'+crypto.randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}
  catch{}finally{try{fs.unlinkSync(tmp)}catch{}}
 }
 console.error('Production watchdog:',record.stage,record.code);
 return record;
}
async function main(progress){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA)throw Error('Windows production watchdog only');
 const prod=path.join(process.env.LOCALAPPDATA,'Nitefall-Production'),dir=path.join(prod,'Watchdog'),deployment=path.join(prod,'Deployment');
 safeDir(prod);safeDir(dir);safeDir(deployment);safeDir(__dirname);
 if(path.resolve(__dirname).toLowerCase()!==path.join(dir,'Runner').toLowerCase()||!fs.existsSync(path.join(dir,'installed')))throw Error('Use installed watchdog runner');
 progress.dir=dir;progress.stage='load-runner';
 const {createSupervisor}=require('./production-watchdog-core.cjs');
 const {readState}=require('./production-release-core.cjs');
 const {windowsBoot,acquireGate,recoverLocks,productionPortsFree}=require('./production-lock-recovery.cjs');
 progress.stage='watchdog-config';
 const cfg=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8').replace(/^\uFEFF/,''));
 if(typeof cfg.repo!=='string'||!path.isAbsolute(cfg.repo))throw Error('Invalid development repository path');
 safeDir(cfg.repo);
 const lock=path.join(dir,'supervisor.lock');let fd,supervisor;
 progress.stage='windows-boot-identity';
 const boot=windowsBoot();
 const recovery=includeSupervisor=>recoverLocks({prod,dir,deployment,includeSupervisor});
 let recovered=[];
 try{
  progress.stage='recovery-gate';
  const releaseGate=acquireGate(deployment,boot);
  try{
   // A live supervisor or interrupted deployment is never displaced.
   progress.stage='stale-lock-recovery';
   if(fs.existsSync(lock)||fs.existsSync(path.join(deployment,'controller.lock')))recovered=await recovery(true);
   progress.stage='supervisor-lock';
   fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));
  }finally{releaseGate()}
  const blocked=async()=>{
   if(fs.existsSync(path.join(dir,'upgrade.json')))return true;
   if(fs.existsSync(path.join(deployment,'controller.lock'))){
    if(fs.existsSync(path.join(dir,'paused')))return true;
    let releaseGate;
    try{
     releaseGate=acquireGate(deployment,boot);
     if(fs.existsSync(path.join(dir,'paused')))return true;
     const result=await recovery(false);
     if(result.length)supervisor.recordRecovery();
    }catch{return true}finally{if(releaseGate)releaseGate()}
   }
   const state=readState(path.join(deployment,'state.json'));
   if(!state.active||state.pending)return true;
   return !await productionPortsFree();
  };
  const launch=()=>fork(path.join(__dirname,'Production-Release.cjs'),['start'],{
   cwd:cfg.repo,env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/^(PG|NITEFALL_|NODE_ENV$|NODE_OPTIONS$|DATABASE_URL$|GH_TOKEN$|GITHUB_TOKEN$)/i.test(k)))),NITEFALL_PRODUCTION_SUPERVISED:'1',NITEFALL_PRODUCTION_REPO:cfg.repo},
   execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']
  });
  progress.stage='supervisor-state';
  supervisor=createSupervisor({dir,launch,blocked});
  if(recovered.length)supervisor.recordRecovery();
  const close=()=>supervisor.close();
  process.once('SIGINT',close);process.once('SIGTERM',close);
  progress.stage='supervision';
  while(!supervisor.done()){await supervisor.tick();await delay(3000)}
 }catch(e){
  if(supervisor){supervisor.close();while(!supervisor.done())await delay(1000)}
  throw e;
 }finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock)}}
}
if(require.main===module){
 const progress={stage:'runner-path',dir:null};
 main(progress).catch(e=>{startupFailure(progress.dir,progress.stage,e);process.exitCode=1});
}
module.exports={startupFailure};
