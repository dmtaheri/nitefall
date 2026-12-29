'use strict';
const fs=require('node:fs'),path=require('node:path');
const {fork}=require('node:child_process');
const B=require('./beta-operations.cjs'),D=require('./hosted-beta-db.cjs');
const {probePrivateReadiness,readiness,transition,note}=require('./production-release-core.cjs');
const M=require('../database-migrations');
const APP_SETTINGS=['NITEFALL_ENV','NODE_ENV','PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','NITEFALL_ADMIN_PASSWORD',
 'NITEFALL_ADMIN_DB_PASSWORD','NITEFALL_BETA_HOST','NITEFALL_BETA_INVITE','NITEFALL_TURN_KEY_ID','NITEFALL_TURN_KEY_API_TOKEN',
 'NITEFALL_BETA_ACCESS_TEAM','NITEFALL_BETA_ACCESS_AUDIENCE'];
const alive=c=>Boolean(c&&!c.failed&&c.exitCode===null&&c.signalCode===null);
const probe=c=>probePrivateReadiness(c,AbortSignal.timeout(3500),'beta');

async function checkSchema(p,config,dir,{allowAhead=false,query=D.connect}={}){
 const client=await query(p,'nitefall_moderator',config.env.NITEFALL_ADMIN_DB_PASSWORD);
 try{
  await M.assertIdentity(client,{environment:'beta',port:p.port,role:'nitefall_moderator',dataDirectory:config.source.data});
  const rows=await M.ledger(client),plan=M.readPlan(dir);
  const result=M.compare(plan,rows||[],{allowAhead});
  if(!plan.supported||!rows||result.pending.length)B.fail('beta-schema-not-ready');
 }finally{await D.close(client);}
}
async function changeRelease({p,state,target,launch,ready,stop,cancelled,supervised=false}){
 if(supervised){
  if(state.pending||target!==state.active)B.fail('beta-confirmed-release-required');
  const child=await launch(target);
  await ready(child);
  return {child,rolledBack:false};
 }
 return transition({state,target,persist:s=>B.persist(p,s),launch,ready,stop,cancelled});
}
async function main(args){
 const [action,root,sha,...extra]=args;
 if(!['status','start','deploy','rollback','stop','restart','recover','recover-gate','recover-upgrade'].includes(action)||
  extra.length||!root||(action==='deploy'?!sha:Boolean(sha)))B.fail('beta-release-usage');
 const managed=process.env.NITEFALL_BETA_SUPERVISED==='1';
 if(managed){
  if(action!=='start')B.fail('beta-supervisor-only-start');
  await require('../beta-owner-ipc').waitForBetaOwner(process,'beta-controller-owned');
 }
 const p=await B.workspace(root);
 B.controllerCheckout(p);
 if(action==='status'){
  const {active,previous,pending}=B.state(p);
  console.log(JSON.stringify({environment:'beta',active,previous,pending,controller:!!B.lock(p.controller),watchdog:!!B.lock(p.supervisor)}));
  return;
 }
 if(action==='recover'||action==='recover-upgrade'){
  await B.recover(p,{pending:action==='recover',offline:true,supervisor:true,allowUpgrade:action==='recover-upgrade'});
  return;
 }
 if(action==='recover-gate'){await B.recoverGate(p);return;}
 if(action==='stop'||action==='restart'){
  const supervising=Boolean(B.lock(p.supervisor));
  if(action==='restart'&&(!supervising||B.exists(p.paused)))B.fail('beta-restart-needs-running-watchdog');
  if(action==='stop'&&supervising&&!B.exists(p.paused))B.fail('beta-watchdog-must-be-paused');
  B.requestStop(p.controller);
  return;
 }
 const gate=B.acquire(p.gate);
 let owner;
 try{
  if(B.exists(p.upgrade))B.fail('beta-upgrade-incomplete');
  const supervisor=B.lock(p.supervisor);
  if(managed?(!process.connected||B.exists(p.paused)||supervisor?.pid!==process.ppid):
     (!B.exists(p.paused)&&supervisor))B.fail('beta-watchdog-state-refused');
  owner=B.acquire(p.controller);
 }finally{gate.release();}
 let child=null,stopping=false,interval,cfg,childRecord;
 const cancel=()=>{stopping=true;};
 const receive=msg=>{if(msg?.type==='beta-watchdog-stop')cancel();};
 process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
 if(managed){process.on('message',receive);process.on('disconnect',cancel);}
 const cancelled=()=>stopping||Boolean(managed&&!process.connected);
 const stop=async current=>{
  if(alive(current)){
   if(current.connected)try{current.send({type:'beta-controller-stop'},()=>{});}catch{}
   for(let i=0;i<34&&alive(current);i++)await B.sleep(500);
   if(alive(current))current.kill();
   for(let i=0;i<20&&alive(current);i++)await B.sleep(500);
   if(alive(current))B.fail('beta-child-shutdown-unverified');
  }
  await B.freePorts();
  if(childRecord&&B.exists(childRecord))fs.unlinkSync(childRecord);
  child=null;
 };
 try{
  interval=setInterval(()=>{
   try{if(B.stopRequested(p.controller,owner.record))cancel();}catch{cancel();}
  },500);
  const state=B.state(p);
  if(state.pending)B.fail('beta-deployment-interrupted');
  const target=action==='deploy'?B.prepare(p,sha):action==='rollback'?state.previous:state.active;
  if(!target)B.fail('beta-no-confirmed-release');
  if(state.active&&(action==='deploy'||action==='rollback'))B.checkSchemaChange(state.active.sha,target.sha,action==='rollback');
  cfg=await B.configuration(p);
  const launch=async record=>{
   if(cancelled())B.fail('beta-operation-cancelled');
   if(alive(child))B.fail('beta-child-still-active');
   await B.freePorts();
   const dir=B.verifyRelease(p,record.sha);
   await checkSchema(p,cfg,dir,{allowAhead:action!=='deploy'||record===state.active});
   const config=Object.fromEntries(APP_SETTINGS.map(key=>[key,cfg.env[key]]));
   child=fork(path.join(dir,'server.js'),[],{cwd:dir,env:D.childEnv({...config,LOCALAPPDATA:path.dirname(p.root),NITEFALL_BETA_CONTROLLER:'1'}),
    execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
   child.on('error',()=>{child.failed=!child.pid;});
   if(child.pid){
    const identityFile=B.childFile(p.controller,owner.record.id);
    try{
     D.ownFile(identityFile,String(child.pid));childRecord=identityFile;
     const launched=child;
     launched.send({type:'beta-application-owned'},err=>{if(err&&launched.connected)launched.disconnect();});
    }
    catch{await stop(child);B.fail('beta-child-identity-write-failed');}
   }
   return child;
  };
  const ready=current=>readiness({probe:()=>probe(current),alive:()=>alive(current),cancelled,timeout:90000,interval:1200});
  // Stage and prove compatibility before recording a pending target.
  await checkSchema(p,cfg,B.verifyRelease(p,target.sha),{allowAhead:action!=='deploy'});
  const result=await changeRelease({p,state,target,launch,ready,stop,cancelled,supervised:managed});
  console.log((result.rolledBack?'BETA ROLLBACK HEALTHY ':'BETA RELEASE HEALTHY ')+state.active.sha);
  if(result.rolledBack)process.exitCode=1;
  let failures=0;
  while(alive(result.child)&&!cancelled()){
   const ok=await probe(result.child);
   failures=ok?0:failures+1;
   if(managed&&process.connected)process.send({type:'beta-watchdog',status:ok?'healthy':'unresponsive',failures},()=>{});
   if(failures>=3){note(state,'application-unhealthy',state.active.sha);B.persist(p,state);B.fail('beta-readiness-unhealthy');}
   for(let i=0;i<10&&!cancelled()&&alive(result.child);i++)await B.sleep(500);
  }
  if(!cancelled())B.fail('beta-application-exited');
 }finally{
  clearInterval(interval);
  process.off('SIGINT',cancel);process.off('SIGTERM',cancel);
  if(managed){process.off('message',receive);process.off('disconnect',cancel);}
  if(child)await stop(child);
  owner.release();
  if(managed&&process.connected)process.disconnect();
 }
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
 console.error('Hosted beta release:',e.betaCode||e.migrationCode||'operation-failed');process.exitCode=1;
 if(process.connected)process.disconnect();
});
module.exports={checkSchema,changeRelease,main};
