'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRateLimits,rules}=require('../rate-limits');
const register=require('../matchmaking');
const {installSessions}=require('../sessions');
const {createAdminServer}=require('../admin-server');
const epoch=Date.parse('2026-12-25T00:00:00Z');
let time=0;
const make=()=>createRateLimits({now:()=>time,wallNow:()=>epoch+time});
function core(){
 for(const name of ['chat','join','report','block','signal']){
  time=0;const l=make(),s=randomUUID(),other=randomUUID(),r=rules[name];
  for(let i=0;i<r.limit;i++)assert.equal(l.take(name,s).allowed,true);
  assert.equal(l.take(name,s).allowed,false);assert.equal(l.take(name,other).allowed,true);
  time=r.window;assert.equal(l.take(name,s).allowed,true);
 }
 time=0;const l=make(),s=randomUUID();
 assert.equal(l.exit(s).allowed,true);time=499;
 assert.equal(l.exit(s).retryAfterMs,1);assert.equal(l.join(s).allowed,false);
 time=500;assert.equal(l.join(s).allowed,true);
 for(let i=1;i<60;i++){time=i*1000;assert.equal(l.exit(s).allowed,true)}
 time=59500;assert.equal(l.exit(s).allowed,false);assert.equal(l.join(s).allowed,false);
 time=60000;assert.equal(l.join(s).allowed,true);
 assert.equal(l.exit(s).allowed,true);
 time=0;const loc=make(),id=randomUUID();
 assert.ok(loc.location(id,{lat:39,lon:-77,radius:5}).allowed);
 for(let i=0;i<10;i++)assert.ok(loc.location(id,{lat:39+i/20,lon:-77,radius:10}).allowed);
 assert.ok(loc.location(id,{lat:39.45,lon:-77,radius:10}).allowed);
 assert.equal(loc.location(id,{lat:39.5,lon:-77,radius:10}).allowed,false);
 time=60000;assert.ok(loc.location(id,{lat:39.5,lon:-77,radius:10}).allowed);
 time=0;const global=make();
 for(let i=0;i<30;i++)assert.ok(global.take('sessionCreate').allowed);
 assert.equal(global.take('sessionCreate').allowed,false);
 time=60000;assert.ok(global.take('sessionCreate').allowed);
 const spam=make(),spammer=randomUUID();
 for(let i=0;i<4;i++)assert.ok(spam.take('chat',spammer).allowed);
 for(let i=0;i<1000;i++)assert.equal(spam.take('chat',spammer).allowed,false);
 assert.ok(spam.take('chat',randomUUID()).allowed,'one session does not exhaust global chat quota');
 const stats=spam.snapshot();assert.equal(stats.limited,1000);assert.equal(stats.limitedSessions,1);assert.equal(stats.recent.length,100);
 time+=3600000;assert.equal(spam.snapshot().rejected,0);assert.equal(spam.snapshot().limitedSessions,0);
 console.log('PASS: exact rolling action quotas, shared session scopes, Next interval/cooldown, location changes, global limit, bounded recent activity and expiry.');
}
async function integration(){
 time=0;const limits=make(),sockets=new Map(),db=[];
 const io={of:()=>({sockets}),to:id=>({emit:(...a)=>sockets.get(id)?.emit(...a)})};
 const pool={query:async(...args)=>{db.push(args);return {rows:[]}}};
 const blocks={isBlocked:()=>false,block:async()=>{}};
 const bans={isReady:()=>true,cached:()=>null};
 function client(sessionId=randomUUID()){
  const handlers={},events=[],socket={id:randomUUID(),data:{sessionId},on:(n,f)=>handlers[n]=f,emit:(...args)=>events.push(args)};
  sockets.set(socket.id,socket);register(io,socket,pool,blocks,bans,null,limits);
  let requestId=0;
  function call(n,data){let r;handlers[n](data,value=>r=value);return r}
  return {sessionId,socket,events,call,join(radius=25){return call('queue:join',{lat:39,lon:-77.1,radius,adultConfirmed:true,requestId:++requestId})},
   leave(reason='stop'){handlers['queue:leave']({reason})},disconnect(){sockets.delete(socket.id);handlers.disconnect()},
   safety(n,data){return new Promise(r=>handlers[n](data,r))}};
 }
 const a=client(),otherTab=client(a.sessionId),b=client(),c=client();
 assert.equal(a.join().status,'waiting');assert.equal(otherTab.join().status,'session-busy');
 assert.equal(b.join().status,'matched');assert.equal(otherTab.join().status,'session-busy');
 let match=a.events.find(e=>e[0]==='match:found')[1].matchId;
 for(let i=0;i<4;i++)assert.equal(a.call('chat:send',{matchId:match,text:'hi'}).status,'sent');
 assert.equal(otherTab.call('chat:send',{matchId:match,text:'x'}).status,'rate-limited');
 assert.equal(a.call('chat:send',{matchId:match,text:'hi'}).status,'rate-limited');
 time=1000;
 assert.equal(a.call('chat:send',{matchId:match,text:'x'.repeat(301)}).status,'invalid-message');
 assert.equal(a.call('rtc:signal',{matchId:match,description:{type:'offer',sdp:'x'.repeat(65537)}}).status,'invalid-signal');
 for(let i=0;i<99;i++)assert.equal(a.call('rtc:signal',{matchId:match,candidate:{candidate:'sample'}}).status,'relayed');
 assert.equal(a.call('rtc:signal',{matchId:match,candidate:{candidate:'sample'}}).status,'rate-limited');
 a.leave('next');assert.equal(b.events.at(-1)[0],'match:ended');
 assert.equal(c.join().status,'waiting');assert.equal(a.join().status,'matched');
 // Second exit less than 500ms later: sharing must end, but requeue is held.
 time=1100;a.leave('next');assert.equal(c.events.at(-1)[0],'match:ended');
 assert.equal(a.join().status,'rate-limited');assert.equal(otherTab.join().status,'rate-limited');
 assert.equal(register.getStats(io).conversations,0);
 time=1500;assert.equal(a.join().status,'waiting');a.leave('stop');
 assert.equal(otherTab.join().status,'waiting');otherTab.leave();
 // Combined report + block: separate quota; report survives a block limit.
 const reporter=client(),peer=client();assert.equal(reporter.join().status,'waiting');assert.equal(peer.join().status,'matched');
 match=reporter.events.find(e=>e[0]==='match:found')[1].matchId;
 for(let i=0;i<10;i++)assert.ok(limits.take('block',reporter.sessionId).allowed);
 const report=await reporter.safety('report:submit',{matchId:match,reason:'spam',block:true});
 assert.equal(report.status,'reported');assert.equal(report.blockStatus,'rate-limited');assert.equal(db.length,1);
 assert.equal(peer.events.at(-1)[0],'match:ended');
 for(const user of [a,otherTab,b,c,reporter,peer])user.disconnect();
 const s=limits.snapshot();
 assert.ok(s.oversized>=2);assert.ok(s.byReason['duplicate-session']>=2);assert.ok(s.byAction.next>=1);
 assert.ok(!JSON.stringify(s).includes('sample'));assert.ok(!JSON.stringify(s).includes('-77.1'));
 console.log('PASS: matchmaking, duplicate tabs, shared quotas, safe leave, cooldown across tabs, independent report/block and content-free security telemetry.');
}
async function http(){
 time=0;const limits=make();let route,auth,dbCalls=0;
 const pool={query:async()=>{dbCalls++;return {rows:[]}}};
 installSessions({post(_p,f){route=f}},{use(f){auth=f}},pool,null,limits);
 function request(headers){return {headers:{host:'localhost:3000',origin:'http://localhost:3000',...headers}}}
 async function post(headers){const res={code:200,headers:{},set(n,v){this.headers[n]=v;return this},status(c){this.code=c;return this},json(b){this.body=b;return this}};await route(request(headers),res);return res}
 assert.equal((await post({'content-length':'100'})).code,413);assert.equal(dbCalls,0);
 assert.equal((await post({origin:'http://foreign.test'})).code,403);assert.equal(dbCalls,0);
 for(let i=0;i<298;i++)limits.take('sessionRequest');
 const r=await post({});assert.equal(r.code,429);assert.equal(r.headers['Retry-After'],'60');assert.equal(dbCalls,0);
 for(let i=0;i<300;i++)limits.take('auth');
 const e=await new Promise(resolve=>auth({request:request({}),data:{}},resolve));
 assert.equal(e.message,'SESSION_RATE_LIMITED');assert.equal(dbCalls,0);
 const origin='http://127.0.0.1:34003',password='private-test-passphrase';
 const server=createAdminServer({password,port:34003,store:{security:()=>limits.snapshot()}});
 await new Promise((r,j)=>{server.once('error',j);server.listen(34003,'127.0.0.1',r)});
 try{
  assert.equal((await fetch(origin+'/api/security')).status,401);
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'},body:JSON.stringify({password})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const stats=await fetch(origin+'/api/security',{headers:{Cookie:cookie}}).then(r=>r.json());
  assert.equal(stats.oversized,1);assert.equal(stats.limited,2);
  assert.equal((await fetch(origin+'/api/security',{headers:{Cookie:cookie,'Sec-Fetch-Site':'cross-site'}})).status,403);
 }finally{await new Promise(r=>server.close(r))}
 console.log('PASS: reject oversized session payload, origin protection, pre-DB global quotas, authenticated Security endpoint.');
}
(async()=>{core();await integration();await http()})().catch(e=>{console.error(e);process.exitCode=1});
