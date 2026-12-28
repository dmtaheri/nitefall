'use strict';
const fs=require('node:fs'),path=require('node:path');
const {profileFor,runtimeDirectory}=require('./runtime-config');
const SHA=/^[a-f0-9]{40}$/;
const events=Object.freeze({
 'startup-pending':'pending','release-healthy':'healthy','watchdog-startup-healthy':'healthy',
 'startup-aborted':'warning','candidate-failed':'failed','simulated-failure':'test',
 'rollback-healthy':'healthy','rollback-failed':'failed','recovered-interrupted-state':'warning',
 'application-unhealthy':'failed','application-exited-after-readiness':'failed',
 'deployment-preflight-failed':'failed','deployment-requested':'pending','manual-rollback-requested':'pending'
});
const isSha=v=>typeof v==='string'&&SHA.test(v);
function time(v){return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v?v:null}
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid directory');}
function boundedJson(p,max){
 // Reject redirected paths, non-regular files, oversize files and growth during read.
 const before=fs.lstatSync(p);if(!before.isFile()||before.isSymbolicLink()||before.size>max)throw Error('Invalid file');
 const fd=fs.openSync(p,'r');try{
  const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>max||stat.ino!==before.ino||stat.dev!==before.dev)throw Error('Invalid file');
  const buf=Buffer.alloc(max+1);let bytes=0,n;
  while(bytes<buf.length&&(n=fs.readSync(fd,buf,bytes,buf.length-bytes,null))>0)bytes+=n;
  if(bytes>max)throw Error('Invalid file');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,bytes)));
 }finally{fs.closeSync(fd)}
}
function proof(dir,sha){
 try{directory(path.join(dir,'CI'));const v=boundedJson(path.join(dir,'CI',sha+'.json'),2048);
  if(v?.version!==1||v.sha!==sha||!Number.isSafeInteger(v.runId)||v.runId<1||!time(v.verifiedAt))return {status:'unavailable'};
  return {status:'verified',runId:v.runId,verifiedAt:v.verifiedAt};
 }catch(e){return {status:e.code==='ENOENT'?'not-recorded':'unavailable'}}
}
function lockStatus(dir){
 try{const l=boundedJson(path.join(dir,'controller.lock'),4096);
  if(!Number.isSafeInteger(l?.pid)||l.pid<1||!time(l.time))return 'unavailable';
  return 'recorded';
 }catch(e){return e.code==='ENOENT'?'not-recorded':'unavailable'}
}
function runningCheckout(prod,checkout){
 // A folder name describes the serving checkout, not independent Git verification.
 const parent=path.resolve(prod,'Releases');
 const folder=path.resolve(checkout);
 if(path.dirname(folder)!==parent||!isSha(path.basename(folder)))return null;
 return path.basename(folder);
}
function readReleaseManagement({environment=profileFor().name,productionRoot,checkout=__dirname}={}){
 const result={environment:['production','beta'].includes(environment)?environment:'development',timestamp:new Date().toISOString(),status:'not-applicable',active:null,previous:null,pending:null,runningSha:null,controller:'not-recorded',history:[]};
 // Only production resolves or opens production paths.
 if(environment!=='production')return result;
 const prod=productionRoot||runtimeDirectory();
 const dir=path.join(prod,'Deployment');
 result.status='not-configured';
 try{
  directory(prod);directory(dir);
  const data=boundedJson(path.join(dir,'state.json'),65536);
  const valid=r=>r===null||!!(r&&isSha(r.sha)&&['baseline','release'].includes(r.kind));
  if(data?.version!==1||![data.active,data.previous,data.pending].every(valid)||!Array.isArray(data.history)||data.history.length>50)throw Error('Invalid state');
  const history=data.history.filter(e=>e&&Object.hasOwn(events,e.event)&&time(e.time)&&(e.sha===null||isSha(e.sha))).map(e=>({time:e.time,event:e.event,sha:e.sha,result:events[e.event]})).reverse();
  const describe=r=>r===null?null:{sha:r.sha,kind:r.kind,lastHealthy:history.find(e=>e.sha===r.sha&&e.result==='healthy')?.time||null,ci:proof(dir,r.sha)};
  result.active=describe(data.active);result.previous=describe(data.previous);result.pending=describe(data.pending);
  result.runningSha=runningCheckout(prod,checkout);
  result.controller=lockStatus(dir);result.history=history;result.status='ready';
 }catch(e){result.status=e.code==='ENOENT'?'not-configured':'unavailable'}
 return result;
}
module.exports={readReleaseManagement};
