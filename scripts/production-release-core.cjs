'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const SHA = /^[a-f0-9]{40}$/;
const steps = ['Run isolated regression and transport checks','Verify backup retention rules','Run real-browser end-to-end checks','Run real PostgreSQL integration checks'];
function release(sha, kind) {
  assert.ok(SHA.test(sha) && ['baseline','release'].includes(kind), 'Invalid release identity');
  return {sha,kind};
}
function validRecord(r) { return r === null || !!(r && SHA.test(r.sha) && ['baseline','release'].includes(r.kind)); }
function emptyState() {return {version:1,active:null,previous:null,pending:null,history:[]};}
function readState(file) {
  if (!fs.existsSync(file)) return emptyState();
  const s = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.ok(s.version===1 && [s.active,s.previous,s.pending].every(validRecord) && Array.isArray(s.history) && s.history.length<=50, 'Invalid deployment state; stop and inspect it');
  return s;
}
function writeState(file,s) {
  const temp=path.join(path.dirname(file),'.state-'+crypto.randomUUID()+'.tmp');
  try {fs.writeFileSync(temp,JSON.stringify(s,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
  finally {if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
function note(s,event,sha) {
  s.history=[...s.history,{time:new Date().toISOString(),event,sha:sha||null}].slice(-50);
}
function approvedRun(runs,sha) {
  assert.ok(SHA.test(sha) && Array.isArray(runs),'Invalid CI result');
  const exact=runs.filter(r=>r.headSha===sha && r.headBranch==='main' && ['push','workflow_dispatch'].includes(r.event))
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)) || Number(b.databaseId)-Number(a.databaseId));
  const run=exact[0];
  assert.ok(run && run.status==='completed' && run.conclusion==='success' && Number.isSafeInteger(run.databaseId),'Latest exact-commit main workflow has not succeeded');
  return run.databaseId;
}
function verifyRunDetail(run,sha) {
  assert.ok(run && run.headSha===sha && run.status==='completed' && run.conclusion==='success','CI run changed or was not successful');
  const job=run.jobs?.find(j=>j.name==='Regression checks' && j.conclusion==='success');
  assert.ok(job && steps.every(name=>job.steps?.some(s=>s.name===name&&s.conclusion==='success')),'Required CI steps were not all successful');
}
function schemaChanged(names) {
  // Conservative gate: no changed SQL/migration/schema files, even under tests.
  return names.some(name=>/\.sql$/i.test(name)||/(^|\/)(migrations?|schema|schemas)(\/|\.|$)/i.test(name));
}
const delay = ms => new Promise(r=>setTimeout(r,ms));
let probeId=0;
function probePrivateReadiness(child,signal,profile='production'){
  if(!child.connected||signal.aborted)return Promise.resolve(false);
  const id=++probeId;
  return new Promise(resolve=>{
    const unavailable=()=>finish(false);
    const receive=msg=>{
      if(msg?.type===profile+'-readiness-result'&&msg.id===id)finish(msg.ready===true);
    };
    function finish(ready){
      child.off('message',receive);
      child.off('disconnect',unavailable);
      child.off('exit',unavailable);
      signal.removeEventListener('abort',unavailable);
      resolve(ready);
    }
    child.on('message',receive);
    child.once('disconnect',unavailable);
    child.once('exit',unavailable);
    signal.addEventListener('abort',unavailable,{once:true});
    try {
      child.send({type:profile+'-readiness',id},err=>{if(err)unavailable();});
    } catch {
      unavailable();
    }
  });
}
async function readiness({probe,alive,cancelled=()=>false,timeout=60000,interval=1000,required=3}) {
  const end=Date.now()+timeout;
  let consecutive=0;
  while(Date.now()<end) {
    if(cancelled())throw Error('cancelled');
    if(!alive())throw Error('Application exited before readiness');
    let ok=false;
    try {ok=await probe();} catch {}
    if(ok && alive()) {if(++consecutive>=required)return;}
    else consecutive=0;
    await delay(interval);
  }
  throw Error('Production readiness check timed out');
}
// Run a candidate exactly once; if its startup or readiness fails, stop it and
// launch the last healthy release with the same data. No schema changes.
async function transition({state,target,persist,launch,ready,stop,cancelled=()=>false,simulate=false,onEvent=()=>{}}) {
  const old=state.active;
  state.pending=target;note(state,'startup-pending',target.sha);persist(state);
  let child;
  try {
    child=await launch(target);
    await ready(child);
    if(cancelled())throw Error('cancelled');
    if(simulate)throw Error('simulated-readiness-failure');
    const committed={...state,previous:(!old||old.sha!==target.sha)?old:state.previous,active:target,pending:null};
    note(committed,'release-healthy',target.sha);persist(committed);Object.assign(state,committed);
    return {child,rolledBack:false};
  } catch(error) {
    onEvent(simulate?'Simulated readiness failure.':'Candidate startup/readiness failed.');
    // A stop failure must not allow the old release to race a live candidate.
    if(child)await stop(child);
    if(cancelled()||!old) {
      state.pending=null;note(state,'startup-aborted',target.sha);persist(state);throw error;
    }
    note(state,simulate?'simulated-failure':'candidate-failed',target.sha);persist(state);
    let restored;
    try {
      onEvent('Starting the previously healthy release '+old.sha.slice(0,12));
      restored=await launch(old);await ready(restored);
      if(cancelled())throw Error('cancelled');
      state.pending=null;note(state,'rollback-healthy',old.sha);persist(state);
      return {child:restored,rolledBack:true};
    } catch(err) {
      if(restored)await stop(restored);
      state.pending=null;note(state,'rollback-failed',old.sha);persist(state);throw Error('Rollback could not become healthy; production stopped. Inspect logs.');
    }
  }
}
module.exports={SHA,release,emptyState,readState,writeState,note,approvedRun,verifyRunDetail,schemaChanged,probePrivateReadiness,readiness,transition,delay};
