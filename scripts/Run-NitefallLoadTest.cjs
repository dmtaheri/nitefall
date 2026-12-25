'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const {fork}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {root,sizes,behaviorProfiles,readResults,writeResults,blankStage,p95}=require('../load-test-results');
const {readRuntimeConfig,assertDatabaseIdentity}=require('../runtime-config');
const {TestClient}=require('./load-test-client.cjs');
const {runBehavior}=require('./load-test-behavior.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let cancelled=false,activeChild=null;
function parseArgs(args){
 if(args.includes('--behavior')||args.includes('--behavior-suite')){
  let profile,clients=100,minutes=15,db=false,seen=new Set();
  for(let i=0;i<args.length;i++){
   const key=args[i];if(seen.has(key))throw Error('Repeated option');seen.add(key);
   if(key==='--behavior'&&!profile&&behaviorProfiles.includes(args[i+1]))profile=args[++i];
   else if(key==='--behavior-suite'&&!profile)profile='behavior-suite';
   else if(key==='--clients'&&sizes.includes(Number(args[i+1])))clients=Number(args[++i]);
   else if(key==='--minutes'&&[15,30].includes(Number(args[i+1])))minutes=Number(args[++i]);
   else if(key==='--db-probe')db=true;
   else throw Error('Use --behavior NAME or --behavior-suite [--clients 10|25|50|100] [--minutes 15|30 for endurance]');
  }
  if(!profile||(seen.has('--minutes')&&profile!=='endurance'))throw Error('Minutes only applies to endurance');
  return {profile,requested:[clients],db,minutes};
 }
 let profile='load',requested=[10],db=false,selected=false;
 for(let i=0;i<args.length;i++){
  if(args[i]==='--db-probe'&&!db){db=true;continue}
  if(selected)throw Error('Choose one test size or profile');
  if(args[i]==='--suite'){requested=sizes.slice();selected=true;continue}
  if(args[i]==='--stress'){requested=[100];profile='stress';selected=true;continue}
  if(args[i]==='--users'&&sizes.includes(Number(args[i+1]))){requested=[Number(args[++i])];selected=true;continue}
  throw Error('Usage: node scripts/Run-NitefallLoadTest.cjs [--users 10|25|50|100 | --suite | --stress] [--db-probe]');
 }
 return {profile,requested,db};
}
async function runWorkload({users,profile,makeClient,delay=sleep,stop=()=>cancelled}){
 const s=blankStage(users,profile),lat={connect:[],join:[],match:[],chat:[]};
 let sequence=0;
 function onEvent(event,data,client){
  if(event==='match:found'&&client.joinAt!==null){lat.match.push(Math.max(0,performance.now()-client.joinAt));s.matchedSearches++;client.joinAt=null}
  if(event==='chat:message'&&typeof data?.text==='string'&&data.text.startsWith('nitefall-test-'))s.chatReceived++;
 }
 const peers=Array.from({length:users},()=>makeClient(randomUUID(),onEvent));
 function fail(result,expected=false){if(result.status==='rate-limited'){if(expected)s.expectedRateLimited++;else s.errors++}else if(result.status==='timeout')s.timeouts++;else s.errors++}
 async function connect(c,reconnect=false){
  if(reconnect)s.reconnectAttempts++;else s.connectAttempts++;
  const r=await c.connect();
  if(r.ok){lat.connect.push(r.ms);if(reconnect)s.reconnected++;else s.connected++}
  else s.errors++;
 }
 async function send(c,burst=false){
  if(!c.connected||!c.matchId)return;
  s.chatAttempts++;const r=await c.ack('chat:send',{matchId:c.matchId,text:'nitefall-test-'+(++sequence)});
  if(r.status==='sent'){s.chatAcked++;lat.chat.push(r.ms)}else fail(r,burst);
 }
 const rounds=profile==='stress'?8:3;
 try{
  // Fixed batches of 10 concurrent connections; no public target, max 100.
  for(let i=0;i<peers.length&&!stop();i+=10){await Promise.all(peers.slice(i,i+10).map(c=>connect(c)));await delay(80)}
  for(let round=0;round<rounds&&!stop();round++){
   const available=peers.filter(c=>c.connected&&!c.matchId);
   await Promise.all(available.map(async c=>{
    c.joinAt=performance.now();s.joinAttempts++;
    const r=await c.ack('queue:join',{source:'manual',city:'Bethesda, MD',radius:25,adultConfirmed:true,requestId:++c.requestId});
    if(['waiting','matched'].includes(r.status)){s.joinAccepted++;lat.join.push(r.ms)}
    else{s.joinRejected++;c.joinAt=null;fail(r)}
   }));
   await delay(300);
   if(round===0)s.initialMatched=peers.filter(c=>c.matchId).length;
   const matched=peers.filter(c=>c.connected&&c.matchId);
   s.unmatchedSearches+=available.filter(c=>c.joinAt!==null).length;
   for(const c of available)c.joinAt=null;
   await Promise.all(matched.map(async c=>{
    await send(c);
    if(c.matchId){s.signalAttempts++;const r=await c.ack('rtc:signal',{matchId:c.matchId,description:{type:'offer',sdp:'synthetic-test-sdp'}});if(r.status==='relayed')s.signalRelayed++;else fail(r)}
   }));
   if(profile==='stress'&&round===0&&matched[0]){
     // Small intentional five-message burst to confirm the actual per-session limit.
     await Promise.all(Array.from({length:5},()=>send(matched[0],true)));
   }
   await delay(1000);
   if(round===rounds-1)break;
   // Simulate Next on active pairs and clear any outstanding search.
   for(const c of peers)if(c.connected){if(c.matchId)s.nextActions++;c.emit('queue:leave',{reason:c.matchId?'next':'stop'});c.matchId=null;c.joinAt=null}
   await delay(300);
   if(round===0){
    const reconnecting=peers.filter(c=>c.connected).slice(0,Math.max(1,Math.floor(users/10)));
    reconnecting.forEach(c=>c.close());await delay(300);
    await Promise.all(reconnecting.map(c=>connect(c,true)));
   }
   await delay(300);
  }
  await delay(200); // let final relay events reach clients before sampling
  if(!stop()&&s.initialMatched!==2*Math.floor(s.connected/2))s.errors++;
  if(!stop()&&s.chatAcked!==s.chatReceived)s.errors++;
  if(!stop()&&profile==='stress'&&s.expectedRateLimited===0)s.errors++;
  s.connectP95Ms=p95(lat.connect);s.joinP95Ms=p95(lat.join);s.matchP95Ms=p95(lat.match);s.chatP95Ms=p95(lat.chat);
  return s;
 }finally{peers.forEach(c=>c.close())}
}
function waitMessage(child,type,ms){
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{clearTimeout(timer);child.off('message',message);child.off('exit',exit);child.off('error',exit)};
  const message=m=>{if(m?.type===type){cleanup();resolve(m)}};
  const exit=()=>{cleanup();reject(Error('startup'))};
  const timer=setTimeout(()=>{cleanup();reject(Error('timeout'))},ms);
  child.on('message',message);child.once('exit',exit);child.once('error',exit);
 });
}
async function dbProbe(){
 // Only the local Nitefall DB, never a remote service; read-only SELECT 1.
 if(process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='nitefall'||process.env.PGUSER!=='nitefall_app'||!process.env.PGPASSWORD)return {dbSamples:0,dbFailures:10,dbP95Ms:null};
 let pool;const times=[];let dbFailures=0;
 try{
  const config=readRuntimeConfig();if(config.name!=='development')throw Error('Development-only database probe');
  const {Pool}=require('pg');pool=new Pool({...config.db,max:5,connectionTimeoutMillis:3000,statement_timeout:3000,query_timeout:4000});
  pool.on('error',()=>{});
  await assertDatabaseIdentity(pool,config);
  await Promise.all(Array.from({length:10},async()=>{const t=performance.now();try{await pool.query('SELECT 1');times.push(performance.now()-t)}catch{dbFailures++}}));
 }catch{dbFailures=10}finally{if(pool)await pool.end().catch(()=>{})}
 return {dbSamples:times.length,dbFailures,dbP95Ms:p95(times)};
}
async function runStage(users,profile,db,minutes=15,onProgress=()=>{}){
 const start=performance.now();let s=blankStage(users,profile),child;
 try{
  if(typeof WebSocket!=='function')throw Error('startup');
  const key=randomBytes(32).toString('hex');
  // Do not pass database credentials or secrets into the test server.
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^PG|^NITEFALL_|^NODE_OPTIONS$/i.test(k)));
  child=fork(path.join(__dirname,'load-test-server.cjs'),[],{env:{...env,NITEFALL_TEST_KEY:key,NITEFALL_TEST_PROFILE:profile},execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  activeChild=child;
  const {port}=await waitMessage(child,'ready',10000);
  if(!Number.isInteger(port)||port<1024||[3000,3001,3100,3101,5432,55432].includes(port))throw Error('startup');
  const options={users,profile,makeClient:(id,onEvent)=>new TestClient({port,key,id,onEvent}),stop:()=>cancelled,durationMs:minutes*60000,onProgress,
   drop:async peers=>{const reply=waitMessage(child,'dropped',5000);child.send({type:'drop',ids:peers.map(c=>c.id)});return (await reply).count}};
  s=await (behaviorProfiles.includes(profile)?runBehavior(options):runWorkload(options));
  if(cancelled)throw Error('cancelled');
  // Allow transport disconnect handlers to drain before testing raw state.
  for(let i=0;i<10;i++){
   await sleep(200);
   const measurement=waitMessage(child,'snapshot',5000);child.send({type:'snapshot'});
   Object.assign(s,(await measurement).metrics);
   if(s.cleanupRemaining===0)break;
  }
  if(s.cleanupRemaining!==0)s.errors++;
  if(profile!=='click-limits'&&profile!=='stress'&&s.rateLimited>0)s.errors++;
  if(profile==='disconnect'&&s.forcedDisconnects!==s.reconnectAttempts)s.errors++;
  if(db)Object.assign(s,await dbProbe());
 }catch(e){s.status='failed';s.error=cancelled?'cancelled':['startup','timeout'].includes(e.message)?e.message:'test-error';s.errors++}
 finally{
  if(child){try{if(child.connected)child.disconnect();child.kill()}catch{}}
  activeChild=null;s.durationMs=performance.now()-start;
 }
 return s;
}
async function main(){
 const {requested,profile,db,minutes}=parseArgs(process.argv.slice(2));
 fs.mkdirSync(root,{recursive:true});if(fs.lstatSync(root).isSymbolicLink())throw Error('Unsafe results folder');
 const lock=path.join(root,'run.lock');let fd;
 try{fd=fs.openSync(lock,'wx');fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd)}
 catch{throw Error('A load test is already running, or an interrupted run left run.lock. See instructions.')}
 const selected=profile==='behavior-suite'?behaviorProfiles.filter(p=>p!=='endurance'):[profile];
 try{
  console.log('Isolated Nitefall load test. No production sessions, video or external targets.');
  for(const current of selected){
   if(cancelled)break;
   const prior=readResults(),history=[...(prior.latest&&prior.latest.status!=='running'?[prior.latest]:[]),...prior.history].slice(0,20);
   const startedAt=new Date().toISOString();const latest={status:'running',profile:current,startedAt,updatedAt:startedAt,requested,stages:[],progress:{}};
   const save=()=>{latest.updatedAt=new Date().toISOString();writeResults(root,latest,history,prior.byProfile||{})};
   save();
   for(const users of requested){
    if(cancelled)break;console.log('Testing '+users+' simulated clients ('+current+')...');
    const stage=await runStage(users,current,db,minutes,p=>{latest.progress=p;save();console.log('Progress:',Math.round(p.elapsedMs/1000)+'s',p.joinAttempts+' starts',p.nextActions+' next')});
    latest.stages.push(stage);latest.progress={};save();
    console.log(JSON.stringify({profile:current,users,status:stage.status,connected:stage.connected,starts:stage.joinAttempts,next:stage.nextActions,stops:stage.stopActions,cleanupRemaining:stage.cleanupRemaining,matchP95Ms:stage.matchP95Ms,errors:stage.errors,timeouts:stage.timeouts}));
    if(stage.status==='failed')break;
   }
   latest.status=cancelled?'cancelled':latest.stages.every(x=>x.status==='completed')&&latest.stages.length===requested.length?'completed':latest.stages.some(x=>x.status==='completed')?'partial':'failed';save();
   if(latest.status!=='completed'||latest.stages.some(x=>x.errors||x.timeouts||x.dbFailures))process.exitCode=1;
  }
  console.log('Results saved. Open Load Testing in the private admin dashboard.');
 }finally{fs.rmSync(lock,{force:true})}
}
if(require.main===module){
 process.once('SIGINT',()=>{cancelled=true;activeChild?.kill()});
 process.once('SIGTERM',()=>{cancelled=true;activeChild?.kill()});
 main().catch(e=>{console.error(e.message);process.exitCode=1});
}
module.exports={parseArgs,runWorkload};
