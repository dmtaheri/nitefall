'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {blankStage,p95,behaviorProfiles}=require('../load-test-results');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function runBehavior({users,profile,makeClient,delay=sleep,now=()=>performance.now(),stop=()=>false,drop,onProgress=()=>{},durationMs=900000}){
 if(!behaviorProfiles.includes(profile))throw Error('Unknown behavior');
 const s=blankStage(users,profile),lat={connect:[],join:[],match:[],chat:[]};
 let sequence=0,started=now(),lastProgress=started;
 const primaryCount=profile==='duplicate-tabs'?Math.ceil(users/2):users;
 const ids=Array.from({length:primaryCount},()=>randomUUID());
 function event(e,d,c){
  if(e==='match:found'){if(c.joinAt!==null){lat.match.push(Math.max(0,now()-c.joinAt));s.matchedSearches++;c.joinAt=null}if(c.secondary)s.errors++}
  if(e==='match:ended')s.peerEnds++;
  if(e==='chat:message'&&typeof d?.text==='string'&&d.text.startsWith('nitefall-test-'))s.chatReceived++;
 }
 const primaries=ids.map(id=>makeClient(id,event));
 const secondary=profile==='duplicate-tabs'?ids.slice(0,Math.floor(users/2)).map(id=>{const c=makeClient(id,event);c.secondary=true;return c}):[];
 const all=[...primaries,...secondary];
 function fail(r){if(r.status==='timeout')s.timeouts++;else s.errors++}
 async function connect(c,re=false){if(re)s.reconnectAttempts++;else s.connectAttempts++;const r=await c.connect();if(r.ok){lat.connect.push(r.ms);if(re)s.reconnected++;else s.connected++}else s.errors++}
 async function join(c,{city='Bethesda, MD',radius=25,expected=[]}={}){
  if(!c.connected){s.errors++;return 'disconnected'}
  s.joinAttempts++;c.joinAt=now();
  const r=await c.ack('queue:join',{source:'manual',city,radius,adultConfirmed:true,requestId:++c.requestId});
  if(['waiting','matched'].includes(r.status)){s.joinAccepted++;lat.join.push(r.ms)}
  else{s.joinRejected++;c.joinAt=null;if(r.status==='already-matched'&&c.matchId&&!c.secondary)s.raceRejections++;else if(expected.includes(r.status)){if(r.status==='rate-limited')s.expectedRateLimited++;else if(r.status==='session-busy')s.duplicateRejected++;else s.raceRejections++}else fail(r)}
  return r.status;
 }
 async function joins(peers,options){await Promise.all(peers.map(c=>join(c,options)));await delay(250)}
 function leave(c,reason){if(!c.connected)return;if(reason==='next')s.nextActions++;else s.stopActions++;c.emit('queue:leave',{reason});c.matchId=null;c.joinAt=null}
 function finishSearch(){s.unmatchedSearches+=all.filter(c=>c.joinAt!==null).length;all.forEach(c=>c.joinAt=null)}
 async function cycle(peers,reason,pause){
  // Snapshot the active cohort before sends: simultaneous peer exits can race.
  const active=peers.filter(c=>c.connected&&c.matchId);
  const idle=peers.filter(c=>c.connected&&!c.matchId);
  active.forEach(c=>leave(c,reason));idle.forEach(c=>leave(c,'stop'));
  await delay(150);await joins(peers.filter(c=>c.connected&&!c.matchId));
  await delay(pause);
 }
 async function recover(peers,forced){
  const chosen=[],seen=new Set();
  for(const c of peers.filter(c=>c.connected&&c.matchId).concat(peers.filter(c=>c.connected&&!c.matchId))){if(c.matchId&&seen.has(c.matchId))continue;chosen.push(c);if(c.matchId)seen.add(c.matchId);if(chosen.length>=Math.max(1,Math.floor(peers.length/10)))break}
  const oldMatches=chosen.map(c=>c.matchId).filter(Boolean);
  const before=s.peerEnds;
  if(forced){if(!drop)throw Error('Missing disconnect harness');s.forcedDisconnects+=await drop(chosen)}
  else{chosen.forEach(c=>c.close());s.refreshes+=chosen.length}
  await delay(500);
  if(chosen.some(c=>c.connected))s.errors++;
  if(oldMatches.length&&(s.peerEnds===before||peers.some(c=>c.matchId&&oldMatches.includes(c.matchId))))s.errors++;
  await Promise.all(chosen.map(c=>connect(c,true)));
  await delay(500);
  await joins(peers.filter(c=>c.connected&&!c.matchId));
 }
 async function chat(peers){await Promise.all(peers.filter(c=>c.connected&&c.matchId).map(async c=>{s.chatAttempts++;const r=await c.ack('chat:send',{matchId:c.matchId,text:'nitefall-test-'+(++sequence)});if(r.status==='sent'){s.chatAcked++;lat.chat.push(r.ms)}else fail(r)}))}
 try{
  for(let i=0;i<all.length&&!stop();i+=10){await Promise.all(all.slice(i,i+10).map(c=>connect(c)));await delay(80)}
  if(stop())return s;
  if(profile==='click-limits'){
   const [a,b,c,d]=primaries;
   await joins([a,b]);s.initialMatched=primaries.filter(c=>c.matchId).length;
   // First Next exits safely. Match a different peer; a second exit inside
   // the minimum gap must still end the call and throttle the next Start.
   leave(a,'next');await delay(20);await Promise.all([join(a),join(c)]);await delay(20);
   if(!a.matchId||!c.matchId)s.errors++;
   const previous=c.matchId;leave(a,'next');await delay(20);
   const limited=await join(a,{expected:['rate-limited']});
   if(limited==='rate-limited'&&!c.matchId&&previous)s.nextLimitVerified=1;else s.errors++;
   // One user clicks Start repeatedly; this is intentionally excessive.
   for(let i=0;i<96&&!stop();i+=8){
    const replies=await Promise.all(Array.from({length:8},()=>join(d,{expected:['rate-limited','already-matched']})));
    s.startLimitHits+=replies.filter(x=>x==='rate-limited').length;
   }
   if(!s.startLimitHits)s.errors++;
  }else if(profile==='idle-queue'){
   const idle=primaries.at(-1),others=primaries.slice(0,-1);
   await joins(others);const result=await join(idle,{city:'Baltimore, MD',radius:5});
   s.initialMatched=others.filter(c=>c.matchId).length;
   await delay(30000);
   if(result==='waiting'&&!idle.matchId&&idle.connected)s.idleVerified=1;else s.errors++;
   s.idleWaitMs=30000;leave(idle,'stop');await delay(150);
  }else{
   await joins(primaries);
   s.initialMatched=primaries.filter(c=>c.matchId).length;
   if(s.initialMatched!==2*Math.floor(primaries.length/2))s.errors++;
   if(profile==='duplicate-tabs'){
    // With an odd primary count one primary is waiting, also an active session.
    for(const c of secondary){s.duplicateAttempts++;await join(c,{expected:['session-busy']})}
    if(s.duplicateRejected!==secondary.length||secondary.some(c=>c.matchId))s.errors++;
   }else if(profile==='rapid-skip'){
    for(const pacing of [600,1200,2200])for(let i=0;i<3&&!stop();i++)await cycle(primaries,'next',pacing);
   }else if(profile==='start-stop'){
    for(let i=0;i<8&&!stop();i++)await cycle(primaries,'stop',650);
   }else if(profile==='refresh'||profile==='disconnect'){
    for(let i=0;i<3&&!stop();i++){await recover(primaries,profile==='disconnect');await delay(650)}
    if(s.reconnected!==s.reconnectAttempts||!s.reconnected)s.errors++;
    if(!primaries.some(c=>c.matchId))s.errors++;
   }else if(profile==='endurance'){
    let round=0;
    // Bound sustained joins to well below production global ceilings.
    const groupSize=Math.min(10,Math.max(2,Math.floor(users/2)));
    while(!stop()&&now()-started<durationMs){
     const group=Array.from({length:groupSize},(_,j)=>primaries[(round*groupSize+j)%users]);
     await chat(group);await cycle(group,round%3===0?'stop':'next',1400);
     if(++round%30===0&&!stop())await recover(primaries,false);
     if(now()-lastProgress>=15000){lastProgress=now();onProgress({elapsedMs:now()-started,joinAttempts:s.joinAttempts,nextActions:s.nextActions,errors:s.errors,timeouts:s.timeouts})}
    }
   }
  }
  await delay(250);finishSearch();
  if(s.chatAcked!==s.chatReceived)s.errors++;
  s.connectP95Ms=p95(lat.connect);s.joinP95Ms=p95(lat.join);s.matchP95Ms=p95(lat.match);s.chatP95Ms=p95(lat.chat);
  return s;
 }finally{all.forEach(c=>c.close())}
}
module.exports={runBehavior};
