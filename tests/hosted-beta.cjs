'use strict';
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {generateKeyPairSync,sign}=require('node:crypto');
const {EventEmitter,once}=require('node:events');
const fs=require('node:fs'),http=require('node:http'),os=require('node:os'),path=require('node:path');
const {createAccessVerifier}=require('../cloudflare-access');
const {probePrivateReadiness}=require('../scripts/production-release-core.cjs');
const {createBetaTurn,issueCookie}=require('../cloudflare-beta');
const {createFridaySchedule}=require('../friday-schedule');
const {assertDatabaseIdentity,readRuntimeConfig,runtimeDirectoryFor}=require('../runtime-config');
const {hashToken}=require('../sessions');
const {createLocationService}=require('../location-validation');

const host='beta.nitefall.example',issuer='https://fixture-team.cloudflareaccess.com';
const audience='f'.repeat(64),invite='i'.repeat(43),kid='fixture-signing-key';
const common={PGHOST:'127.0.0.1',PGDATABASE:'nitefall',PGUSER:'nitefall_app'};
const credentials=id=>({
 PGPASSWORD:(id+'-fixture-app').repeat(3),
 NITEFALL_ADMIN_PASSWORD:(id+'-fixture-admin').repeat(3),
 NITEFALL_ADMIN_DB_PASSWORD:(id+'-fixture-moderator').repeat(3)
});
const betaSettings={NITEFALL_BETA_HOST:host,NITEFALL_BETA_INVITE:invite,NITEFALL_TURN_KEY_ID:'a'.repeat(32),
 NITEFALL_TURN_KEY_API_TOKEN:'b'.repeat(64)};
const envs={
 development:{...common,...credentials('dev'),NODE_ENV:'test',NITEFALL_ENV:'development',PGPORT:'5432'},
 production:{...common,...credentials('prod'),NODE_ENV:'production',NITEFALL_ENV:'production',PGPORT:'55432'},
 beta:{...common,...credentials('beta'),...betaSettings,NODE_ENV:'production',NITEFALL_ENV:'beta',PGPORT:'55433',
  NITEFALL_BETA_ACCESS_TEAM:'fixture-team',NITEFALL_BETA_ACCESS_AUDIENCE:audience}
};
const legacyToken='p'.repeat(43),fixtureId='665c9885-5f2b-4426-b47c-aae250844158';
const PORTS=[3000,3001,3100,3101,3200,3201];

function runFixture(){
 const config=readRuntimeConfig();
 let databaseEnvironment=process.env.NITEFALL_FIXTURE_DATABASE_ENV||config.name;
 const traceFile=process.env.NITEFALL_FIXTURE_TRACE;
 const record=event=>{if(traceFile)fs.appendFileSync(traceFile,event+'\n');};
 process.on('message',msg=>{
  if(msg?.type==='fixture-db-identity'){
   databaseEnvironment=msg.environment;
   process.send({type:'fixture-db-identity-updated'});
  }
 });
 const keys=JSON.parse(process.env.NITEFALL_FIXTURE_KEYS);
 globalThis.fetch=async(url,options)=>{
  assert.equal(url,issuer+'/cdn-cgi/access/certs');
  assert.equal(options.redirect,'error');
  return Response.json({keys});
 };
 // Exercise actual server wiring on ephemeral loopback ports, with no real PostgreSQL driver connections.
 const listen=http.Server.prototype.listen;
 http.Server.prototype.listen=function(port,address,ready){
  record('listen');
  assert.ok(PORTS.includes(port));assert.equal(address,'127.0.0.1');
  this.once('listening',()=>process.send({requested:port,port:this.address().port}));
  return listen.call(this,0,address,ready);
 };
 const sessions=new Map();
 let poolCount=0;
 if(config.name!=='development')sessions.set(hashToken(legacyToken).toString('hex'),fixtureId);
 require('pg').Pool=class extends EventEmitter{
  constructor(db){
   super();assert.equal(db.host,'127.0.0.1');assert.equal(db.port,config.dbPort);this.user=db.user;
   this.fixtureId=++poolCount;
  }
  async query(sql,args=[]){
   record('query');
   if(sql.includes('environment_identity')){
    return {rows:[{db:'nitefall',role:this.user,port:config.dbPort,environment:databaseEnvironment}]};
   }
   if(sql.includes('AS ready'))return {rows:[{ready:true}]};
   if(sql.startsWith('UPDATE nitefall.sessions SET last_seen_at')){
    const id=sessions.get(args[0].toString('hex'));
    return {rows:id?[{id,expires_at:new Date(Date.now()+600000)}]:[]};
   }
   if(sql.startsWith('INSERT INTO nitefall.sessions')){
    sessions.set(args[1].toString('hex'),args[0]);
    return {rows:[{id:args[0],expires_at:new Date(Date.now()+600000)}]};
   }
   if(sql.includes('id = ANY'))return {rows:args[0].map(id=>({id}))};
   if(sql.includes('cleanup_expired_sessions()'))return {rows:[{sessions_deleted:0,blocks_deleted:0,deleted_session_ids:[]}]};
   return {rows:[]};
  }
  async connect(){return this;}
  release(){}
  async end(){record('pool-'+this.fixtureId+'-closed');}
 };
 // Managed children own disconnect handling, including a self-disconnect
 // after startup failure. The parent handles teardown of its fixtures.
 require('../server');
 if(traceFile){
  record('waiting-for-owner');
  process.send({type:'fixture-waiting-for-owner'});
 }
}

function request(port,headers,url,method='GET',body){
 return new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port,path:url,method,headers,signal:AbortSignal.timeout(4000)},res=>{
   let text='';res.setEncoding('utf8');res.on('data',chunk=>{text+=chunk;});
   res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
  });
  req.on('error',reject);req.end(body);
 });
}
function websocketStatus(port,headers){
 return new Promise((resolve,reject)=>{
  const req=http.get({hostname:'127.0.0.1',port,path:'/socket.io/?EIO=4&transport=websocket',
   headers:{...headers,Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13','Sec-WebSocket-Key':'dGhlIHNhbXBsZSBub25jZQ=='},
   signal:AbortSignal.timeout(4000)},res=>{res.resume();resolve(res.statusCode);});
  req.on('upgrade',(res,socket)=>{socket.destroy();resolve(res.statusCode);});
  req.on('error',reject);
 });
}

async function checkTurnIsolation(config){
 const time=Date.parse('2026-12-27T12:00:00Z'),now=()=>time;
 const schedule=()=>createFridaySchedule({now,allowBetaTest:true});
 const legacy=schedule(),beta=schedule();
 legacy.startBetaTest(15);beta.startBetaTest(15);
 const ttls=[];
 const fetcher=async(_,options)=>{
  ttls.push(JSON.parse(options.body).ttl);
  return Response.json({iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp'],username:'fixture',credential:'fixture'}]});
 };
 const betaTurn=createBetaTurn(config,beta,{now,fetcher});
 const legacyTurn=createBetaTurn({...config,access:undefined},legacy,{now,fetcher});
 async function requestTurn(attach,id,remaining){
  const socket=new EventEmitter();
  socket.connected=true;
  socket.data={betaRelayRequired:true,sessionId:id,sessionExpiresAt:time+remaining};
  attach(socket);
  try{return await new Promise(resolve=>socket.emit('rtc:credentials',{adultConfirmed:true},resolve));}
  finally{socket.emit('disconnect');}
 }
 assert.equal((await requestTurn(betaTurn,'shared',120000)).status,'ready');
 assert.deepEqual(ttls,[115]);
 assert.equal((await requestTurn(betaTurn,'shared',119000)).status,'ready');
 assert.deepEqual(ttls,[115],'cached credential fits within this authorization');
 assert.equal((await requestTurn(betaTurn,'shared',90000)).status,'ready');
 assert.deepEqual(ttls,[115,85],'shorter authorization needs a shorter credential');
 assert.equal((await requestTurn(betaTurn,'shared',64000)).status,'unavailable');
 assert.deepEqual(ttls,[115,85],'insufficient authorization lifetime neither reuses nor issues a credential');
 for(let i=2;i<24;i++)assert.equal((await requestTurn(betaTurn,'beta-'+i,900000)).status,'ready');
 assert.equal((await requestTurn(betaTurn,'over-budget',900000)).status,'unavailable');
 assert.equal(ttls.length,24);
 assert.equal((await requestTurn(legacyTurn,'legacy',900000)).status,'ready');
 assert.equal(ttls.at(-1),900,'the legacy schedule and budget remain independent');
}

async function main(){
 const profile=readRuntimeConfig(envs.beta);
 assert.deepEqual([profile.publicPort,profile.adminPort,profile.db.port],[3200,3201,55433]);
 const names=Object.values(envs).map(env=>readRuntimeConfig(env));
 for(const field of ['cookie','adminCookie','dataFolder'])assert.equal(new Set(names.map(p=>p[field])).size,3);
 assert.equal(path.basename(runtimeDirectoryFor('beta')),'Nitefall-Beta');
 const fallback=createLocationService({beta:profile.beta,allowDevelopment:false});
 assert.equal(fallback.resolve({},{
  source:'manual',city:'Washington, DC',radius:20,adultConfirmed:true,requestId:1
 }).status,'ready');
 const {PGPASSWORD:password}=envs.beta;
 for(const changes of [
  {PGPORT:'55432'},{PGPORT:'5432'},{PGPORT:undefined},{PGDATABASE:'postgres'},{PGUSER:'postgres'},
  {NITEFALL_ADMIN_DB_PASSWORD:password},{NITEFALL_WATCHDOG_TOKEN:'fixture'},{NITEFALL_PRODUCTION_CONTROLLER:'1'},
  {NODE_ENV:'development'},{NITEFALL_BETA_HOST:'fixture.trycloudflare.com'},{NITEFALL_BETA_ACCESS_TEAM:'fixture.example'},
  {NITEFALL_BETA_ACCESS_AUDIENCE:undefined},{NITEFALL_BETA_INVITE:undefined},
  {NITEFALL_ENV:'production'},{NITEFALL_ENV:'development'}
 ])assert.throws(()=>readRuntimeConfig({...envs.beta,...changes}));

 for(const role of ['nitefall_app','nitefall_moderator']){
  const identity={db:'nitefall',role,port:55433,environment:'beta'};
  const pool=row=>({query:async()=>({rows:[row]})});
  await assertDatabaseIdentity(pool(identity),profile,role);
  for(const row of [{...identity,environment:'production'},{...identity,port:55432},{...identity,role:'postgres'},{...identity,db:'postgres'}]){
   await assert.rejects(assertDatabaseIdentity(pool(row),profile,role),/identity mismatch/);
  }
 }

 const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk={...publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'};
 const rotated=generateKeyPairSync('rsa',{modulusLength:2048});
 const rotatedKey={...rotated.publicKey.export({format:'jwk'}),kid:'fixture-rotated-key',alg:'RS256',use:'sig'};
 let time=Date.now(),fetches=0,online=true,keys=[jwk];
 const jwt=(claims={},header={},signingKey=privateKey)=>{
  const t=Math.floor(time/1000);
  const encode=object=>Buffer.from(JSON.stringify(object)).toString('base64url');
  const data=encode({alg:'RS256',kid,...header})+'.'+encode({iss:issuer,aud:[audience],type:'app',iat:t-2,nbf:t-2,exp:t+900,...claims});
  return data+'.'+sign('RSA-SHA256',Buffer.from(data),signingKey).toString('base64url');
 };
 const verify=createAccessVerifier(profile.beta.access,{now:()=>time,fetcher:async()=>{
  fetches++;
  if(!online)throw Error('fixture outage');
  return Response.json({keys});
 }});
 const valid=jwt();
 for(const token of [jwt({aud:['other']}),jwt({iss:'https://other.cloudflareaccess.com'}),jwt({type:'org'}),
  jwt({exp:1}),jwt({nbf:Math.floor(time/1000)+60}),jwt({}, {alg:'HS256'}),'fake.jwt.shape'])assert.equal(await verify(token),0);
 assert.equal(fetches,0);
 assert.ok(await verify(valid)>time);
 assert.equal(await verify(valid.replace(/\.[^.]+$/,'.Zm9yZ2Vk')),0);
 assert.equal(await verify(jwt({},{kid:'unknown-key'})),0);
 assert.equal(fetches,1);
 keys=[rotatedKey,jwk];time+=30000;
 const next=jwt({},{kid:rotatedKey.kid},rotated.privateKey);
 assert.equal(await verify(jwt({},{kid:rotatedKey.kid})),0,'old signature cannot impersonate the new kid');
 for(const expiry of await Promise.all([verify(next),verify(valid),verify(next)]))assert.ok(expiry>time);
 assert.equal(fetches,2);
 online=false;
 assert.ok(await verify(next)>time,'cached known key remains usable during a short outage');
 online=true;time+=301000;keys=[rotatedKey];
 assert.equal(await verify(valid),0,'a refreshed key set retires removed keys');
 assert.ok(await verify(next)>time);
 online=false;time+=301000;
 assert.equal(await verify(next),0);
 assert.equal(fetches,4);
 assert.equal(await verify(next),0);
 assert.equal(fetches,4);
 await checkTurnIsolation(profile.beta);

 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-hosted-beta-')),children=[];
 const spawnFixture=(name,env)=>{
  const child=fork(__filename,['--fixture'],{env:{...env,LOCALAPPDATA:path.join(dir,name),NITEFALL_FIXTURE_KEYS:JSON.stringify([jwk])},
   execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
  const exited=once(child,'exit');
  children.push({child,exited});
  return {child,exited};
 };
 const start=async (name,env=envs[name])=>{
  const {child,exited}=spawnFixture(name,env);
  const ports=new Map(),deadline=AbortSignal.timeout(6000);
  const onMessage=msg=>ports.set(msg.requested,msg.port);
  const startupFailure=exited.then(([code,signal])=>{throw Error(`Fixture ${name} exited: ${code ?? signal}`);});
  child.on('message',onMessage);
  try{
   if(env.NITEFALL_BETA_CONTROLLER==='1')child.send({type:'beta-application-owned'});
   while(ports.size<2)await Promise.race([startupFailure,once(child,'message',{signal:deadline})]);
   const cfg=readRuntimeConfig(env);
   return {app:ports.get(cfg.publicPort),admin:ports.get(cfg.adminPort),cfg,child};
  }finally{child.off('message',onMessage);}
 };
 async function checkStartupFailure(ownerPresent){
  const name=ownerPresent?'failed':'orphan';
  const traceFile=path.join(dir,name+'.trace');
  const {child}=spawnFixture(name,{...envs.beta,NITEFALL_BETA_CONTROLLER:'1',NITEFALL_FIXTURE_TRACE:traceFile,
   NITEFALL_FIXTURE_DATABASE_ENV:ownerPresent?'production':'beta'});
  const trace=()=>fs.existsSync(traceFile)?fs.readFileSync(traceFile,'utf8').trim().split('\n'):[];
  const deadline=AbortSignal.timeout(6000),poolsClosed=['pool-1-closed','pool-2-closed'];
  const exited=once(child,'exit',{signal:deadline});
  let atDisconnect;
  child.once('disconnect',()=>{atDisconnect=trace();});
  const finished=ownerPresent?Promise.all([exited,once(child,'disconnect',{signal:deadline})]).then(([result])=>result):exited;
  const waiting=once(child,'message',{signal:deadline});
  const first=await Promise.race([
   waiting.then(([msg])=>msg.type),
   finished.then(([code,signal])=>`exited: ${code ?? signal}`)
  ]);
  assert.equal(first,'fixture-waiting-for-owner');
  assert.deepEqual(trace(),['waiting-for-owner']);
  if(ownerPresent)child.send({type:'beta-application-owned'});
  else child.disconnect();
  const result=await finished.catch(err=>{
   if(deadline.aborted)throw Error(`Fixture ${name} did not complete startup cleanup (IPC=${child.connected}, events=${trace().join(', ')}).`,{cause:err});
   throw err;
  });
  assert.deepEqual(result,[1,null]);
  const expected=['waiting-for-owner',...(ownerPresent?['query']:[]),...poolsClosed];
  assert.deepEqual(trace(),expected,'Both pools close without opening a listener');
  if(ownerPresent)assert.deepEqual(atDisconnect,expected,'Startup rejection closes both pools before releasing IPC');
 }
 try{
  const [beta,prod,dev]=await Promise.all([start('beta',{...envs.beta,NITEFALL_BETA_CONTROLLER:'1'}),start('production'),start('development')]);
  assert.equal(await probePrivateReadiness(beta.child,AbortSignal.timeout(500),'beta'),true);
  assert.equal(await probePrivateReadiness(beta.child,AbortSignal.timeout(100),'production'),false);
  for(const [environment,expected] of [['production',false],['beta',true]]){
   const changed=once(beta.child,'message',{signal:AbortSignal.timeout(3000)});
   beta.child.send({type:'fixture-db-identity',environment});
   assert.equal((await changed)[0].type,'fixture-db-identity-updated');
   assert.equal(await probePrivateReadiness(beta.child,AbortSignal.timeout(500),'beta'),expected);
  }
  time=Date.now();
  const assertion=jwt(),origin='https://'+host;
  const proxy={Host:host,'X-Forwarded-Proto':'https','Cf-Access-Jwt-Assertion':assertion};
  const noAccess={Host:host,'X-Forwarded-Proto':'https'};
  const legacyInviteConfig={...profile.beta,access:undefined};
  const spoofedInvite='__Host-nitefall_beta_invite='+issueCookie(legacyInviteConfig);
  const local=f=>({Host:'127.0.0.1:'+f.cfg.publicPort,Origin:'http://127.0.0.1:'+f.cfg.publicPort});
  assert.equal((await request(beta.app,local(beta),'/api/health')).status,403);
  assert.equal((await request(beta.app,noAccess,'/beta')).status,403);
  assert.equal((await request(beta.app,{...noAccess,'Cf-Access-Jwt-Assertion':'synthetic.fixture.assertion',Cookie:spoofedInvite},'/api/health')).status,403);
  assert.equal((await request(prod.app,proxy,'/beta')).status,403);
  assert.equal((await request(dev.app,proxy,'/beta')).status,403);
  assert.equal((await request(beta.app,proxy,'/')).headers.location,'/beta');
  assert.equal((await request(beta.app,{...proxy,Cookie:spoofedInvite},'/')).headers.location,'/beta');
  assert.equal((await request(beta.app,proxy,'/beta')).status,200);
  const form='invite='+invite;
  const accepted=await request(beta.app,{...proxy,Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(form)},'/beta','POST',form);
  assert.equal(accepted.status,303);
  const invitation=accepted.headers['set-cookie'][0].split(';')[0];
  assert.match(invitation,/^__Host-nitefall_beta_invite=/);
  const betaHeaders={...proxy,Origin:origin,Cookie:invitation};
  const health=await request(beta.app,betaHeaders,'/api/health');
  assert.equal(health.status,200);assert.equal(JSON.parse(health.text).environment,'beta');
  assert.equal((await request(beta.app,{...betaHeaders,Origin:'http://localhost:3100'},'/api/session','POST')).status,403);
  const minted=await request(beta.app,betaHeaders,'/api/session','POST');
  assert.equal(minted.status,201);
  const set=minted.headers['set-cookie'][0],cookie=set.split(';')[0];
  assert.match(set,/^__Host-nitefall_beta_session=.*HttpOnly; Secure; SameSite=Strict/);
  const poll='/socket.io/?EIO=4&transport=polling';
  for(const invalid of [jwt({exp:1}),jwt({aud:['wrong-audience']}),jwt({},{kid:rotatedKey.kid},rotated.privateKey)]){
   const headers={...betaHeaders,'Cf-Access-Jwt-Assertion':invalid};
   assert.equal((await request(beta.app,headers,'/api/health')).status,403);
   assert.notEqual((await request(beta.app,headers,poll)).status,200);
   assert.notEqual(await websocketStatus(beta.app,headers),101);
  }
  assert.notEqual((await request(beta.app,{...noAccess,Cookie:invitation},poll)).status,200);
  assert.notEqual((await request(beta.app,proxy,poll)).status,200);
  assert.notEqual(await websocketStatus(beta.app,{...noAccess,Cookie:invitation}),101);
  assert.equal(await websocketStatus(beta.app,betaHeaders),101);
  async function connect(target,headers,inspect){
   const handshake=await request(target.app,headers,poll);
   assert.equal(handshake.status,200);
   const url=poll+'&sid='+JSON.parse(handshake.text.slice(1)).sid;
   if(target===beta){
    assert.notEqual((await request(target.app,{...noAccess,Cookie:headers.Cookie},url,'POST','40')).status,200);
   }
   assert.equal((await request(target.app,headers,url,'POST','40')).status,200);
   const result=(await request(target.app,headers,url)).text;
   if(inspect)await inspect(async packet=>{
    assert.equal((await request(target.app,headers,url,'POST',packet)).status,200);
    return (await request(target.app,headers,url)).text;
   });
   return result;
  }
  assert.match(await connect(beta,{...betaHeaders,Cookie:invitation+'; '+cookie}),/^40/);
  assert.match(await connect(beta,{...betaHeaders,Cookie:invitation+'; '+cookie,
   'CF-IPCountry':'US','CF-Region-Code':'DC','CF-IPCity':'Washington'},async exchange=>{
   const packet=(await exchange('420["location:ip",{}]')).split('\x1e').find(line=>line.startsWith('430'));
   assert.ok(packet);
   const [estimate]=JSON.parse(packet.slice(3));
   assert.equal(estimate.status,'ready');
   assert.equal(estimate.provider,'Cloudflare');
  }),/^40/);
  const copiedProd='__Host-nitefall_beta_session='+legacyToken;
  assert.match(await connect(beta,{...betaHeaders,Cookie:invitation+'; '+copiedProd}),/SESSION_REQUIRED/);
  for(const other of [prod,dev]){
   const renamed=other.cfg.cookie+'='+cookie.split('=')[1];
   assert.match(await connect(other,{...local(other),Cookie:renamed}),/SESSION_REQUIRED/);
  }
  assert.match(await connect(prod,{...local(prod),Cookie:prod.cfg.cookie+'='+legacyToken}),/^40/);
  const adminOrigin='http://127.0.0.1:3201',adminHeaders={Host:'127.0.0.1:3201',Origin:adminOrigin};
  assert.equal((await request(beta.admin,proxy,'/')).status,403);
  const login=password=>{
   const body=JSON.stringify({password});
   return request(beta.admin,{...adminHeaders,'X-Nitefall-Admin':'1','Content-Type':'application/json','Content-Length':Buffer.byteLength(body)},'/api/login','POST',body);
  };
  assert.equal((await login(envs.production.NITEFALL_ADMIN_PASSWORD)).status,401);
  const loggedIn=await login(envs.beta.NITEFALL_ADMIN_PASSWORD);
  assert.equal(loggedIn.status,200);
  const adminCookie=loggedIn.headers['set-cookie'][0].split(';')[0];
  assert.match(adminCookie,/^nitefall_beta_admin=/);
  assert.equal((await request(beta.admin,{...adminHeaders,Cookie:adminCookie},'/api/session')).status,200);
  const watchDir=path.join(dir,'beta','Nitefall-Beta','Watchdog');
  fs.mkdirSync(watchDir,{recursive:true});
  fs.writeFileSync(path.join(watchDir,'status.json'),JSON.stringify({status:'healthy',updatedAt:new Date().toISOString(),childPid:32123}));
  const adminHealth=await request(beta.admin,{...adminHeaders,Cookie:adminCookie},'/api/system-health');
  assert.equal(adminHealth.status,200);
  const watch=JSON.parse(adminHealth.text).watchdog;
  assert.equal(watch.status,'healthy');assert.equal(Object.hasOwn(watch,'childPid'),false);
  assert.equal((await request(prod.admin,{Host:'127.0.0.1:3101',Cookie:adminCookie.replace('nitefall_beta_admin','nitefall_prod_admin')},'/api/session')).status,401);
  // The beta issuance budget was used once above. Production still has its own budget.
  for(let i=1;i<30;i++)assert.equal((await request(beta.app,betaHeaders,'/api/session','POST')).status,201);
  assert.equal((await request(beta.app,betaHeaders,'/api/session','POST')).status,429);
  assert.equal((await request(prod.app,local(prod),'/api/session','POST')).status,201);
  await checkStartupFailure(true);
  await checkStartupFailure(false);
  assert.equal((await request(prod.app,local(prod),'/api/health')).status,200);
  const legacy=await start('legacy',{...envs.production,...betaSettings});
  const legacyHeaders={...betaHeaders,'Cf-Access-Jwt-Assertion':'synthetic.fixture.assertion',
   Cookie:'__Host-nitefall_beta='+issueCookie(legacyInviteConfig)+'; __Host-nitefall_prod_session='+legacyToken};
  assert.equal((await request(legacy.app,noAccess,'/api/health')).status,403);
  assert.equal((await request(legacy.app,legacyHeaders,'/api/health')).status,200);
  assert.match(await connect(legacy,legacyHeaders),/^40/);
 }finally{
  for(const {child,exited} of children){
   if(child.exitCode===null&&child.signalCode===null)child.kill();
   await exited;
  }
  fs.rmSync(dir,{recursive:true,force:true});
 }
 console.log('PASS: beta configuration, database identity, Access rotation and transport rejection, isolated sessions, admin and TURN budgets, beta startup cleanup, and legacy beta compatibility.');
}
if(process.argv[2]==='--fixture')runFixture();
else main().catch(err=>{console.error(err);process.exitCode=1;});
