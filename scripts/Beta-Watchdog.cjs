'use strict';
const fs=require('node:fs'),path=require('node:path');
const {fork}=require('node:child_process');
const {createSupervisor}=require('./production-watchdog-core.cjs');
const {readiness}=require('./production-release-core.cjs');
const {absent,statusReport}=require('./production-lock-recovery.cjs');
const B=require('./beta-operations.cjs'),D=require('./hosted-beta-db.cjs');
const controller=path.join(__dirname,'Beta-Release.cjs');

async function main(args){
 const [action,root,...extra]=args;
 if(!['run','status','pause','resume','stop','wait-paused'].includes(action)||!root||extra.length)B.fail('beta-watchdog-usage');
 const p=await B.workspace(root);
 B.controllerCheckout(p);
 if(action==='status'){
  const status=path.join(p.watch,'status.json');
  const owner=B.lock(p.supervisor),running=owner&&!absent(owner.pid);
  const heartbeat=B.exists(status)?JSON.parse(D.read(status,32768)):null;
  console.log(JSON.stringify({environment:'beta',...statusReport(heartbeat,running?'Running':'Unknown')}));
  return;
 }
 if(action==='pause'){
  if(!B.exists(p.paused))D.ownFile(p.paused,'beta\n');
  return;
 }
 if(action==='resume'){
  const gate=B.acquire(p.gate);
  try{
   if(B.exists(p.upgrade)||B.state(p).pending||!B.state(p).active||B.lock(p.controller))B.fail('beta-resume-refused');
   if(B.exists(p.paused)){D.regular(p.paused,64);fs.unlinkSync(p.paused);}
  }finally{gate.release();}
  return;
 }
 if(action==='stop'){
  if(!B.exists(p.paused))B.fail('beta-watchdog-must-be-paused');
  B.requestStop(p.supervisor);
  return;
 }
 if(action==='wait-paused'){
  const started=Date.now();
  await readiness({probe:async()=>{
   const file=path.join(p.watch,'status.json'),owner=B.lock(p.supervisor);
   if(!owner||owner.t<started-60000||absent(owner.pid)||B.lock(p.controller))return false;
   const status=JSON.parse(D.read(file,32768));
   return status.status==='paused'&&status.childPid===null&&Date.parse(status.updatedAt)>=started-3000;
  },alive:()=>true,required:1,timeout:60000});
  return;
 }
 if(B.lock(p.supervisor)||B.lock(p.controller))await B.recover(p,{supervisor:true});
 const gate=B.acquire(p.gate);
 let owner;
 try{
  if(B.lock(p.controller))B.fail('beta-controller-lock-present');
  if(B.exists(p.upgrade)&&!B.exists(p.paused))B.fail('beta-upgrade-incomplete');
  owner=B.acquire(p.supervisor);
 }finally{gate.release();}
 const cp=B.childFile(p.supervisor,owner.record.id);
 let supervisor;
 const close=()=>supervisor?.close();
 try{
  supervisor=createSupervisor({dir:p.watch,profile:'beta',blocked:async()=>{
   if(B.exists(p.upgrade))return true;
   if(B.lock(p.controller)){
    try{if(await B.recover(p,{exceptSupervisor:true}))supervisor.recordRecovery();}
    catch{return true;}
   }
   const s=B.state(p);
   if(!s.active||s.pending)return true;
   try{await B.freePorts();return false;}catch{return true;}
  },launch:()=>{
   if(B.exists(cp))fs.unlinkSync(cp);
   const child=fork(controller,['start',p.root],{cwd:__dirname,env:D.childEnv({NITEFALL_BETA_SUPERVISED:'1'}),
    execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
   if(child.pid)try{
    D.ownFile(cp,String(child.pid));
    child.send({type:'beta-controller-owned'},err=>{if(err&&child.connected)child.disconnect();});
   }catch{
    if(child.connected)child.disconnect();
   }
   return child;
  }});
  process.on('SIGINT',close);process.on('SIGTERM',close);
  while(!supervisor.done()){
   if(B.stopRequested(p.supervisor,owner.record))close();
   await supervisor.tick();
   await B.sleep(1000);
  }
 }finally{
  process.off('SIGINT',close);process.off('SIGTERM',close);
  if(supervisor){close();while(!supervisor.done())await B.sleep(500);}
  if(B.exists(cp))fs.unlinkSync(cp);
  owner.release();
 }
}
function report(err){console.error('Hosted beta watchdog:',err.betaCode||err.recoveryCode||'operation-failed');process.exitCode=1;}
if(require.main===module)main(process.argv.slice(2)).catch(report);
module.exports={main,report};
