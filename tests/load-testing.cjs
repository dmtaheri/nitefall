'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {parseArgs,runWorkload}=require('../scripts/Run-NitefallLoadTest.cjs');
const {TestClient}=require('../scripts/load-test-client.cjs');
const {readResults,writeResults,blankStage,p95}=require('../load-test-results');
const register=require('../matchmaking'),{createRateLimits}=require('../rate-limits'),{createLocationService}=require('../location-validation'),{createFridaySchedule}=require('../friday-schedule'),{createConnectionStats}=require('../connection-stats'),{attachPacketSecurity}=require('../security');
const {createAdminServer}=require('../admin-server');
const {createAdminStore}=require('../admin-store');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-load-fixture-'));
async function simulated(users,profile){
 let clock=1000,seq=0;const sockets=new Map(),limits=createRateLimits({now:()=>clock}),schedule=createFridaySchedule();schedule.setOverride(true);
 const locations=createLocationService({limits,fetcher:async()=>{throw Error('No network')}});
 const connections=createConnectionStats(),io={of:()=>({sockets}),to:id=>({emit:(e,p)=>sockets.get(id)?.emit(e,p)})};
 function makeClient(id,onEvent){
  let socket,handlers,middleware;
  const client={connected:false,matchId:null,joinAt:null,requestId:0,async connect(){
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
 try{const s=await runWorkload({users,profile,makeClient,delay:async ms=>{clock+=ms}});s.rateLimited=limits.snapshot().limited;s.peakOnline=users;s.peakCalls=Math.floor(users/2);return s}
 finally{console.log=old}
}
async function main(){
 assert.deepEqual(parseArgs(['--suite']),{requested:[10,25,50,100],profile:'load',db:false});
 assert.throws(()=>parseArgs(['https://example.org']));assert.throws(()=>parseArgs(['--users','1000']));assert.throws(()=>new TestClient({port:3000,key:'a'.repeat(64),id:'x'}));
 assert.equal(p95([1,2,3,100]),100);
 // Native client framing exercised with a deterministic WebSocket fixture.
 class MockWS{
  constructor(url){assert.match(url,/^ws:\/\/127\.0\.0\.1:40123\/socket.io/);this.handlers={};this.readyState=1;setImmediate(()=>this.fire('message',{data:'0{"sid":"fixture"}'}))}
  addEventListener(e,cb){this.handlers[e]=cb}
  fire(e,v){this.handlers[e]?.(v)}
  send(raw){if(raw.startsWith('40')){assert.equal(JSON.parse(raw.slice(2)).key,'a'.repeat(64));setImmediate(()=>this.fire('message',{data:'40{"sid":"test"}'}))}
   else if(raw.startsWith('42')){const m=/^42(\d+)(\[.*\])$/.exec(raw);if(m)setImmediate(()=>this.fire('message',{data:'43'+m[1]+'[{"status":"sent"}]'}))}
   else assert.equal(raw,'3')}
  close(){this.readyState=3;this.fire('close')}
 }
 const c=new TestClient({port:40123,key:'a'.repeat(64),id:'fixture',WebSocketClass:MockWS});
 assert.equal((await c.connect()).ok,true);c.ws.fire('message',{data:'2'});assert.equal((await c.ack('chat:send',{})).status,'sent');c.close();
 const ten=await simulated(10,'load'),odd=await simulated(25,'load'),stress=await simulated(100,'stress');
 assert.equal(ten.connected,10);assert.equal(ten.initialMatched,10);assert.equal(ten.errors,0);assert.equal(ten.chatAcked,ten.chatReceived);assert.equal(ten.reconnected,1);assert.ok(ten.nextActions>0);
 assert.equal(odd.initialMatched,24);assert.ok(odd.unmatchedSearches>0);assert.equal(odd.errors,0);
 assert.equal(stress.connected,100);assert.equal(stress.initialMatched,100);assert.ok(stress.expectedRateLimited>0);assert.equal(stress.errors,0);assert.equal(stress.chatAcked,stress.chatReceived);assert.equal(stress.reconnected,10);
 const now=new Date().toISOString(),latest={status:'completed',profile:'load',startedAt:now,updatedAt:now,requested:[10,25],stages:[ten,odd]};
 assert.equal(readResults(root).status,'not-run');writeResults(root,latest);
 const report=readResults(root);assert.equal(report.status,'completed');assert.equal(report.latest.stages.length,2);
 assert.throws(()=>writeResults(root,{...latest,stages:[{...ten,users:10000},odd]}));
 // Reader and writer reconstruct only known fields.
 writeResults(root,{...latest,raw:'PRIVATE_TEST_PAYLOAD',stages:[{...ten,id:'PRIVATE_TEST_PAYLOAD'},odd]});
 assert.ok(!fs.readFileSync(path.join(root,'results.json'),'utf8').includes('PRIVATE_TEST_PAYLOAD'));
 assert.deepEqual(createAdminStore(null,()=>({})).loadTests(),readResults());
 const port=34282,origin='http://127.0.0.1:'+port,password='private-test-password';
 const server=createAdminServer({port,password,store:{loadTests:()=>report}});
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,'127.0.0.1',r)});
 try{
  assert.equal((await fetch(origin+'/api/load-tests')).status,401);
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'},body:JSON.stringify({password})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(origin+'/api/load-tests',{headers:{Cookie:cookie,'X-Forwarded-For':'203.0.113.1'}})).status,403);
  assert.equal((await fetch(origin+'/api/load-tests',{headers:{Cookie:cookie}}).then(r=>r.json())).latest.stages[0].connected,10);
 }finally{await new Promise(r=>server.close(r))}
 const admin=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8'),output={},tables={};
 const $=id=>output[id]||(output[id]={textContent:'',children:[],replaceChildren(...a){this.children=a},append(x){this.children.push(x)}});
 vm.runInNewContext(admin.slice(admin.indexOf('function renderLoadTests('),admin.indexOf('async function loadTests('))+'\nrenderLoadTests(report)',{$,fmt:v=>v==null?'â€”':String(v),dt:v=>v||'â€”',label:v=>String(v),pill:v=>v,element:(tag,text)=>({tag,text,children:[],append(...a){this.children.push(...a)}}),table:(id,cols,rows)=>tables[id]=rows,report});
 assert.equal(output['load-test-metrics'].children.length,6);assert.equal(tables['load-test-stages'].length,2);
 console.log('PASS: bounded local profiles, protocol framing, production matcher/packet guards, 10/25/100 simulated clients, Next/reconnect/chat/signaling/rate limit, safe history, private dashboard route and rendering.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));

