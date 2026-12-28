'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {recoverLocks,acquireGate,optionalLock,absent,effectiveStatus,statusReport}=require('../scripts/production-lock-recovery.cjs');
const patch=require('../scripts/Apply-ProductionLockRecovery.cjs');
const root=path.resolve(__dirname,'..');
const NOW=Date.parse('2026-12-26T16:40:00Z');
const lockRecord=(pid=1234,time=NOW-3600000)=>JSON.stringify({pid,time:new Date(time).toISOString()});
async function fixture(fn){
 const prod=fs.mkdtempSync(path.join(os.tmpdir(),'nf-lock-recovery-')),dir=path.join(prod,'Watchdog'),deployment=path.join(prod,'Deployment');
 try{
  fs.mkdirSync(dir);fs.mkdirSync(deployment);fs.mkdirSync(path.join(prod,'DatabaseBackup'));
  const state=path.join(deployment,'state.json'),c=path.join(deployment,'controller.lock'),w=path.join(dir,'supervisor.lock');
  const approved={version:1,active:{sha:'a'.repeat(40),kind:'release'},previous:null,pending:null,history:[]};
  fs.writeFileSync(state,JSON.stringify(approved));fs.writeFileSync(c,lockRecord());fs.writeFileSync(w,lockRecord(1235));
  const options={prod,dir,deployment,includeSupervisor:true,now:()=>NOW,aliveAbsent:()=>true,portsFree:async()=>true,dbStopped:()=>true,processesAbsent:()=>true};
  await fn({prod,dir,deployment,state,c,w,approved,options});
 }finally{fs.rmSync(prod,{recursive:true,force:true})}
}
async function main(){
 await fixture(async({c,w,options,dir,deployment,state,approved})=>{
  const release=acquireGate(deployment,'20261226090000000');
  try{
   assert.throws(()=>acquireGate(deployment,'20261226090000000'),/EEXIST/);
   assert.deepEqual(await recoverLocks(options),['controller.lock','supervisor.lock']);
   assert.ok(!fs.existsSync(c)&&!fs.existsSync(w));
   assert.ok(fs.readdirSync(dir).some(n=>n.startsWith('supervisor.lock.stale-')));
   assert.ok(fs.readdirSync(deployment).some(n=>n.startsWith('controller.lock.stale-')));
   assert.deepEqual(JSON.parse(fs.readFileSync(state,'utf8')),approved);
  }finally{release()}
  const next=acquireGate(deployment,'20261226090000000');next();
 });
 for(const [name,change] of [
  ['live owner',({options})=>options.aliveAbsent=pid=>pid!==1234],
  ['PID query uncertain',({options})=>options.aliveAbsent=()=>false],
  ['occupied ports',({options})=>options.portsFree=async()=>false],
  ['database active',({options})=>options.dbStopped=()=>false],
  ['orphan production process',({options})=>options.processesAbsent=()=>false],
  ['pending release',({state,approved})=>fs.writeFileSync(state,JSON.stringify({...approved,pending:{sha:'b'.repeat(40),kind:'release'}}))],
  ['backup lock',({prod})=>fs.writeFileSync(path.join(prod,'DatabaseBackup','operation.lock'),'locked')],
  ['malformed lock',({c})=>fs.writeFileSync(c,'not json')],
  ['future lock',({c})=>fs.writeFileSync(c,lockRecord(1234,NOW+1000))],
  ['new lock',({c})=>fs.writeFileSync(c,lockRecord(1234,NOW-1000))],
  ['changed lock during checks',({c,options})=>options.portsFree=async()=>{fs.writeFileSync(c,lockRecord(5678));return true}],
  ['pending appeared during checks',({state,approved,options})=>options.portsFree=async()=>{fs.writeFileSync(state,JSON.stringify({...approved,pending:{sha:'b'.repeat(40),kind:'release'}}));return true}],
  ['approved release changed during checks',({state,approved,options})=>options.portsFree=async()=>{fs.writeFileSync(state,JSON.stringify({...approved,active:{sha:'b'.repeat(40),kind:'release'}}));return true}]
 ])await fixture(async f=>{change(f);await assert.rejects(recoverLocks(f.options),undefined,name);assert.ok(fs.existsSync(f.c)&&fs.existsSync(f.w),name+' must keep both locks')});
 await fixture(async({options,c,w})=>{
  assert.deepEqual(await recoverLocks({...options,includeSupervisor:false}),['controller.lock']);
  assert.ok(!fs.existsSync(c)&&fs.existsSync(w));
 });
 await fixture(async({options,c,w})=>{
  fs.unlinkSync(c);fs.unlinkSync(w);
  await assert.rejects(recoverLocks({...options,requireOffline:true,dbStopped:()=>false}),{recoveryCode:'production-database'});
  await assert.rejects(recoverLocks({...options,requireOffline:true,portsFree:async()=>{
   fs.writeFileSync(w,lockRecord());
   return true;
  }}),{recoveryCode:'lock-changed'});
  assert.ok(fs.existsSync(w));
 });
 await fixture(async({options,c,w})=>{
  await assert.rejects(recoverLocks({...options,requireOffline:true,recheck(){
   throw Error('pause marker changed');
  }}),/pause marker changed/);
  assert.ok(fs.existsSync(c)&&fs.existsSync(w));
 });
 // The live PID probe must never consider the current process dead.
 assert.equal(absent(process.pid),false);
 const good={status:'healthy',updatedAt:new Date(NOW-1000).toISOString(),lastHealthy:new Date(NOW-5000).toISOString()};
 assert.equal(effectiveStatus(good,true,NOW),'healthy');
 assert.equal(effectiveStatus(good,false,NOW),'stale');
 assert.equal(effectiveStatus({...good,updatedAt:new Date(NOW-90001).toISOString()},true,NOW),'stale');
 assert.equal(effectiveStatus({...good,lastHealthy:new Date(NOW-90001).toISOString()},true,NOW),'stale');
 assert.equal(effectiveStatus({...good,updatedAt:'bad'},true,NOW),'stale');
 assert.equal(effectiveStatus({...good,updatedAt:new Date(NOW+10000).toISOString()},true,NOW),'stale');
 assert.equal(effectiveStatus({...good,status:'paused'},true,NOW),'paused');
 assert.equal(effectiveStatus({status:'bad'},true,NOW),'unknown');
 const publicReport=statusReport({...good,childPid:123,failures:0,unexpected:'fixture private state',
  events:[{event:'server-ready',time:good.updatedAt,extra:'fixture private state'},{event:'fixture private event',time:good.updatedAt}]},'fixture private task');
 assert.equal(publicReport.childPid,123);
 assert.deepEqual(publicReport.events,[{event:'server-ready',time:good.updatedAt}]);
 assert.equal(publicReport.taskState,'Unknown');
 assert.ok(!JSON.stringify(publicReport).includes('fixture private'));
 // Both integration patches must remain idempotent on the installed project.
 const controller=fs.readFileSync(path.join(root,'scripts','Production-Release.cjs'),'utf8').replace(/\r\n/g,'\n');
 const workflow=fs.readFileSync(path.join(root,'.github','workflows','nitefall-regression.yml'),'utf8').replace(/\r\n/g,'\n');
 assert.equal(patch.controller(controller),controller);assert.equal(patch.workflow(workflow),workflow);
 console.log('PASS: stale locks archived, exclusive recovery gate, approved release preserved, live/uncertain owner, pending deployment, backup, orphan process and port/DB guards, changed lock rejection, accurate stale status.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
