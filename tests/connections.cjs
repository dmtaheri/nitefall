'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createConnectionStats}=require('../connection-stats');
const {createRateLimits}=require('../rate-limits');
const register=require('../matchmaking');
const {createAdminServer}=require('../admin-server');
const {createAdminStore}=require('../admin-store');
let t=0;
const metrics=createConnectionStats({now:()=>t,wallNow:()=>t});
const limits=createRateLimits({now:()=>t,wallNow:()=>t});
const sockets=new Map(),io={of:()=>({sockets}),to:id=>({emit:(...a)=>sockets.get(id)?.emit(...a)})};
function client(){
 const handlers={},events=[],socket={id:randomUUID(),data:{sessionId:randomUUID()},on:(n,f)=>handlers[n]=f,emit:(...args)=>events.push(args)};
 sockets.set(socket.id,socket);register(io,socket,null,null,null,null,limits,null,metrics);
 let serial=0;
 function call(n,data){let r;handlers[n](data,v=>r=v);return r}
 return {socket,events,call,join(){return call('queue:join',{lat:39,lon:-77.1,radius:25,adultConfirmed:true,requestId:++serial})},
   match(){return events.filter(e=>e[0]==='match:found').at(-1)[1].matchId},
   report(event,reason,matchId=this.match()){return call('rtc:status',{matchId,event,reason})},
   leave(){handlers['queue:leave']({reason:'stop'})},
   disconnect(){sockets.delete(socket.id);handlers.disconnect()}};
}
const a=client(),b=client(),c=client();
assert.equal(a.join().status,'waiting');assert.equal(b.join().status,'matched');
const id=a.match();
assert.equal(metrics.snapshot().pending,2);
assert.equal(c.report('connected',undefined,id).status,'not-matched');
assert.equal(a.report('connected',undefined,randomUUID()).status,'not-matched');
assert.equal(a.report('failed','arbitrary IP 192.0.2.1').status,'invalid-status');
t=1000;assert.equal(a.report('connected').status,'recorded');
assert.equal(a.report('connected').status,'ignored');
t=3000;assert.equal(b.report('connected').status,'recorded');
assert.equal(metrics.snapshot().avgSetupMs,2000);assert.equal(metrics.snapshot().bothConnected,1);
assert.equal(a.report('interrupted').status,'recorded');assert.equal(a.report('interrupted').status,'ignored');
assert.equal(a.report('connected').status,'recorded');assert.equal(metrics.snapshot().recovered,1);
assert.equal(a.report('failed','transport-lost').status,'recorded');
assert.equal(a.report('failed','transport-lost').status,'ignored');
assert.equal(metrics.snapshot().lost,1);assert.equal(metrics.snapshot().failed,0);
a.leave();assert.equal(metrics.snapshot().connectedNow,0);
assert.equal(b.report('connected').status,'not-matched');
t=4000;assert.equal(a.join().status,'waiting');assert.equal(b.join().status,'matched');
assert.equal(a.report('failed','timeout').status,'recorded');
b.disconnect();
const s=metrics.snapshot();
assert.equal(s.attempts,4);assert.equal(s.connected,2);assert.equal(s.failed,1);assert.equal(s.endedBeforeResult,1);
assert.equal(s.pending,0);assert.equal(s.successRate,66.7);assert.equal(s.failures.timeout,1);
assert.ok(!JSON.stringify(s).includes(a.socket.id));assert.ok(!JSON.stringify(s).includes(id));
for(let i=0;i<290;i++)c.report('connected',undefined,id);
let rateLimited=false;
for(let i=0;i<20;i++)if(c.report('connected',undefined,id).status==='rate-limited')rateLimited=true;
assert.ok(rateLimited);
a.disconnect();c.disconnect();
assert.equal(createConnectionStats().snapshot().attempts,0);
console.log('PASS: match-scoped outcome telemetry, duplicate/stale/spoof rejection, timeouts, recovery/loss, early exits, privacy, quotas and reset.');
(async()=>{
 const port=34002,origin='http://127.0.0.1:'+port,password='test-password-1234567890';
 const store=createAdminStore(null,null,null,()=>metrics.snapshot());
 const server=createAdminServer({password,store,port});
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,'127.0.0.1',r)});
 try{
  assert.equal((await fetch(origin+'/api/connections')).status,401);
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-Nitefall-Admin':'1',Origin:origin},body:JSON.stringify({password})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const result=await fetch(origin+'/api/connections',{headers:{Cookie:cookie}});
  assert.equal(result.status,200);assert.equal((await result.json()).attempts,4);
  const cross=await fetch(origin+'/api/connections',{headers:{Cookie:cookie,'Sec-Fetch-Site':'cross-site'}});
  assert.equal(cross.status,403);
  console.log('PASS: connection data available only through authenticated local admin endpoint.');
 }finally{await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
