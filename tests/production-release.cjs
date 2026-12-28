'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const http=require('node:http');
const {fork,spawn}=require('node:child_process');
const {once}=require('node:events');
const {release,emptyState,readState,writeState,approvedRun,verifyRunDetail,schemaChanged,probePrivateReadiness,readiness,transition,delay}=require('../scripts/production-release-core.cjs');
const a=release('a'.repeat(40),'baseline'),b=release('b'.repeat(40),'release'),c=release('c'.repeat(40),'release');
const steps=['Run isolated regression and transport checks','Verify backup retention rules','Run real-browser end-to-end checks','Run real PostgreSQL integration checks'];
const good={databaseId:1,headSha:b.sha,headBranch:'main',event:'push',status:'completed',conclusion:'success',createdAt:'2026-01-01'};
const detail={headSha:b.sha,status:'completed',conclusion:'success',jobs:[{name:'Regression checks',conclusion:'success',steps:steps.map(name=>({name,conclusion:'success'}))}]};
function fixture(active=a,previous=null){
 const state={...emptyState(),active,previous},calls=[],snapshots=[];
 const f={state,target:b,persist:s=>snapshots.push(JSON.parse(JSON.stringify(s))),
  launch:async r=>{calls.push('launch:'+r.sha[0]);return r;},
  ready:async r=>{calls.push('ready:'+r.sha[0]);},
  stop:async r=>{calls.push('stop:'+r.sha[0]);},cancelled:()=>false};
 return {f,state,calls,snapshots};
}
async function realChildTest(){
 // Real Node HTTP subprocesses on random loopback ports. No Nitefall databases.
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-release-fixture-'));
 const file=path.join(dir,'server.cjs');
 fs.writeFileSync(file,"const h=require('http').createServer((q,r)=>{r.writeHead(process.argv[2]==='b'?503:200,{'Content-Type':'application/json'});r.end(JSON.stringify({ok:process.argv[2]!=='b'}))});h.listen(0,'127.0.0.1',()=>console.log(h.address().port));");
 const children=[];
 const stop=async child=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(r=>child.once('exit',r));}};
 const launch=async r=>{
  const child=spawn(process.execPath,[file,r.sha[0]],{stdio:['ignore','pipe','ignore']});children.push(child);
  const port=await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('fixture timeout')),3000);child.stdout.once('data',d=>{clearTimeout(t);resolve(Number(d.toString().trim()))});child.once('error',reject);});
  child.port=port;return child;
 };
 try{
  const s={...emptyState(),active:a};
  const result=await transition({state:s,target:b,persist:()=>{},launch,stop,ready:child=>readiness({
   alive:()=>child.exitCode===null&&child.signalCode===null,timeout:700,interval:25,required:2,
   probe:async()=>{const r=await fetch('http://127.0.0.1:'+child.port,{signal:AbortSignal.timeout(200)});return r.ok&&(await r.json()).ok;}
  })});
  assert.equal(result.rolledBack,true);assert.equal(s.active.sha,a.sha);
  assert.equal((await fetch('http://127.0.0.1:'+result.child.port)).status,200);
  assert.ok(children[0].exitCode!==null||children[0].signalCode!==null);
 }finally{for(const child of children)await stop(child);fs.rmSync(dir,{recursive:true,force:true});}
}
function readinessFixture(){
 const express=require('express');
 const {createRateLimits}=require('../rate-limits');
 const {publicRequest}=require('../security');
 const {databaseReady,publicHealth,installProductionReadiness}=require('../production-readiness');
 const app=express(),limits=createRateLimits();
 let state='healthy',resumeQuery;
 const pool={async query(sql){
  assert.equal(sql,'SELECT 1');
  if(state==='database-down')throw Error('fixture database unavailable');
  if(state==='database-hung')await new Promise(resolve=>{resumeQuery=resolve;});
 }};
 const checkDatabase=()=>databaseReady(pool,{isReady:()=>state!=='restrictions-down'});
 app.use((req,res,next)=>publicRequest(req,res,next,limits));
 app.get('/api/health',publicHealth(limits,checkDatabase,'production',()=>0));
 const server=app.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
 installProductionReadiness(process,()=>server.listening,checkDatabase);
 process.on('message',msg=>{
  if(msg?.type!=='fixture-state')return;
  state=msg.state;
  if(state==='listener-down')server.close();
  if(state==='healthy')resumeQuery?.();
  process.send({fixture:state});
 });
}
async function privateReadinessTest(){
 const {rules}=require('../rate-limits');
 const child=fork(__filename,['--readiness-fixture'],{env:{NODE_ENV:'test'},execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
 const exited=once(child,'exit');
 const ready=signal=>probePrivateReadiness(child,signal||AbortSignal.timeout(2500));
 async function setState(state){
  const reply=once(child,'message',{signal:AbortSignal.timeout(3000)});
  child.send({type:'fixture-state',state});
  assert.deepEqual((await reply)[0],{fixture:state});
 }
 try{
  const [{port}]=await once(child,'message',{signal:AbortSignal.timeout(3000)});
  const request=(pathname,headers={})=>new Promise((resolve,reject)=>{
   http.get({hostname:'127.0.0.1',port,path:pathname,headers:{Host:'127.0.0.1:3000',...headers},signal:AbortSignal.timeout(3000)},res=>{
    res.once('error',reject);
    res.once('end',()=>resolve(res));
    res.resume();
   }).once('error',reject);
  });
  assert.equal(await ready(),true);
  for(let i=0;i<=rules.health.global;i++){
   const res=await request('/api/health');
   assert.equal(res.statusCode,i<rules.health.global?200:429);
   if(res.statusCode===429)assert.ok(Number(res.headers['retry-after'])>0);
  }
  // The controller's consecutive readiness samples still pass during exhaustion.
  await readiness({probe:()=>ready(),alive:()=>child.connected,timeout:3000,interval:5,required:3});
  for(const headers of [{},{'X-Forwarded-For':'127.0.0.1','X-Forwarded-Proto':'https','CF-Connecting-IP':'127.0.0.1'}]){
   const res=await request('/api/production-readiness',headers);
   assert.equal(res.statusCode,404);
  }
  await setState('database-down');
  assert.equal(await ready(),false);
  await setState('restrictions-down');
  assert.equal(await ready(),false);
  await setState('database-hung');
  assert.equal(await ready(AbortSignal.timeout(100)),false);
  assert.equal(child.listenerCount('message'),0);
  await setState('healthy');
  assert.equal(await ready(),true);
  await setState('listener-down');
  assert.equal(await ready(),false);
 }finally{
  child.kill();
  await exited;
 }
 assert.equal(await ready(),false);
}
function startupFailureFixture(){
 // Exercise the real entry point without opening network listeners, logs, or database connections.
 require('../runtime-config').readRuntimeConfig=()=>({name:'production',publicPort:0,db:{}});
 require('../event-log').configureEventLog=()=>({record(){}});
 http.Server.prototype.listen=()=>assert.fail('Startup failure fixture must never listen');
 let nextPool=0;
 require('pg').Pool=class {
  id=++nextPool;
  on(){}
  async query(){throw Error('Fixture database unavailable');}
  async end(){
   await delay(15);
   await new Promise((resolve,reject)=>process.send({closedPool:this.id},err=>err?reject(err):resolve()));
  }
 };
 require('../server');
}
async function startupFailureTest(){
 const child=fork(__filename,['--startup-failure-fixture'],{
  env:{NODE_ENV:'production',NITEFALL_ENV:'production',NITEFALL_PRODUCTION_CONTROLLER:'1'},
  execArgv:[],stdio:['ignore','ignore','ignore','ipc']
 });
 const exited=once(child,'exit');
 const events=[];
 child.on('message',msg=>events.push(msg.closedPool));
 child.once('disconnect',()=>events.push('disconnected'));
 try{
  const timeout=AbortSignal.timeout(3000);
  const result=await once(child,'close',{signal:timeout}).catch(err=>{
   if(timeout.aborted)throw Error('Startup failure child did not close. Cleanup events: '+events.join(', '),{cause:err});
   throw err;
  });
  assert.deepEqual(result,[1,null]);
  assert.deepEqual(events,[1,2,'disconnected']);
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  await exited;
 }
}
async function main(){
 assert.equal(approvedRun([good],b.sha),1);verifyRunDetail(detail,b.sha);
 for(const rs of [[],[{...good,headSha:a.sha}],[{...good,event:'pull_request'}],[{...good,headBranch:'test'}],[good,{...good,databaseId:2,createdAt:'2026-01-02',status:'in_progress',conclusion:''}],[{...good,conclusion:'failure'}]])
  assert.throws(()=>approvedRun(rs,b.sha),/not succeeded/);
 assert.throws(()=>verifyRunDetail({...detail,jobs:[{...detail.jobs[0],steps:detail.jobs[0].steps.slice(0,3)}]},b.sha),/not all successful/);
 assert.throws(()=>verifyRunDetail({...detail,headSha:a.sha},b.sha));
 assert.equal(schemaChanged(['server.js','public/css/styles.css']),false);
 for(const p of ['new-setup.sql','integration/session-baseline.sql','migrations/next.js','schema.json','db/schema/create.js'])assert.equal(schemaChanged([p]),true);
 assert.throws(()=>release('../bad','release'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-release-state-'));
 try{const file=path.join(dir,'state.json');assert.deepEqual(readState(file),emptyState());const s={...emptyState(),active:a};writeState(file,s);assert.deepEqual(readState(file),s);s.previous=b;writeState(file,s);assert.deepEqual(readState(file),s);fs.writeFileSync(file,'{"version":1}');assert.throws(()=>readState(file));}finally{fs.rmSync(dir,{recursive:true,force:true});}
 {
  const {f,state,calls,snapshots}=fixture();const r=await transition(f);
  assert.equal(r.rolledBack,false);assert.deepEqual([state.active,state.previous,state.pending],[b,a,null]);
  assert.deepEqual(calls,['launch:b','ready:b']);assert.equal(snapshots[0].pending.sha,b.sha);
 }
 {
  const {f,state,calls}=fixture(a,c);f.ready=async r=>{if(r===b)throw Error('bad');};
  const r=await transition(f);assert.equal(r.rolledBack,true);assert.deepEqual([state.active,state.previous,state.pending],[a,c,null]);assert.deepEqual(calls,['launch:b','stop:b','launch:a']);
 }
 {
  const {f,state,calls}=fixture();f.simulate=true;assert.equal((await transition(f)).rolledBack,true);assert.equal(state.active,a);assert.equal(state.pending,null);assert.ok(state.history.some(e=>e.event==='simulated-failure'));
  assert.deepEqual(calls,['launch:b','ready:b','stop:b','launch:a','ready:a']);
 }
 {
  const {f,state}=fixture(null);f.ready=async()=>{throw Error('initial startup failed');};await assert.rejects(transition(f),/initial startup failed/);assert.equal(state.active,null);assert.equal(state.pending,null);
 }
 {
  const {f,state}=fixture();f.ready=async()=>{throw Error('bad');};await assert.rejects(transition(f),/Rollback could not/);assert.equal(state.active,a);assert.equal(state.pending,null);assert.ok(state.history.some(e=>e.event==='rollback-failed'));
 }
 {
  const {f,state,calls}=fixture();f.ready=async()=>{throw Error('bad');};f.stop=async()=>{throw Error('not stopped');};await assert.rejects(transition(f),/not stopped/);assert.equal(state.pending,b);assert.deepEqual(calls,['launch:b']);
 }
 {
  const {f,state,calls}=fixture();f.cancelled=()=>true;await assert.rejects(transition(f),/cancelled/);assert.equal(state.active,a);assert.equal(state.pending,null);assert.deepEqual(calls,['launch:b','ready:b','stop:b']);
 }
 let probes=0;await readiness({probe:async()=>++probes!==2,alive:()=>true,timeout:200,interval:2,required:3});assert.equal(probes,5);
 await assert.rejects(readiness({probe:async()=>true,alive:()=>false,timeout:50}),/exited/);
 await realChildTest();
 await privateReadinessTest();
 await startupFailureTest();
 console.log('PASS: exact successful CI and required steps, schema guard, atomic release journal, deploy/rollback, failed rollback, cancellation, failed stop, and real HTTP child recovery.');
 console.log('PASS: private IPC readiness survives public HTTP 429s, rejects database, restriction store and listener failures, times out, recovers, and exposes no HTTP route.');
 console.log('PASS: failed server startup closes both pools, releases IPC, and exits with code 1.');
}
if(process.argv[2]==='--readiness-fixture')readinessFixture();
else if(process.argv[2]==='--startup-failure-fixture')startupFailureFixture();
else main().catch(e=>{console.error(e);process.exitCode=1});
