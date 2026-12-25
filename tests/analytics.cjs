'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createAnalytics,dayKey,deviceFor,regionFor}=require('../analytics');
const {readAnalytics}=require('../analytics-read');
const register=require('../matchmaking');
const {createAdminServer}=require('../admin-server');
let time=Date.parse('2026-12-24T23:00:00Z'),clock=1000;
const stored=[],sqls=[];let fail=false,errors=0;
const pool={connect:async()=>({async query(sql,params){
 sqls.push(sql);
 if(sql==='BEGIN'&&fail)throw Error('test outage');
 if(sql.startsWith('INSERT INTO'))stored.push({sql,rows:JSON.parse(params[0])});
 return {rows:[]};
},release(){}})};
const analytics=createAnalytics(pool,{now:()=>time,mono:()=>clock,onError:()=>errors++});
const sockets=new Map(),io={of:()=>({sockets}),to:id=>({emit:(...a)=>sockets.get(id)?.emit(...a)})};
function client(id=randomUUID(),ua='Windows NT'){
 const handlers={},events=[],socket={id:randomUUID(),data:{sessionId:id,sessionExpiresAt:time+604800000},request:{headers:{'user-agent':ua}},on(n,h){handlers[n]=h},emit(...args){events.push(args)}};
 sockets.set(socket.id,socket);register(io,socket,null,null,null,analytics);
 let req=0;
 return {socket,events,join(requestId=++req){let r;handlers['queue:join']({requestId,lat:39.1,lon:-77.15,radius:25,adultConfirmed:true},v=>r=v);return r.status},
 leave(){handlers['queue:leave']({reason:'stop'})},disconnect(){sockets.delete(socket.id);handlers.disconnect()}};
}
async function test(){
 assert.equal(dayKey(Date.parse('2026-12-25T03:00Z')),'2026-12-24');
 assert.equal(dayKey(Date.parse('2026-07-01T04:01Z')),'2026-07-01');
 assert.equal(regionFor(39.1,-77.15),'Rockville, MD');
 assert.equal(deviceFor('iPhone'),'mobile');assert.equal(deviceFor('Windows NT'),'desktop');
 const a=client(),extra=client(a.socket.data.sessionId),b=client(randomUUID(),'iPhone');
 analytics.observe(sockets);analytics.observe(sockets);
 assert.equal(a.join(1),'waiting');assert.equal(a.join(1),'waiting');
 clock+=5000;assert.equal(b.join(),'matched');clock+=42000;
 b.leave();a.leave();extra.disconnect();b.disconnect();
 assert.equal(a.join(2),'waiting');clock+=12000;a.disconnect();
 await analytics.flush();
 const daily=stored.find(r=>r.sql.includes('analytics_daily')).rows[0];
 assert.deepEqual(daily,{day:'2026-12-24',peak_online:2,matched_searches:2,abandoned_searches:1,wait_ms:5000,matches:1,ended_matches:1,match_ms:42000});
 const visits=stored.find(r=>r.sql.includes('analytics_presence')).rows;
 assert.equal(visits.length,2);assert.deepEqual(visits.map(r=>r.device).sort(),['desktop','mobile']);
 const areas=stored.find(r=>r.sql.includes('analytics_regions')).rows;
 assert.equal(areas[0].searches,3);assert.equal(areas[0].region,'Rockville, MD');
 assert.ok(!JSON.stringify(stored).includes('Windows NT'));assert.ok(!JSON.stringify(stored).includes('77.15'));
 assert.equal(sqls.filter(s=>s.startsWith('DELETE')).length,3);
 time+=86400000;analytics.observe(sockets);fail=true;await analytics.flush();assert.equal(errors,1);
 fail=false;analytics.observe(sockets);await analytics.flush();assert.equal(errors,1);
 const mock={query:async sql=>({rows:sql.includes('WITH dates')?[{day:'2026-12-24',recorded:true,visitors:2,peak_online:2,matched_searches:'2',abandoned_searches:'1',wait_ms:'5000',matches:'1',ended_matches:'1',match_ms:'42000',friday_returns:0,reports:1,bans:0}]:
 sql.includes('unique_sessions')?[{unique_sessions:2,weekly_sessions:2,today_sessions:2}]:[]})};
 const result=await readAnalytics(mock,7,time);
 assert.equal(result.summary.success,67);assert.equal(result.summary.wait_seconds,3);assert.equal(result.summary.duration_seconds,42);
 assert.equal(result.summary.reports_per_100,100);assert.equal(result.summary.unique_sessions,2);
 await assert.rejects(readAnalytics(mock,100,time),e=>e.status===400);
 const port=34002,origin='http://127.0.0.1:'+port,password='memorable-private-test-passphrase';
 const server=createAdminServer({password,port,store:{analytics:async days=>({days})}});
 await new Promise((r,j)=>{server.once('error',j);server.listen(port,'127.0.0.1',r)});
 try{
  assert.equal((await fetch(origin+'/api/analytics?days=7')).status,401);
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'},body:JSON.stringify({password})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const response=await fetch(origin+'/api/analytics?days=30',{headers:{Cookie:cookie}});
  assert.deepEqual(await response.json(),{days:30});
  assert.equal((await fetch(origin+'/api/analytics?days=999',{headers:{Cookie:cookie}})).status,404);
  assert.equal((await fetch(origin+'/api/analytics?days=7',{headers:{Cookie:cookie,'Sec-Fetch-Site':'cross-site'}})).status,403);
 }finally{await new Promise(r=>server.close(r))}
 console.log('PASS: analytics counts, duplicate sessions, retries, cancellations, durations, ET dates, retention, failed batch, aggregate calculations, private endpoint and memorable admin password.');
}
test().catch(e=>{console.error(e);process.exitCode=1});
