'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {fork}=require('node:child_process');
const {createSupervisor}=require('./production-watchdog-core.cjs');
const {readState}=require('./production-release-core.cjs');
const {windowsBoot,acquireGate,recoverLocks}=require('./production-lock-recovery.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function safeDir(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe watchdog folder')}
function occupied(port){return new Promise(resolve=>{
 const s=net.createServer();s.once('error',()=>resolve(true));s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(()=>resolve(false)));
})}
async function main(){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA)throw Error('Windows production watchdog only');
 const prod=path.join(process.env.LOCALAPPDATA,'Nitefall-Production'),dir=path.join(prod,'Watchdog'),deployment=path.join(prod,'Deployment');
 safeDir(prod);safeDir(dir);safeDir(deployment);safeDir(__dirname);
 if(path.resolve(__dirname).toLowerCase()!==path.join(dir,'Runner').toLowerCase()||!fs.existsSync(path.join(dir,'installed')))throw Error('Use installed watchdog runner');
 const cfg=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8').replace(/^\uFEFF/,''));
 if(typeof cfg.repo!=='string'||!path.isAbsolute(cfg.repo))throw Error('Invalid development repository path');
 safeDir(cfg.repo);
 const lock=path.join(dir,'supervisor.lock');let fd,supervisor;
 const boot=windowsBoot();
 const portsFree=async()=>{for(const p of [3100,3101,55432])if(await occupied(p))return false;return true};
 const recovery=includeSupervisor=>recoverLocks({prod,dir,deployment,includeSupervisor,portsFree});
 let recovered=[];
 try{
  const releaseGate=acquireGate(deployment,boot);
  try{
   // A live supervisor or interrupted deployment is never displaced.
   if(fs.existsSync(lock)||fs.existsSync(path.join(deployment,'controller.lock')))recovered=await recovery(true);
   fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));
  }finally{releaseGate()}
  const blocked=async()=>{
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
   for(const p of [3100,3101,55432])if(await occupied(p))return true;
   return false;
  };
  const launch=()=>fork(path.join(__dirname,'Production-Release.cjs'),['start'],{
   cwd:cfg.repo,env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/^(PG|NITEFALL_|NODE_ENV$|NODE_OPTIONS$|DATABASE_URL$|GH_TOKEN$|GITHUB_TOKEN$)/i.test(k)))),NITEFALL_PRODUCTION_SUPERVISED:'1',NITEFALL_PRODUCTION_REPO:cfg.repo},
   execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']
  });
  supervisor=createSupervisor({dir,launch,blocked});
  if(recovered.length)supervisor.recordRecovery();
  const close=()=>supervisor.close();
  process.once('SIGINT',close);process.once('SIGTERM',close);
  while(!supervisor.done()){await supervisor.tick();await delay(3000)}
 }catch(e){
  if(supervisor){supervisor.close();while(!supervisor.done())await delay(1000)}
  throw e;
 }finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock)}}
}
if(require.main===module)main().catch(e=>{console.error('Production watchdog:',e.code||'startup-failed');process.exitCode=1});
