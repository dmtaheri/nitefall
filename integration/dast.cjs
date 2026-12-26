'use strict';
// No target argument, no server.js import, no PG connections, no external requests.
// Public fixture binds an ephemeral loopback port; Host is the logical dev host
// required by the real security middleware. Admin listener also uses ephemeral port.
const assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net'),path=require('node:path'),fs=require('node:fs'),{randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process');
const {CHECKS,saveLocal}=require('../dast-status');
const root=path.resolve(__dirname,'..');
const HOST='127.0.0.1:3000',ORIGIN='http://'+HOST,FOREIGN='https://invalid.example';
const expectedPort=p=>Number.isInteger(p)&&p>1024&&![3000,3001,3100,3101,5432,55432,55434].includes(p);
async function listen(server,port=0){await new Promise((ok,no)=>{server.once('error',no);server.listen(port,'127.0.0.1',ok)});assert.ok(expectedPort(server.address().port),'Unexpected fixture port');return server.address().port}
async function close(server){if(!server?.listening)return;server.closeAllConnections?.();await new Promise(ok=>server.close(ok))}
function req(port,url,{method='GET',headers={},body}={}){
 assert.ok(expectedPort(port));assert.ok(url.startsWith('/')&&!url.startsWith('//'));
 return new Promise((ok,no)=>{
  const q=http.request({host:'127.0.0.1',port,path:url,method,agent:false,headers:{Host:HOST,...headers}},res=>{
   let n=0,parts=[];res.on('data',b=>{n+=b.length;if(n>2*1024*1024){res.destroy();no(Error('Response bound exceeded'))}else parts.push(b)});
   res.on('end',()=>ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts).toString('utf8')}));res.on('error',no);
  });q.setTimeout(4000,()=>q.destroy(Error('Fixture request timed out')));q.on('error',no);q.end(body);
 });
}
const expect=(r,status)=>assert.equal(r.status,status);
const cookie=r=>{const c=r.headers['set-cookie']?.[0];assert.ok(c);assert.match(c,/HttpOnly/i);assert.match(c,/SameSite=Strict/i);assert.match(c,/Path=\//i);assert.match(c,/Max-Age=\d+/i);return c.split(';')[0]};
async function startPublic(){
 const express=require('express'),{Server}=require('socket.io');
 const {installSessions}=require('../sessions'),{createRateLimits}=require('../rate-limits');
 const {publicRequest,transportAllowed,attachEngineSecurity,attachPacketSecurity,genericHttpError}=require('../security');
 const {createLocationService,cities}=require('../location-validation'),{createFridaySchedule}=require('../friday-schedule'),matching=require('../matchmaking');
 const app=express(),server=http.createServer(app),limits=createRateLimits(),sessions=new Map();
 const bans={isReady:()=>true,cached:()=>null,find:async()=>null},blocks={isBlocked:()=>false};
 let writes=0;
 const pool={async query(sql,args){
  if(sql.startsWith('INSERT INTO nitefall.sessions ')){const row={id:args[0],expires_at:new Date(Date.now()+86400000)};sessions.set(args[1].toString('hex'),row);return {rows:[row]}}
  if(sql.startsWith('UPDATE nitefall.sessions SET last_seen_at')){const row=sessions.get(args[0].toString('hex'));return {rows:row?[row]:[]}}
  if(sql.startsWith('INSERT INTO nitefall.reports ')){writes++;return {rows:[]}}
  throw Error('Unexpected fixture query');
 }};
 const schedule=createFridaySchedule();schedule.setOverride(true);
 const locations=createLocationService({limits,fetcher:async()=>{throw Error('External lookup disabled')}});
 const io=new Server(server,{maxHttpBufferSize:131072,perMessageDeflate:false,allowRequest:(r,cb)=>cb(null,transportAllowed(r)&&limits.take('handshake').allowed)});
 attachEngineSecurity(io,limits);
 app.disable('x-powered-by');app.set('trust proxy',false);
 app.use((r,s,next)=>publicRequest(r,s,next,limits));
 app.use((r,s,next)=>limits.take('http').allowed?next():s.status(429).json({error:'try-again-later'}));
 installSessions(app,io,pool,bans,limits);
 app.use(express.static(path.join(root,'public'),{dotfiles:'deny',redirect:false,cacheControl:false,index:'index.html'}));
 app.get('/api/location/cities',(_r,s)=>s.json({cities}));
 app.get('/api/health',(_r,s)=>s.json({service:'Nitefall DAST fixture'}));
 app.use((_r,s)=>s.status(404).json({error:'not-found'}));app.use(genericHttpError);
 io.on('connection',s=>{attachPacketSecurity(s,limits);locations.attach(s);matching(io,s,pool,blocks,bans,null,limits,locations,null,schedule)});
 try{const port=await listen(server);return {port,matching,io,sessions,writes:()=>writes,async close(){await new Promise(ok=>io.close(ok));assert.deepEqual(matching.getInternalCounts(),{waiting:0,partners:0,reportTargets:0,skipped:0})}}}
 catch(e){await new Promise(ok=>io.close(ok));throw e}
}
async function startAdmin(){
 const {createAdminServer}=require('../admin-server'),{createAdminStore}=require('../admin-store');
 const reserve=net.createServer();let port;try{port=await listen(reserve)}finally{await close(reserve)}
 let mutations=0,reads=0;const store=createAdminStore({async connect(){mutations++;throw Error('Fixture refuses DB mutations')}},()=>({}));
 const password=randomBytes(24).toString('hex');
 const server=createAdminServer({port,password,store:{...store,security(){reads++;return {fixture:true}},dast(){reads++;return {status:'not-tested'}}}});
 try{await listen(server,port);return {port,password,server,reads:()=>reads,mutations:()=>mutations}}catch(e){await close(server);throw e}
}
// Socket.IO already pins ws transitively through engine.io. Resolve through that
// installed dependency, not a new package or arbitrary module from user input.
function socketTry(port,token,origin=ORIGIN){
 assert.ok(expectedPort(port));const {createRequire}=require('node:module'),{EventEmitter}=require('node:events');
 const fromSocket=createRequire(require.resolve('socket.io')),fromEngine=createRequire(fromSocket.resolve('engine.io'));
 const WS=fromEngine('ws'),events=new EventEmitter(),pending=new Map();let seq=0,connected=false;
 const ws=new WS('ws://127.0.0.1:'+port+'/socket.io/?EIO=4&transport=websocket',{headers:{Host:HOST,Origin:origin,...(token?{Cookie:token}:{})},handshakeTimeout:2500});
 const s={
  disconnect(){try{ws.close();}catch{}},
  once:(name,fn)=>events.once(name,fn),off:(name,fn)=>events.off(name,fn),
  ack(name,body){return new Promise((ok,no)=>{if(!connected)return no(Error('Socket not connected'));const id=++seq;const timer=setTimeout(()=>{pending.delete(id);no(Error('Socket ack timed out'))},3000);pending.set(id,{ok,no,timer});ws.send('42'+id+JSON.stringify([name,body]))})}
 };
 return new Promise((ok,no)=>{
  let finished=false;
  const t=setTimeout(()=>{s.disconnect();if(!finished){finished=true;no(Error('Socket probe timeout'))}},4000);
  function done(value){if(finished)return;finished=true;clearTimeout(t);ok({s,connected:value})}
  ws.on('error',()=>{done(false);s.disconnect()});
  ws.on('close',()=>{connected=false;for(const {no,timer} of pending.values()){clearTimeout(timer);no(Error('Socket closed'))}pending.clear();done(false)});
  ws.on('message',buf=>{
   try{
    const msg=buf.toString();
    if(msg.startsWith('0')){ws.send('40');return}
    if(msg==='2'){ws.send('3');return}
    if(msg.startsWith('40')){connected=true;done(true);return}
    if(msg.startsWith('44')||msg==='41'||msg==='1'){done(false);s.disconnect();return}
    if(msg.startsWith('43')){const m=/^43(\d+)(\[.*\])$/.exec(msg);if(!m)return;const id=Number(m[1]),p=pending.get(id);if(p){pending.delete(id);clearTimeout(p.timer);p.ok(JSON.parse(m[2])[0])}return}
    if(msg.startsWith('42')){const [name,data]=JSON.parse(msg.slice(2));events.emit(name,data)}
   }catch{done(false);s.disconnect()}
  })
 });
}
async function polling(port,token,origin){
 const headers={Origin:origin,...(token?{Cookie:token}:{})},base='/socket.io/?EIO=4&transport=polling';
 const start=await req(port,base,{headers});
 if(origin!==ORIGIN){assert.ok([400,403].includes(start.status));return false}
 expect(start,200);assert.match(start.body,/^0/);assert.equal(start.headers['x-content-type-options'],'nosniff');
 const sid=JSON.parse(start.body.slice(1)).sid;assert.equal(typeof sid,'string');const url=base+'&sid='+encodeURIComponent(sid);
 try{
  const foreign=await req(port,url,{headers:{...headers,Origin:FOREIGN}});assert.ok([400,403].includes(foreign.status));
  const foreignPost=await req(port,url,{method:'POST',headers:{...headers,Origin:FOREIGN,'Content-Type':'text/plain;charset=UTF-8'},body:'40'});assert.ok([400,403].includes(foreignPost.status));
  const post=await req(port,url,{method:'POST',headers:{...headers,'Content-Type':'text/plain;charset=UTF-8'},body:'40'});expect(post,200);
  const next=await req(port,url,{headers});expect(next,200);assert.ok(next.body.startsWith('40')||next.body.startsWith('44'));return next.body.startsWith('40');
 }finally{await req(port,url,{method:'POST',headers:{...headers,'Content-Type':'text/plain;charset=UTF-8'},body:'1'}).catch(()=>{})}
}
const ack=(s,name,body)=>s.ack(name,body);
const event=(s,name)=>new Promise((ok,no)=>{const t=setTimeout(()=>{s.off(name,fn);no(Error('Socket event missing'))},4000);function fn(v){clearTimeout(t);ok(v)}s.once(name,fn)});
async function emptySockets(f){const end=Date.now()+4000;while(f.io.of('/').sockets.size&&Date.now()<end)await new Promise(r=>setTimeout(r,30));assert.equal(f.io.of('/').sockets.size,0)}
const results=CHECKS.map(name=>({name,status:'not-run'}));
async function phase(i,fn){try{await fn();results[i].status='passed';console.log('PASS: '+CHECKS[i])}catch(e){results[i].status='failed';console.error('FAIL: '+CHECKS[i]);throw Error('DAST probe failed: '+CHECKS[i]+(e?.code==='MODULE_NOT_FOUND'?' (install locked dependencies)':''))}}
let recordIdentity=null;
async function main(){
 const argv=process.argv.slice(2);assert.ok(argv.length===0||argv.length===1&&argv[0]==='--record','Only optional --record accepted; no target URL');
 const record=argv[0]==='--record';
 // Refuse production context; no existing .env file or credentials loaded.
 assert.ok(!process.env.NITEFALL_ENV||process.env.NITEFALL_ENV==='development');assert.notEqual(process.env.NODE_ENV,'production');
 function git(args){const r=spawnSync('git',args,{cwd:root,encoding:'utf8',timeout:5000});assert.equal(r.status,0);return r.stdout.trim()}
 if(record){assert.equal(git(['status','--porcelain']),'','Commit changes before recording a local scan');recordIdentity={sha:git(['rev-parse','HEAD']),git}}
 let f,a,clients=[],tokens=[],ac,csrf;
 try{
  f=await startPublic();const get=(p,o)=>req(f.port,p,o),mint=async(headers={})=>get('/api/session',{method:'POST',headers:{Origin:ORIGIN,...headers}});
  await phase(0,async()=>{const r=await get('/');expect(r,200);assert.match(r.body,/nitefall/i);assert.match(r.headers['content-security-policy'],/script-src 'self'/);assert.ok(!r.headers['content-security-policy'].includes("'unsafe-eval'"));assert.equal(r.headers['x-frame-options'],'DENY');assert.equal(r.headers['x-content-type-options'],'nosniff');assert.equal(r.headers['x-powered-by'],undefined);assert.equal(r.headers['referrer-policy'],'no-referrer');assert.match(r.headers['permissions-policy'],/camera=\(self\)/);assert.match(r.headers['cache-control'],/no-store/)});
  await phase(1,async()=>{for(const p of ['/server.js','/.env','/.git/config','/admin/index.html','/api/dast','/scripts/Production-Release.cjs','/package-lock.json','/../server.js','/%2e%2e/server.js'])assert.ok([400,403,404].includes((await get(p)).status));});
  await phase(2,async()=>{expect(await get('/api/health',{headers:{Host:'invalid.example'}}),403);expect(await mint({Origin:FOREIGN}),403);expect(await get('/api/health',{headers:{'Sec-Fetch-Site':'cross-site'}}),403);expect(await get('/api/session',{method:'PUT'}),405);expect(await get('/api%2fhealth'),400);expect(await get('/api/session',{method:'POST',headers:{Origin:ORIGIN},body:'test'}),413);expect(await get('/api/session',{method:'POST'}),403);assert.equal(f.sessions.size,0)});
  await phase(3,async()=>{for(let i=0;i<3;i++){const r=await mint();expect(r,201);tokens.push(cookie(r));assert.equal(JSON.parse(r.body).status,'ready')}assert.ok(tokens.every(t=>/^nitefall_session=[A-Za-z0-9_-]{43}$/.test(t)));assert.equal(new Set(tokens).size,3);const reuse=await mint({Cookie:tokens[0]});expect(reuse,200);assert.equal(reuse.headers['set-cookie'],undefined);assert.equal(f.sessions.size,3);for(let i=3;i<30;i++)expect(await mint(),201);const limited=await mint();expect(limited,429);assert.ok(Number(limited.headers['retry-after'])>0);assert.equal(f.sessions.size,30)});
  await phase(4,async()=>{
   const forged='nitefall_session='+randomBytes(32).toString('base64url');
   for(const [token,origin] of [[null,ORIGIN],[tokens[0],FOREIGN],[forged,ORIGIN]]){assert.equal(await polling(f.port,token,origin),false);const x=await socketTry(f.port,token,origin);clients.push(x.s);assert.equal(x.connected,false)}
   assert.equal(await polling(f.port,tokens[0],ORIGIN),true);await emptySockets(f);
   const x=await socketTry(f.port,tokens[0]);clients.push(x.s);assert.equal(x.connected,true);x.s.disconnect();await emptySockets(f);
  });
  await phase(5,async()=>{const sockets=[];for(const token of tokens){const x=await socketTry(f.port,token);clients.push(x.s);assert.equal(x.connected,true);sockets.push(x.s)}const [x,y,z]=sockets,join={source:'manual',city:'Bethesda, MD',radius:25,adultConfirmed:true,requestId:1};assert.equal((await ack(z,'queue:join',{...join,adultConfirmed:false})).status,'invalid-location');assert.equal((await ack(z,'queue:join',{...join,city:'Unknown fixture city'})).status,'invalid-location');assert.equal((await ack(x,'queue:join',join)).status,'waiting');const [found,joined]=await Promise.all([event(x,'match:found'),ack(y,'queue:join',join)]);assert.equal(joined.status,'matched');const {matchId}=found;assert.ok(matchId);assert.equal((await ack(z,'chat:send',{matchId,text:'unmatched probe'})).status,'not-matched');assert.equal((await ack(z,'rtc:signal',{matchId,description:{type:'offer',sdp:'test'}})).status,'not-matched');assert.equal((await ack(z,'chat:send',{matchId,text:'test',extra:true})).status,'invalid-request');assert.equal((await ack(x,'chat:send',{matchId,text:'x'.repeat(301)})).status,'invalid-message');assert.equal((await ack(z,'report:submit',{matchId,reason:'harassment',block:false})).status,'match-expired');assert.equal(f.writes(),0);const [received,sent]=await Promise.all([event(y,'chat:message'),ack(x,'chat:send',{matchId,text:'<b>synthetic text</b>'})]);assert.equal(sent.status,'sent');assert.equal(received.text,'<b>synthetic text</b>');let limited=false;for(let i=0;i<5;i++){const r=await ack(x,'chat:send',{matchId,text:'bounded test'});if(r.status==='rate-limited'){limited=true;break}}assert.ok(limited);});
  a=await startAdmin();const origin='http://127.0.0.1:'+a.port,admin=(p,o={})=>req(a.port,p,{...o,headers:{Host:'127.0.0.1:'+a.port,...o.headers}}),post=(p,data,headers={})=>admin(p,{method:'POST',headers:{Origin:origin,'X-Nitefall-Admin':'1','Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  await phase(6,async()=>{expect(await admin('/'),200);expect(await admin('/api/security'),401);expect(await admin('/api/dast'),401);expect(await admin('/api/security',{headers:{'X-Forwarded-For':'127.0.0.1'}}),403);expect(await post('/api/login',{password:a.password},{Origin:FOREIGN}),403);expect(await post('/api/login',{password:"' OR '1'='1"}),401);const r=await post('/api/login',{password:a.password});expect(r,200);ac=cookie(r);csrf=JSON.parse(r.body).csrf;assert.ok(csrf);expect(await admin('/api/dast',{headers:{Cookie:ac}}),200);assert.equal(a.reads(),1)});
  await phase(7,async()=>{const auth={Cookie:ac,'X-CSRF-Token':csrf},invalid={sessionId:"' OR '1'='1",reason:'test',duration:'7'};expect(await post('/api/ban',invalid,{Cookie:ac}),403);expect(await post('/api/ban',invalid,auth),400);expect(await post('/api/dast',{},auth),404);expect(await post('/api/login',{password:'x'.repeat(9000)}),413);assert.equal(a.mutations(),0);expect(await post('/api/logout',{},auth),200);expect(await admin('/api/dast',{headers:{Cookie:ac}}),401)});
  await phase(8,async()=>{for(let i=0;i<5;i++)expect(await post('/api/login',{password:'invalid'}),401);const r=await post('/api/login',{password:a.password});expect(r,429);assert.ok(Number(r.headers['retry-after'])>0)});
 }finally{
  for(const s of clients)s.disconnect();
  try{await f?.close()}finally{await close(a?.server)}
 }
}
async function run(){
 let failed=false;try{await main()}catch(e){failed=true;console.error(e?.message?.startsWith('DAST probe failed:')?e.message:e?.code==='MODULE_NOT_FOUND'?'DAST dependencies missing; run npm ci first':'DAST fixture setup or cleanup failed')}
 const n=results.filter(x=>x.status==='passed').length;
 const lines=['## Nitefall isolated dynamic security checks','',n+'/'+CHECKS.length+' groups passed','', '| Check group | Result |','| --- | --- |',...results.map(r=>'| '+r.name+' | '+r.status+' |'),'','Loopback fixtures only. No live database or user traffic. Real browser and disposable PostgreSQL checks are separate CI steps.',''];
 console.log(lines.join('\n'));if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n')+'\n');
 if(recordIdentity){
  const {sha,git}=recordIdentity;
  if(git(['rev-parse','HEAD'])!==sha||git(['status','--porcelain'])!=='')throw Error('Source changed during scan');
  saveLocal({version:1,sha,completedAt:new Date().toISOString(),outcome:failed||n!==CHECKS.length?'failed':'passed',results});
 }
 if(failed||n!==CHECKS.length)process.exitCode=1;
}
run().catch(()=>{console.error('DAST runner failed');process.exitCode=1});
