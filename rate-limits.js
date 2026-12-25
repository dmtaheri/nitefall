'use strict';
const {performance}=require('node:perf_hooks');
// Single-process private beta. All limits are rolling windows.
// Global ceilings bound expensive work even when anonymous sessions are replaced.
const rules=Object.freeze({
 chat:{limit:4,window:1000,global:2400,globalWindow:60000,label:'Text messages'},
 next:{limit:60,window:60000,minGap:500,label:'Active chat exits / Next'},
 join:{limit:90,window:60000,global:1800,globalWindow:60000,label:'Matchmaking requests'},
 location:{limit:10,window:60000,label:'Search location or radius changes'},
 ipLookup:{limit:3,window:60000,global:60,globalWindow:60000,label:'IP location requests'},
 ipProvider:{global:4,globalWindow:1000,label:'External location lookups'},
 report:{limit:5,window:60000,global:150,globalWindow:60000,label:'Reports'},
 block:{limit:10,window:60000,global:300,globalWindow:60000,label:'Blocks'},
 rtcStatus:{limit:300,window:60000,global:6000,globalWindow:60000,label:'Video connection diagnostics'},
 signal:{limit:100,window:10000,global:12000,globalWindow:60000,label:'WebRTC signaling'},
 sessionRequest:{global:300,globalWindow:60000,label:'Session bootstrap requests'},
 sessionCreate:{global:30,globalWindow:60000,label:'New anonymous sessions'},
 handshake:{global:300,globalWindow:60000,label:'Transport handshakes'},
 auth:{global:300,globalWindow:60000,label:'Socket authentication requests'},
 health:{global:120,globalWindow:60000,label:'Health requests'},
 http:{global:3000,globalWindow:60000,label:'Public HTTP requests'}
});
const reasons=new Set(['rate-limit','global-limit','capacity','duplicate-session','invalid-input','oversized','origin-rejected']);
const actions=new Set([...Object.keys(rules),'socket','http']);
const sessionPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SESSIONS=5000,MAX_RECENT=100,MAX_OBSERVED=10000;
const ok=Object.freeze({allowed:true});
function createRateLimits({now=()=>performance.now(),wallNow=Date.now}={}){
 const sessions=new Map(),global=new Map(),minutes=new Map(),recent=[],observed=new Map();
 const startedAt=wallNow();let lastSweep=-Infinity,observedOverflowAt=-Infinity,lastStatMinute=-Infinity;
 function pruneStats(){
  const minute=Math.floor(wallNow()/60000);
  if(minute===lastStatMinute)return minute;
  lastStatMinute=minute;
  for(const key of minutes.keys())if(key<minute-59)minutes.delete(key);
  for(const [id,seen] of observed)if(seen<minute-59)observed.delete(id);
  while(recent.length&&Math.floor(recent[0].timestamp/60000)<minute-59)recent.shift();
  return minute;
 }
 function record(action,reason,id){
  // Only fixed event names and authenticated pseudonymous UUIDs. No payloads,
  // tokens, IPs, user agents, media or coordinates.
  if(!actions.has(action)||!reasons.has(reason))return;
  const minute=pruneStats();
  let bucket=minutes.get(minute);
  if(!bucket)minutes.set(minute,bucket={rejected:0,limited:0,oversized:0,invalid:0,byAction:{},byReason:{}});
  bucket.rejected++;
  bucket.byAction[action]=(bucket.byAction[action]||0)+1;
  bucket.byReason[reason]=(bucket.byReason[reason]||0)+1;
  const limited=reason==='rate-limit'||reason==='global-limit';
  if(limited)bucket.limited++;
  if(reason==='oversized')bucket.oversized++;
  if(reason==='invalid-input'||reason==='origin-rejected')bucket.invalid++;
  const sid=typeof id==='string'&&sessionPattern.test(id)?id:null;
  if(limited&&sid){if(observed.has(sid)||observed.size<MAX_OBSERVED)observed.set(sid,minute);else observedOverflowAt=minute}
  recent.push({timestamp:wallNow(),action,reason,sessionId:sid});
  if(recent.length>MAX_RECENT)recent.shift();
 }
 function deny(action,reason,id,ms=1000){
  record(action,reason,id);
  return {allowed:false,status:reason==='duplicate-session'?'session-busy':'rate-limited',retryAfterMs:Math.max(1,Math.ceil(ms))};
 }
 function sweep(t=now()){
  if(t-lastSweep<10000)return;
  lastSweep=t;
  for(const [id,s] of sessions)if(t-s.last>=120000&&s.holdUntil<=t)sessions.delete(id);
 }
 function state(id,t){
  if(typeof id!=='string'||!sessionPattern.test(id))return null;
  let s=sessions.get(id);
  if(!s){if(sessions.size>=MAX_SESSIONS)return null;s={last:t,holdUntil:0,buckets:new Map(),location:null};sessions.set(id,s)}
  s.last=t;return s;
 }
 function bucket(map,name){let list=map.get(name);if(!list){list=[];map.set(name,list)}return list}
 function check(list,t,limit,window,minGap=0){
  while(list.length&&t-list[0]>=window)list.shift();
  let retry=list.length>=limit?list[0]+window-t:0;
  if(list.length&&minGap)retry=Math.max(retry,list.at(-1)+minGap-t);
  return retry;
 }
 function take(action,id){
  const rule=rules[action];if(!rule)throw Error('Unknown rate limit');
  const t=now();sweep(t);
  // Reject a noisy session before charging the shared work budget, so
  // one chat spammer cannot exhaust the entire server's accepted quota.
  let local=null;
  if(rule.limit){
   const s=state(id,t);if(!s)return deny(action,'capacity',id,10000);
   local=bucket(s.buckets,action);
   const retry=check(local,t,rule.limit,rule.window,rule.minGap);
   if(retry>0)return deny(action,'rate-limit',id,retry);
  }
  if(rule.global){
   const list=bucket(global,action),retry=check(list,t,rule.global,rule.globalWindow);
   if(retry>0)return deny(action,'global-limit',id,retry);
   list.push(t);
  }
  if(local)local.push(t);
  return ok;
 }
 function exit(id){
  // Always allow people to leave a call. When excessive, delay only their
  // subsequent queue entry. Stop, report and disconnection remain safe.
  const result=take('next',id);
  if(!result.allowed){const t=now(),s=state(id,t);if(s)s.holdUntil=Math.max(s.holdUntil,t+result.retryAfterMs)}
  return result;
 }
 function join(id){
  const t=now();sweep(t);
  const s=sessions.get(id);
  if(s&&s.holdUntil>t)return deny('next','rate-limit',id,s.holdUntil-t);
  return take('join',id);
 }
 function location(id,anchor){
  const t=now();sweep(t);const s=state(id,t);
  if(!s)return deny('location','capacity',id,10000);
  // Rounded matching anchor and radius held briefly in limiter memory only,
  // never included in security telemetry. First location is free.
  const key=anchor.lat+':'+anchor.lon+':'+anchor.radius;
  if(s.location===key)return ok;
  if(s.location!==null){const result=take('location',id);if(!result.allowed)return result}
  s.location=key;return ok;
 }
 function snapshot(){
  const minute=pruneStats(),totals={rejected:0,limited:0,oversized:0,invalid:0,byAction:{},byReason:{}};
  for(const b of minutes.values()){
   for(const k of ['rejected','limited','oversized','invalid'])totals[k]+=b[k];
   for(const k of ['byAction','byReason'])for(const [name,count] of Object.entries(b[k]))totals[k][name]=(totals[k][name]||0)+count;
  }
  return {startedAt:new Date(startedAt).toISOString(),timestamp:new Date(wallNow()).toISOString(),
   windowMinutes:60,...totals,limitedSessions:observed.size,limitedSessionsCapped:observedOverflowAt>=minute-59,
   recent:recent.slice().reverse().map(r=>({...r,timestamp:new Date(r.timestamp).toISOString()})),
   rules:Object.entries(rules).map(([action,r])=>({action,...r})),transportMaxBytes:131072,maxTransportConnections:200};
 }
 return {take,exit,join,location,record,deny,snapshot,sweep};
}
module.exports={createRateLimits,rules};
