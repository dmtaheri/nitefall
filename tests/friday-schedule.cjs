'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {fridayWindow,createFridaySchedule}=require('../friday-schedule');
const register=require('../matchmaking');
const {createAdminStore}=require('../admin-store');
const {createAdminServer}=require('../admin-server');
const iso=s=>Date.parse(s);
for(const [before,start,end,next] of [
 ['2026-12-25T23:59:59Z','2026-12-26T01:00:00Z','2026-12-26T03:00:00Z','2027-01-02T01:00:00Z'],
 ['2026-07-10T23:59:59Z','2026-07-11T00:00:00Z','2026-07-11T02:00:00Z','2026-07-18T00:00:00Z'],
 ['2026-03-06T23:59:59Z','2026-03-07T01:00:00Z','2026-03-07T03:00:00Z','2026-03-14T00:00:00Z'],
 ['2026-10-30T23:59:59Z','2026-10-31T00:00:00Z','2026-10-31T02:00:00Z','2026-11-07T01:00:00Z']
]){
 assert.equal(fridayWindow(iso(before)).scheduledOpen,false);
 assert.equal(fridayWindow(iso(before)).start,iso(start));
 assert.equal(fridayWindow(iso(start)).scheduledOpen,true);
 assert.equal(fridayWindow(iso(end)-1).scheduledOpen,true);
 assert.equal(fridayWindow(iso(end)).scheduledOpen,false);
 assert.equal(fridayWindow(iso(end)).start,iso(next));
}
let now=iso('2026-12-25T23:00:00Z');
const schedule=createFridaySchedule({now:()=>now});
assert.equal(schedule.snapshot().matchingOpen,false);
assert.throws(()=>schedule.setOverride('true'));
schedule.setOverride(true);
assert.equal(schedule.snapshot().testUntil,now+3600000);
now+=3599999;assert.equal(schedule.snapshot().matchingOpen,true);
now+=1;assert.equal(schedule.snapshot().matchingOpen,false);
assert.equal(schedule.snapshot().testUntil,null);
assert.equal(createFridaySchedule({now:()=>now}).snapshot().matchingOpen,false);
const sockets=new Map(),io={of:()=>({sockets}),to:id=>({emit:(...a)=>sockets.get(id)?.emit(...a)})};
const ended=[],analytics={searchStart(){},searchEnd(id){ended.push(id)},matchStart(){},matchEnd(){}};
function client(){
 const handlers={},events=[],socket={id:randomUUID(),data:{sessionId:randomUUID()},on:(n,f)=>handlers[n]=f,emit:(...a)=>events.push(a)};
 sockets.set(socket.id,socket);register(io,socket,null,null,null,analytics,null,null,null,schedule);
 let serial=0;
 const call=(n,d)=>{let r;handlers[n](d,v=>r=v);return r};
 return {socket,events,join(extra={}){return call('queue:join',{lat:39,lon:-77.1,radius:25,adultConfirmed:true,requestId:++serial,...extra})},
  match(){return events.filter(e=>e[0]==='match:found').at(-1)?.[1].matchId},
  chat(matchId){return call('chat:send',{matchId,text:'hello'})},
  leave(){handlers['queue:leave']({reason:'stop'})},disconnect(){sockets.delete(socket.id);handlers.disconnect()}};
}
const a=client(),b=client(),c=client();
assert.equal(a.join({eventMode:false,override:true,now:0}).status,'schedule-closed');
assert.equal(register.getStats(io).waiting,0);
now=iso('2026-12-26T01:00:00Z');
assert.equal(a.join().status,'waiting');assert.equal(b.join().status,'matched');
assert.equal(c.join().status,'waiting');
now=iso('2026-12-26T03:00:00Z');
register.drainClosedQueue(io,analytics,schedule.snapshot());
assert.equal(register.getStats(io).waiting,0);assert.equal(register.getStats(io).conversations,1);
assert.equal(c.events.at(-1)[0],'queue:schedule-closed');
assert.equal(a.chat(a.match()).status,'sent','existing chat continues at close');
a.leave();assert.equal(b.join().status,'schedule-closed');
schedule.setOverride(true);
assert.equal(a.join().status,'waiting');assert.equal(b.join().status,'matched');
assert.equal(c.join().status,'waiting');schedule.setOverride(false);register.drainClosedQueue(io,analytics,schedule.snapshot());
assert.equal(register.getStats(io).waiting,0);assert.equal(register.getStats(io).conversations,1);
a.leave();
schedule.setOverride(true);assert.equal(c.join().status,'waiting');
now+=3600000;assert.equal(a.join().status,'schedule-closed');assert.equal(register.getStats(io).waiting,0);
now=iso('2027-01-02T01:00:00Z');
assert.equal(c.join().status,'waiting');
now=iso('2027-01-09T01:00:00Z');
assert.equal(a.join().status,'waiting','old queue drained after missed boundary');
assert.equal(c.events.at(-1)[0],'queue:schedule-closed');
a.disconnect();b.disconnect();c.disconnect();
console.log('PASS: winter/summer DST, exact start/end, weekly rollover, server-only enforcement, override expiry/reset, queue closure, stale search and active chats.');
(async()=>{
 const port=34003,origin='http://127.0.0.1:'+port,password='test-password-1234567890';
 now=iso('2026-12-28T15:00:00Z');
 const store=createAdminStore(null,null,null,null,schedule,()=>schedule.snapshot());
 const server=createAdminServer({password,store,port});
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,'127.0.0.1',r)});
 try{
 const req=(method,body,headers={})=>fetch(origin+'/api/schedule',{method,headers:{...headers,...(body!==undefined?{'Content-Type':'application/json','X-Nitefall-Admin':'1',Origin:origin}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 assert.equal((await req('GET')).status,401);
 assert.equal((await req('POST',{enabled:true})).status,401);
 const login=await fetch(origin+'/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-Nitefall-Admin':'1',Origin:origin},body:JSON.stringify({password})});
 const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
 assert.equal((await req('POST',{enabled:true},{Cookie:cookie})).status,403);
 const h={Cookie:cookie,'X-CSRF-Token':csrf};
 assert.equal((await req('POST',{enabled:'true'},h)).status,400);
 assert.equal((await req('POST',{enabled:true,extra:true},h)).status,400);
 const open=await req('POST',{enabled:true},h);assert.equal(open.status,200);assert.equal((await open.json()).matchingOpen,true);
 const state=await req('GET',undefined,{Cookie:cookie});assert.equal((await state.json()).testUntil,now+3600000);
 assert.equal((await req('GET',undefined,{Cookie:cookie,'Sec-Fetch-Site':'cross-site'})).status,403);
 const closed=await req('POST',{enabled:false},h);assert.equal((await closed.json()).matchingOpen,false);
 console.log('PASS: local-only admin override, authentication, CSRF, strict payload validation and restore.');
 }finally{await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
