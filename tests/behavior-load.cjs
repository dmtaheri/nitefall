'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {parseArgs,runWorkload}=require('../scripts/Run-NitefallLoadTest.cjs');
const {runBehavior}=require('../scripts/load-test-behavior.cjs');
const {behaviorProfiles}=require('../load-test-results');
const {TestClient}=require('../scripts/load-test-client.cjs');
const {readResults,writeResults,blankStage,p95}=require('../load-test-results');
const register=require('../matchmaking'),{createRateLimits}=require('../rate-limits'),{createLocationService}=require('../location-validation'),{createFridaySchedule}=require('../friday-schedule'),{createConnectionStats}=require('../connection-stats'),{attachPacketSecurity}=require('../security');
const {createAdminServer}=require('../admin-server');
const {createAdminStore}=require('../admin-store');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-load-fixture-'));
async function simulated(users,profile,durationMs=65000){
 let clock=1000,seq=0;const sockets=new Map(),limits=createRateLimits({now:()=>clock}),schedule=createFridaySchedule();schedule.setOverride(true);
 const locations=createLocationService({limits,fetcher:async()=>{throw Error('No network')}});
 const connections=createConnectionStats(),io={of:()=>({sockets}),to:id=>({emit:(e,p)=>sockets.get(id)?.emit(e,p)})};
 function makeClient(id,onEvent){
  let socket,handlers,middleware;
  const client={id,connected:false,matchId:null,joinAt:null,requestId:0,async connect(){
   handlers=new Map();socket={id:'test-'+(++seq),connected:true,data:{sessionId:id,sessionExpiresAt:Date.now()+300000},
    on(e,fn){if(!handlers.has(e))handlers.set(e,[]);handlers.get(e).push(fn)},use(fn){middleware=fn},
    emit(e,p){if(e==='match:found')client.matchId=p.matchId;if(e==='match:ended'&&client.matchId===p.matchId)client.matchId=null;onEvent(e,p,client)},
    disconnect(){client.close()}};
   sockets.set(socket.id,socket);attachPacketSecurity(socket,limits,{clock:()=>clock});locations.attach(socket);register(io,socket,null,{isBlocked:()=>false},{isReady:()=>true,cached:()=>null},null,limits,locations,connections,schedule);client.connected=true;return {ok:true,ms:0};
  },emit(e,d){middleware([e,d],err=>{if(!err)for(const fn of handlers.get(e)||[])fn(d)})},
  async ack(e,d){let r;const reply=x=>r=x;middleware([e,d,reply],err=>{if(!err)for(const fn of handlers.get(e)||[])fn(d,reply)});return {status:r?.status||'timeout',ms:0}},
  close(){if(!client.connected)return;client.connected=false;socket.connected=false;client.matchId=null;client.joinAt=null;sockets.delete(socket.id);for(const fn of handlers.get('disconnect')||[])fn()}};
  return client;
 }
 const old=console.log;console.log=()=>{};
 try{const s=await runBehavior({users,profile,makeClient,durationMs,now:()=>clock,delay:async ms=>{clock+=ms},drop:async peers=>{peers.forEach(c=>c.close());return peers.length}});
 s.rateLimited=limits.snapshot().limited;s.peakOnline=users;s.peakCalls=Math.floor(users/2);
 s.cleanupRemaining=sockets.size+Object.values(register.getInternalCounts()).reduce((a,b)=>a+b,0);
 return s}
 finally{console.log=old}
}

async function main(){
 assert.deepEqual(parseArgs(['--behavior-suite','--clients','10']),{profile:'behavior-suite',requested:[10],db:false,minutes:15});
 assert.equal(parseArgs(['--behavior','endurance','--minutes','30']).minutes,30);
 for(const args of [['--behavior','bad'],['--behavior','refresh','--minutes','15'],['--behavior-suite','--clients','1000'],['--behavior','endurance','--minutes','1'],['--behavior','refresh','https://example.com']])assert.throws(()=>parseArgs(args));
 let byProfile={},history=[];
 for(const profile of behaviorProfiles){
  for(const users of [10,25,100]){
   const s=await simulated(users,profile);
   console.log(profile,users,JSON.stringify({errors:s.errors,timeouts:s.timeouts,rateLimited:s.rateLimited,starts:s.joinAttempts,next:s.nextActions,stops:s.stopActions,cleanup:s.cleanupRemaining,dup:s.duplicateRejected,startLimit:s.startLimitHits,nextLimit:s.nextLimitVerified}));
   assert.equal(s.errors,0,profile+' errors');assert.equal(s.timeouts,0);assert.equal(s.cleanupRemaining,0);
   assert.equal(s.connected,users);
   if(profile==='click-limits'){assert.ok(s.startLimitHits>0);assert.equal(s.nextLimitVerified,1)}else assert.equal(s.rateLimited,0,profile+' throttles');
   if(profile==='rapid-skip')assert.ok(s.nextActions>users);
   if(profile==='start-stop')assert.ok(s.stopActions>=users*8);
   if(profile==='duplicate-tabs')assert.equal(s.duplicateRejected,Math.floor(users/2));
   if(profile==='idle-queue')assert.equal(s.idleVerified,1);
   if(['disconnect','refresh'].includes(profile))assert.equal(s.reconnected,3*Math.max(1,Math.floor(users/10)));
   const time=new Date().toISOString(),run={status:'completed',profile,requested:[users],stages:[s],startedAt:time,updatedAt:time};
   writeResults(root,run,history,byProfile);const r=readResults(root);byProfile=r.byProfile;history=[r.latest,...r.history];
  }
 }
 const long=await simulated(100,'endurance',1800000);
 assert.equal(long.errors,0,'30-minute virtual endurance');assert.equal(long.timeouts,0);assert.equal(long.rateLimited,0);assert.equal(long.cleanupRemaining,0);assert.ok(long.joinAttempts>5000);assert.ok(long.refreshes>0);
 console.log('PASS: 30-minute accelerated endurance, '+long.joinAttempts+' Start actions, '+long.nextActions+' Next actions, '+long.refreshes+' refreshes.');
 assert.equal(Object.keys(byProfile).length,9);
 const admin=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8'),tables={},output={};
 const $=id=>output[id]||(output[id]={textContent:'',children:[],replaceChildren(...a){this.children=a},append(x){this.children.push(x)}});
 vm.runInNewContext(admin.slice(admin.indexOf('function renderLoadTests('),admin.indexOf('async function loadTests('))+'\nrenderLoadTests(report)',{$,fmt:v=>v==null?'—':String(v),dt:v=>v||'—',label:v=>String(v),pill:v=>v,element:(tag,text)=>({tag,text,children:[],append(...a){this.children.push(...a)}}),table:(id,cols,rows)=>tables[id]=rows,report:readResults(root)});
 assert.equal(tables['load-test-behaviors'].length,9);assert.equal(tables['load-test-cleanup'].length,9);
 assert.ok(tables['load-test-behaviors'].every(r=>r[1]==='Passed'));
 console.log('PASS: all 9 behavior profiles with 10/25/100 simulated clients, real matchmaking and rate limits, cleanup, history and dashboard rendering.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
