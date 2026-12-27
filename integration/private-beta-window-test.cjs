'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createFridaySchedule,turnWindow}=require('../friday-schedule');
const {createBetaTurn}=require('../cloudflare-beta');
const {createEventLog}=require('../event-log');
const {createAdminStore}=require('../admin-store');
const {createAdminServer}=require('../admin-server');
const matching=require('../matchmaking');
const vm=require('node:vm'),{EventEmitter}=require('node:events'),{randomUUID}=require('node:crypto');
const config={host:'beta.nitefall.example',invite:'i'.repeat(43),keyId:'a'.repeat(32),key:'b'.repeat(64)};
const response=()=>new Response(JSON.stringify({iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp'],username:'fixture',credential:'fixture'}]}),{status:201});
let time=Date.parse('2026-12-27T12:00:00Z');
const now=()=>time,base=time;
function client(attach,id,relay=true){
 const listeners={};
 const s={id,data:{sessionId:id,sessionExpiresAt:time+7200000,betaRelayRequired:relay},connected:true,on(n,f){listeners[n]=f},disconnect(){this.connected=false;listeners.disconnect?.()}};
 attach(s);
 return {s,call:(data={adultConfirmed:true})=>new Promise(r=>listeners['rtc:credentials'](data,r)),listeners};
}
async function main(){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-beta-window-'));
 try{
 const logger=createEventLog({directory:temp,now});
 const schedule=createFridaySchedule({now,allowBetaTest:true,onBetaEvent:(e,d)=>logger.record(e,null,d)});
 const plain=createFridaySchedule({now});
 assert.throws(()=>plain.startBetaTest(15),e=>e.status===409);
 plain.setOverride(true);assert.equal(turnWindow(plain.snapshot()),null,'development override never enables TURN');
 assert.throws(()=>schedule.setOverride(true),e=>e.status===409);
 assert.throws(()=>createFridaySchedule({now,allowBetaTest:true,onBetaEvent:()=>false}).startBetaTest(15),e=>e.status===409);
 for(const bad of [0,1,14,16,61,'15',null,{},undefined])assert.throws(()=>schedule.startBetaTest(bad),e=>e.status===400);
 let calls=0,ttl;
 const attach=createBetaTurn(config,schedule,{now,fetcher:async(_,o)=>{calls++;ttl=JSON.parse(o.body).ttl;return response()}});
 const before=client(attach,'before');assert.equal((await before.call()).status,'unavailable');
 assert.equal(calls,0);
 const first=schedule.startBetaTest(15);assert.equal(first.scheduledOpen,false);assert.equal(first.matchingOpen,true);assert.equal(first.betaTestUntil,base+900000);
 assert.throws(()=>schedule.startBetaTest(60),e=>e.status===409);
 const a=client(attach,'a');assert.equal((await a.call({})).status,'unavailable');assert.equal((await a.call()).status,'ready');
 assert.equal(ttl,900);assert.equal(a.s.data.betaTurnWindow,turnWindow(first));
 assert.equal((await a.call()).status,'ready');assert.equal(calls,1);
 assert.equal(client(attach,'local',false).listeners['rtc:credentials'],undefined);
 // Manual stop immediately disconnects granted sockets; unrelated sockets remain connected.
 schedule.stopBetaTest();attach.enforce([a.s,before.s],schedule.snapshot());assert.equal(a.s.connected,false);assert.equal(before.s.connected,true);
 assert.equal((await before.call()).status,'unavailable');
 const second=schedule.startBetaTest(30);assert.notEqual(second.betaTestId,first.betaTestId);
 const fresh=client(attach,'a');assert.equal((await fresh.call()).status,'ready');assert.equal(calls,2,'old window credential not reused');
 // A stale grant cannot bypass matchmaking, even if its reported expiry has not passed.
 const handlers={};const stale={id:'stale',data:{sessionId:'stale',betaRelayRequired:true,turnUntil:Date.now()+600000,betaTurnWindow:turnWindow(first)},on(n,f){handlers[n]=f}};
 matching({of:()=>({sockets:new Map()})},stale,null,null,null,null,null,null,null,schedule);
 let joined;handlers['queue:join']({},r=>joined=r);assert.equal(joined.status,'unavailable');
 // A provider response arriving after stop, or after a different window starts, is discarded.
 let release;const slow=createBetaTurn(config,schedule,{now,fetcher:()=>new Promise(r=>release=r)});
 const late=client(slow,'late'),inflight=late.call();schedule.stopBetaTest();schedule.startBetaTest(60);
 release(response());assert.equal((await inflight).status,'unavailable');assert.equal(late.s.data.turnUntil,undefined);
 const third=schedule.snapshot();const timed=client(attach,'timed');assert.equal((await timed.call()).status,'ready');
 time=third.betaTestUntil;const expired=schedule.snapshot();assert.equal(expired.matchingOpen,false);assert.equal(expired.betaTestId,null);
 attach.enforce([timed.s,fresh.s],expired);assert.equal(timed.s.connected,false);assert.equal(fresh.s.connected,false);
 assert.equal(createFridaySchedule({now,allowBetaTest:true}).snapshot().betaTestId,null,'restart clears state');
 // Repeated windows share a bounded beta budget; Friday retains its own budget.
 schedule.startBetaTest(15);for(let i=calls;i<24;i++){const c=client(attach,'budget'+i);assert.equal((await c.call()).status,'ready');c.s.disconnect()}
 assert.equal(calls,24);schedule.stopBetaTest();schedule.startBetaTest(15);
 assert.equal((await client(attach,'over').call()).status,'unavailable');assert.equal(calls,24);
 schedule.stopBetaTest();
 time=Date.parse('2027-01-02T00:55:00Z');assert.throws(()=>schedule.startBetaTest(15),e=>e.status===409);
 time=Date.parse('2027-01-02T01:00:00Z');assert.equal(schedule.snapshot().scheduledOpen,true);assert.throws(()=>schedule.startBetaTest(15),e=>e.status===409);
 assert.equal((await client(attach,'friday').call()).status,'ready');assert.equal(calls,25);
 time=Date.parse('2027-01-02T03:00:00Z');assert.equal(schedule.snapshot().matchingOpen,false);
 const history=await logger.snapshot();
 assert.ok(history.betaActivity.some(e=>e.event==='beta-test-started'&&e.minutes===15));
 assert.ok(history.betaActivity.some(e=>e.event==='beta-test-stopped'));
 assert.ok(history.betaActivity.some(e=>e.event==='beta-test-expired'));
 assert.equal(history.errors,0);
 // Private admin endpoint uses real HTTP and the original session/CSRF guards.
 const port=34126,origin='http://127.0.0.1:'+port,password='fixture-admin-password-123';
 const store=createAdminStore(null,null,null,null,schedule,()=>schedule.snapshot(),null,{allowScheduleOverride:false,allowBetaTest:true,readScheduleActivity:()=>logger.snapshot()});
 const server=createAdminServer({port,password,store});
 await new Promise((r,j)=>server.once('error',j).listen(port,'127.0.0.1',r));
 try{
 const request=(route,body,h={})=>fetch(origin+'/api/'+route,{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body),headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1',...h}}),...(body===undefined?{headers:h}:{})});
 assert.equal((await request('schedule',{action:'start-beta',minutes:'15'})).status,401);
 assert.equal((await request('schedule-activity')).status,401);
 const login=await request('login',{password});assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf,h={Cookie:cookie,'X-CSRF-Token':csrf};
 assert.equal((await request('schedule',{action:'start-beta',minutes:'15'},{Cookie:cookie})).status,403);
 assert.equal((await request('schedule',{enabled:true},h)).status,409);
 assert.equal((await request('schedule',{action:'start-beta',minutes:'15',extra:true},h)).status,400);
 assert.equal((await request('schedule',{action:'start-beta',minutes:'15'},{...h,Origin:'https://wrong.example'})).status,403);
 assert.equal((await request('schedule',{action:'start-beta',minutes:'15'},h)).status,200);
 const state=await (await request('schedule',undefined,h)).json();assert.equal(state.scheduleMode,'beta');assert.ok(state.betaTestUntil);
 assert.equal((await request('schedule',{action:'start-beta',minutes:'30'},h)).status,409);
 assert.equal((await request('schedule',{action:'stop-beta'},h)).status,200);
 assert.equal((await request('schedule',{action:'stop-beta'},h)).status,409);
 const activity=await (await request('schedule-activity',undefined,h)).json();assert.equal(activity.status,'ready');assert.ok(activity.events.length>0);
 assert.equal((await request('schedule-activity',undefined,{...h,'Sec-Fetch-Site':'cross-site'})).status,403);
 }finally{await new Promise(r=>server.close(r))}
 const disabled=createAdminStore(null,null,null,null,plain,()=>{},null,{allowScheduleOverride:false});
 assert.throws(()=>disabled.setSchedule({action:'start-beta',minutes:'15'}),e=>e.status===409);
 // Simulate server-owned match shutdown, including a waiting third tester.
 const closeSchedule=createFridaySchedule({now:()=>base,allowBetaTest:true});
 closeSchedule.startBetaTest(15);
 const closeAttach=createBetaTurn(config,closeSchedule,{now:()=>base,fetcher:async()=>response()});
 const sockets=new Map(),io={of:()=>({sockets}),to:id=>({emit:(...args)=>sockets.get(id)?.emit(...args)})};
 function peer(){
  const socket=new EventEmitter();socket.id=randomUUID();socket.data={sessionId:randomUUID(),betaRelayRequired:true,sessionExpiresAt:base+7200000};socket.connected=true;
  socket.disconnect=()=>{socket.connected=false;sockets.delete(socket.id);socket.emit('disconnect')};
  sockets.set(socket.id,socket);closeAttach(socket);matching(io,socket,null,null,null,null,null,null,null,closeSchedule);return socket;
 }
 const peers=[peer(),peer(),peer()];
 for(const p of peers){
  const auth=await new Promise(r=>p.emit('rtc:credentials',{adultConfirmed:true},r));assert.equal(auth.status,'ready');
  // The matchmaking fixture uses real Date.now; avoid coupling this test to wall-clock dates.
  p.data.turnUntil=Date.now()+600000;
  let result;p.emit('queue:join',{lat:39,lon:-77,radius:25,adultConfirmed:true,requestId:1},r=>result=r);
  assert.ok(['waiting','matched'].includes(result.status));
 }
 assert.equal(matching.getStats(io).conversations,1);assert.equal(matching.getStats(io).waiting,1);
 closeSchedule.stopBetaTest();matching.drainClosedQueue(io,null,closeSchedule.snapshot());closeAttach.enforce(sockets.values(),closeSchedule.snapshot());
 assert.equal(matching.getStats(io).conversations,0);assert.equal(matching.getStats(io).waiting,0);assert.equal(sockets.size,0);
 // Actual dashboard renderer, using a tiny DOM fixture and no live admin.
 const js=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8');
 const ui=js.slice(js.indexOf('let scheduleTicket='),js.indexOf('let connectionTicket='));
 const nodes=new Map(),element=()=>({append(){},replaceChildren(){},addEventListener(){},value:'30'});
 const context={$:id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id)},element,csrf:'fixture',activeTab:'schedule',generation:1,confirm:()=>true,notice(){},api:async()=>({})};
 vm.createContext(context);vm.runInContext(ui,context);
 const render=state=>{context.state=state;vm.runInContext('renderSchedule(state)',context)};
 render({...schedule.snapshot(),scheduleMode:'beta'});
 assert.equal(nodes.get('schedule-enable').disabled,false);assert.equal(nodes.get('schedule-duration-label').hidden,false);
 render({...schedule.snapshot(),scheduleMode:'disabled'});
 assert.equal(nodes.get('schedule-enable').disabled,true);assert.equal(nodes.get('schedule-duration-label').hidden,true);
 render({...schedule.snapshot(),scheduleMode:'development'});
 assert.equal(nodes.get('schedule-enable').textContent,'Enable 1-hour test');
 console.log('PASS: private beta duration, expiry, stop, restart, normal Friday separation, authenticated admin/CSRF, activity logging, TURN cutoff and weekly budget, stale grant and late provider rejection.');
 }finally{fs.rmSync(temp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
