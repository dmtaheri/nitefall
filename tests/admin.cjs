'use strict';
const assert=require('node:assert/strict');
const {createAdminServer}=require('../admin-server');
const {createAdminStore}=require('../admin-store');
const {randomUUID}=require('node:crypto');
const password='a'.repeat(64);
const calls=[];
const callbacks={overview:async()=>({stats:{connectedBrowsers:2}}),ban:async d=>{calls.push(['ban',d]);return {status:'banned'}},lift:async d=>{calls.push(['lift',d]);return {status:'lifted'}},review:async d=>{calls.push(['review',d]);return {status:'reviewed'}}};
async function httpTests(){
 const port=34001,origin='http://127.0.0.1:'+port;
 let time=Date.now();
 const s=createAdminServer({password,store:callbacks,port,now:()=>time});
 await new Promise((r,j)=>{s.once('error',j);s.listen(port,'127.0.0.1',r)});
 try{
  async function request(route,body,extra={}){
   const opts={headers:{...extra}};
   if(body!==undefined){opts.method='POST';Object.assign(opts.headers,{'Content-Type':'application/json','X-Nitefall-Admin':'1',Origin:origin,...extra});opts.body=JSON.stringify(body)}
   const r=await fetch(origin+route,opts);return {code:r.status,cookie:r.headers.get('set-cookie'),csp:r.headers.get('content-security-policy'),text:await r.text()};
  }
  assert.equal((await request('/')).code,200);
  assert.match((await request('/')).csp,/frame-ancestors 'none'/);
  assert.equal((await request('/api/overview')).code,401);
  assert.equal((await request('/api/login',{password},{Origin:'http://localhost:3000'})).code,403);
  const wrongHost=await new Promise((resolve,reject)=>{
   const q=require('node:http').get(origin+'/api/overview',{headers:{Host:'example.test'}},res=>{res.resume();resolve(res.statusCode)});
   q.on('error',reject);
  });
  assert.equal(wrongHost,403);
  const logged=await request('/api/login',{password});
  assert.equal(logged.code,200);assert.match(logged.cookie,/HttpOnly; SameSite=Strict/);
  const cookie=logged.cookie.split(';')[0],csrf=JSON.parse(logged.text).csrf;
  assert.ok(csrf);assert.ok(!logged.text.includes(password));
  assert.equal((await request('/api/overview',undefined,{Cookie:cookie})).code,200);
  assert.equal((await request('/api/ban',{sessionId:'bad'},{Cookie:cookie})).code,403);
  assert.equal(calls.length,0);
  const h={Cookie:cookie,'X-CSRF-Token':csrf};
  assert.equal((await request('/api/ban',{sessionId:'dummy'},h)).code,200);
  assert.equal(calls.length,1);
  assert.equal((await request('/api/lift',{}, {...h,Origin:'http://localhost:3000'})).code,403);
  assert.equal((await request('/api/logout',{},h)).code,200);
  assert.equal((await request('/api/overview',undefined,{Cookie:cookie})).code,401);
  for(let i=0;i<5;i++)assert.equal((await request('/api/login',{password:'bad'})).code,401);
  assert.equal((await request('/api/login',{password})).code,429);
  time+=300001;
  const second=await request('/api/login',{password});
  assert.equal(second.code,200);
  time+=30*60000+1;
  assert.equal((await request('/api/session',undefined,{Cookie:second.cookie.split(';')[0]})).code,401);
  console.log('PASS: real loopback HTTP admin login, authentication, host/origin isolation, CSRF, cookie attributes, logout, rate limit, session expiry.');
 }finally{await new Promise(r=>s.close(r))}
}
async function dbTests(){
 const sessionId=randomUUID(),reportId=randomUUID(),log=[];let auditFailure=false,missing=false;
 const client={async query(sql,args){
  log.push([sql,args]);
  if(sql.startsWith('INSERT INTO nitefall.bans'))return {rows:missing?[]:[{session_id:sessionId,expires_at:new Date()}]};
  if(sql.startsWith('UPDATE nitefall.bans'))return {rows:[{session_id:sessionId}]};
  if(sql.startsWith('UPDATE nitefall.reports'))return {rows:[{id:reportId,reported_session_id:sessionId}]};
  if(sql.startsWith('INSERT INTO nitefall.moderation_actions')&&auditFailure)throw Error('mock audit failure');
  return {rows:[]};
 },release(){log.push(['release'])}};
 const pool={connect:async()=>client,query:async sql=>{
  if(sql.includes('pending_reports'))return {rows:[{pending_reports:1,active_bans:0}]};
  if(sql.includes('FROM nitefall.sessions'))return {rows:[{id:sessionId}]};
  return {rows:[]};
 }};
 const store=createAdminStore(pool,()=>({connectedBrowsers:2,sessionIds:[sessionId],waiting:1,conversations:0}));
 assert.equal((await store.overview()).sessions[0].online,true);
 await assert.rejects(store.ban({sessionId:'wrong',reason:'test',duration:'7'}),e=>e.status===400);
 assert.equal(log.length,0);
 assert.equal((await store.ban({sessionId,reason:'test',duration:'7'})).status,'banned');
 assert.deepEqual(log[1][1],[sessionId,'test',7]);
 assert.equal(log[2][1][1],'ban');assert.equal(log[3][0],'COMMIT');
 log.length=0;missing=true;
 await assert.rejects(store.ban({sessionId,reason:'test',duration:'7'}),e=>e.status===404);
 assert.ok(log.some(x=>x[0]==='ROLLBACK'));missing=false;log.length=0;
 auditFailure=true;
 await assert.rejects(store.lift({sessionId}),/audit failure/);
 assert.ok(log.some(x=>x[0]==='ROLLBACK'));assert.ok(!log.some(x=>x[0]==='COMMIT'));
 auditFailure=false;log.length=0;
 assert.equal((await store.review({reportId,status:'dismissed'})).status,'reviewed');assert.equal(log[2][1][1],'report-dismissed');
 console.log('PASS: dashboard metadata, input validation, parameterized ban/lift/review, audit transaction, rollback on audit failure.');
}
(async()=>{await httpTests();await dbTests()})().catch(e=>{console.error(e);process.exitCode=1});
