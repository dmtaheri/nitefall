'use strict';
// In-memory aggregate diagnostics, not proof of media delivery or identity.
// Only active server-created matches are tracked. No SDP, ICE candidates,
// addresses, device fingerprints, media or session history are retained.
const {performance}=require('node:perf_hooks');
const failureReasons=new Set(['setup','signaling','timeout','ice-failed','transport-lost','device']);
function createConnectionStats({now=()=>performance.now(),wallNow=Date.now}={}){
 const startedAt=wallNow(),active=new Map();
 const totals={attempts:0,connected:0,failed:0,endedBeforeResult:0,interruptions:0,recovered:0,lost:0};
 const failures=Object.fromEntries([...failureReasons].map(r=>[r,0]));
 let setupMs=0, bothConnected=0, matches=0;
 function matchStart(id,a,b){
  if(active.has(id)||a===b)return;
  const start=now();
  active.set(id,{start,confirmed:false,peers:new Map([[a,{state:'pending'}],[b,{state:'pending'}]])});
  matches++;totals.attempts+=2;
 }
 function observe(id,socketId,event,reason){
  const match=active.get(id),p=match?.peers.get(socketId);
  if(!p)return false;
  if(event==='connected'){
   if(p.state==='pending'){totals.connected++;setupMs+=Math.max(0,now()-match.start)}
   else if(p.state==='interrupted')totals.recovered++;
   else return false;
   p.state='connected';
   if(!match.confirmed&&[...match.peers.values()].every(v=>v.state==='connected')){
    match.confirmed=true;bothConnected++;
   }
   return true;
  }
  if(event==='interrupted'&&p.state==='connected'){
   p.state='interrupted';totals.interruptions++;return true;
  }
  if(event==='failed'&&failureReasons.has(reason)){
   if(p.state==='pending'){totals.failed++;failures[reason]++}
   else if(p.state==='connected'||p.state==='interrupted')totals.lost++;
   else return false;
   p.state='failed';return true;
  }
  return false;
 }
 function matchEnd(id){
  const match=active.get(id);if(!match)return;
  for(const p of match.peers.values())if(p.state==='pending')totals.endedBeforeResult++;
  active.delete(id);
 }
 function snapshot(){
  let pending=0,connectedNow=0,interruptedNow=0;
  for(const match of active.values())for(const p of match.peers.values()){
   if(p.state==='pending')pending++;
   if(p.state==='connected')connectedNow++;
   if(p.state==='interrupted')interruptedNow++;
  }
  const measured=totals.connected+totals.failed;
  return {...totals,matches,bothConnected,pending,connectedNow,interruptedNow,
   successRate:measured?Math.round(1000*totals.connected/measured)/10:null,
   avgSetupMs:totals.connected?Math.round(setupMs/totals.connected):null,
   failures:{...failures},startedAt,timestamp:wallNow()};
 }
 return {matchStart,matchEnd,observe,snapshot};
}
module.exports={createConnectionStats,failureReasons};
