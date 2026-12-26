'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {betaConfig,betaOrigin,issueCookie,betaExpiry,createBetaGate,createBetaTurn,validatedIce}=require('../cloudflare-beta');
const {requestContext}=require('../sessions');
const {transportAllowed,publicHeaders,validPacket}=require('../security');
const {scanText}=require('../secret-scan');
const settings={NITEFALL_ENV:'production',NODE_ENV:'production',NITEFALL_BETA_HOST:'private-fixture.trycloudflare.com',NITEFALL_BETA_INVITE:'i'.repeat(43),NITEFALL_TURN_KEY_ID:'a'.repeat(32),NITEFALL_TURN_KEY_API_TOKEN:'b'.repeat(64)};
const config=betaConfig(settings),origin='https://'+config.host;
const cookie='__Host-nitefall_beta='+issueCookie(config);
const headers={Host:config.host,'X-Forwarded-Proto':'https'};
const mock=(extra={},remote='127.0.0.1')=>({headers:{host:config.host,'x-forwarded-proto':'https',...extra},socket:{remoteAddress:remote},rawHeaders:[]});
async function gateTest(){
 const gate=createBetaGate(config);
 const server=http.createServer((req,res)=>gate(req,res,()=>{res.statusCode=200;res.end('fixture')}));
 await new Promise((r,j)=>server.listen(0,'127.0.0.1',r).once('error',j));
 const port=server.address().port;
 const request=(url,{method='GET',extra={},body}={})=>new Promise((resolve,reject)=>{
  const q=http.request({hostname:'127.0.0.1',port,path:url,method,headers:{...headers,...extra}},res=>{let data='';res.on('data',d=>data+=d);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,data}))});q.on('error',reject);q.end(body)
 });
 try{
  assert.equal((await request('/')).headers.location,'/beta');
  assert.equal((await request('/api/session')).status,403);
  assert.equal((await request('/socket.io/?EIO=4')).status,403);
  assert.equal((await request('/beta')).status,200);
  assert.equal((await request('/beta',{extra:{'X-Forwarded-Proto':'http'}})).status,403);
  const post=(invite,extra={})=>{const body='invite='+invite;return request('/beta',{method:'POST',body,extra:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body),...extra}})};
  assert.equal((await post('wrong')).status,403);
  assert.equal((await post(config.invite,{Origin:'https://wrong.example'})).status,403);
  const good=await post(config.invite);
  assert.equal(good.status,303);const set=good.headers['set-cookie'][0];assert.match(set,/; Secure; HttpOnly; SameSite=Strict; Max-Age=14400/);
  assert.ok(!set.includes(config.invite));assert.equal((await request('/',{extra:{Cookie:set.split(';')[0]}})).status,200);
  assert.equal((await request('/',{extra:{Cookie:cookie+'x'}})).headers.location,'/beta');
  for(let i=0;i<12;i++)await post('wrong');
  assert.equal((await post(config.invite)).status,429);
 }finally{await new Promise(r=>server.close(r))}
}
async function turnTest(){
 let t=Date.now(),open=true,requests=0,registered;
 const start=t-1000,end=t+600000;
 const response={iceServers:[{urls:['stun:stun.cloudflare.com:3478']},{urls:['turn:turn.cloudflare.com:3478?transport=udp','turns:turn.cloudflare.com:443?transport=tcp'],username:'fixture-user',credential:'fixture-credential'}]};
 assert.deepEqual(validatedIce(response),[response.iceServers[1]]);
 assert.equal(validatedIce({iceServers:[{...response.iceServers[1],urls:['turn:other.invalid:3478']}]}),null);
 assert.equal(validatedIce({iceServers:[response.iceServers[0]]}),null);
 const attach=createBetaTurn(config,{snapshot:()=>({scheduledOpen:open,start,openUntil:end})},{now:()=>t,fetcher:async(url,options)=>{
  requests++;assert.equal(url,'https://rtc.live.cloudflare.com/v1/turn/keys/'+config.keyId+'/credentials/generate-ice-servers');
  assert.equal(options.headers.Authorization,'Bearer '+config.key);assert.equal(options.redirect,'error');
  const body=JSON.parse(options.body);assert.ok(body.ttl>=60&&body.ttl<=7500);assert.equal(body.customIdentifier,'nitefall-private-beta');
  return new Response(JSON.stringify(response),{status:201});
 }});
 function socket(id,relay=true){
  const handlers={};const s={connected:true,data:{sessionId:id,sessionExpiresAt:t+3600000,betaRelayRequired:relay},on(name,fn){handlers[name]=fn},disconnect(){this.connected=false;handlers.disconnect?.()}};
  attach(s);
  return {s,handlers,call(data={adultConfirmed:true}){return new Promise(r=>handlers['rtc:credentials'](data,r))}};
 }
 const a=socket('a');assert.equal((await a.call({})).status,'unavailable');assert.equal(requests,0);
 open=false;assert.equal((await a.call()).status,'unavailable');open=true;
 const good=await a.call();assert.equal(good.status,'ready');assert.ok(a.s.data.turnUntil>t);assert.deepEqual(good.iceServers,[response.iceServers[1]]);assert.ok(!JSON.stringify(good).includes(config.key));
 assert.equal((await a.call()).status,'ready');assert.equal(requests,1);
 assert.ok(!socket('local',false).handlers['rtc:credentials']);
 for(let i=0;i<23;i++)assert.equal((await socket('b'+i).call()).status,'ready');
 assert.equal((await socket('over').call()).status,'unavailable');assert.equal(requests,24);
 open=false;assert.equal((await a.call()).status,'unavailable');
 const bad=createBetaTurn(config,{snapshot:()=>({scheduledOpen:true,start,openUntil:end})},{now:()=>t,fetcher:async()=>new Response('bad',{status:502})});
 const q={connected:true,data:{sessionId:'bad',sessionExpiresAt:t+100000,betaRelayRequired:true},on(n,fn){if(n==='rtc:credentials')registered=fn}};
 bad(q);assert.equal((await new Promise(r=>registered({adultConfirmed:true},r))).status,'unavailable');assert.equal(q.data.turnUntil,undefined);
}
function browserTest(){
 const app=fs.readFileSync(path.join(__dirname,'../public/js/app.js'),'utf8');
 const start=app.indexOf('// Private WebRTC test using free Cloudflare STUN.'),end=app.indexOf('// Live safety actions',start);
 assert.ok(start>=0&&end>start);
 const track=kind=>({kind,readyState:'live',stop(){}});
 class Stream{constructor(t=[]){this.t=t}getTracks(){return this.t}getAudioTracks(){return this.t.filter(t=>t.kind==='audio')}getVideoTracks(){return this.t.filter(t=>t.kind==='video')}}
 const configs=[];
 class Peer{constructor(c){configs.push(c);this.connectionState='new'}addTrack(){return {}}close(){}}
 const ctx={location:{hostname:config.host},MediaStream:Stream,RTCPeerConnection:Peer,current:{live:true,id:'m'},page:'date',liveSocket:{connected:true,emit(){}},cameraStream:new Stream([track('video')]),micStream:new Stream([track('audio')]),mediaReady:()=>true,$:()=>null,render(){},closeDialog(){},stopCamera(){},stopMic(){},notify(){},setTimeout(){return 1},clearTimeout(){}};
 ctx.go=()=>vm.runInContext("closeLivePeer();page='lobby'",ctx);
 vm.createContext(ctx);
 vm.runInContext(app.match(/^function betaRelayMode\(\).*$/m)[0]+"\nlet liveRelayConfig=null;\n"+app.slice(start,end),ctx);
 vm.runInContext("liveMediaConsent=true;startLivePeer({matchId:'m',requestId:1,initiator:false})",ctx);
 assert.equal(configs.length,0);assert.equal(ctx.page,'lobby');
 vm.runInContext("page='date';liveRelayConfig={requestId:1,iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp'],username:'fixture',credential:'fixture'}]};startLivePeer({matchId:'m',requestId:1,initiator:false})",ctx);
 assert.equal(configs.length,1);assert.equal(configs[0].iceTransportPolicy,'relay');
 assert.equal(configs[0].iceServers[0].urls[0],'turn:turn.cloudflare.com:3478?transport=udp');
 vm.runInContext("closeLivePeer();page='date';startLivePeer({matchId:'m',requestId:2,initiator:false})",ctx);
 assert.equal(configs.length,1,'no stale credential or STUN fallback');
 const betaMode=app.match(/^function betaRelayMode\(\).*$/m)[0];
 const localMode=app.match(/const localMatchMode=\[[\s\S]*?\]\.includes\(window.location.hostname\)\|\|betaRelayMode\(\);/)[0];
 assert.equal(vm.runInNewContext(betaMode+'\n'+localMode+'\nlocalMatchMode',{location:{hostname:config.host},window:{location:{hostname:config.host}}}),true);
 const queueStart=app.indexOf('let liveRelayConfig=null;'),queueEnd=app.indexOf('function liveConnectionLost()',queueStart);
 const sent=[],queued={location:{hostname:config.host},localMatchMode:true,page:'queue',dialogContext:'',liveSocket:{connected:true,timeout(){return this},emit(...args){sent.push(args)}},networkAvailable:()=>true,matchingAllowed:()=>true,approved:true,locationAnchor:{lat:39,lon:-77},mediaReady:()=>true,liveSerial:0,liveRequestId:null,connectionPhase:'',locationSource:'manual',manualCity:'Bethesda, MD',prefs:{radius:25},render(){},leaveLiveQueue(){},stopCamera(){},stopMic(){},go(){},notify(){}};
 vm.createContext(queued);vm.runInContext(app.slice(queueStart,queueEnd)+'\nliveQueueJoin()',queued);
 assert.deepEqual(sent.map(x=>x[0]),['rtc:credentials']);
 const stale=sent[0][2];queued.liveRequestId=null;stale(null,{status:'ready',iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp']}]});assert.equal(sent.length,1);
 vm.runInContext('liveQueueJoin()',queued);
 sent.at(-1)[2](null,{status:'ready',iceServers:[{urls:['turn:turn.cloudflare.com:3478?transport=udp']}]});
 assert.deepEqual(sent.map(x=>x[0]),['rtc:credentials','rtc:credentials','queue:join']);
 assert.equal(sent[2][1].source,'manual');
}
async function main(){
 assert.equal(betaConfig({}),null);
 for(const e of [{...settings,NITEFALL_ENV:'development'},{...settings,NITEFALL_BETA_HOST:'evil.example'},{...settings,NITEFALL_TURN_KEY_API_TOKEN:''}])assert.throws(()=>betaConfig(e),/Invalid private beta/);
 assert.equal(betaOrigin(mock(),config),origin);assert.equal(betaOrigin(mock({},'192.0.2.10'),config),null);
 assert.equal(betaExpiry(mock({cookie}),config)>Date.now(),true);
 assert.equal(betaExpiry(mock({cookie}),config,Date.now()+5*3600000),0);
 assert.equal(betaExpiry(mock({cookie:cookie+'; '+cookie}),config),0);
 assert.equal(betaExpiry(mock({cookie}),{...config,invite:'z'.repeat(43)}),0);
 const handlers={};const fakeSocket={id:'beta-guard',data:{betaRelayRequired:true},on(e,fn){handlers[e]=fn}};
 require('../matchmaking')({of:()=>({sockets:new Map()})},fakeSocket);
 let rejected;handlers['queue:join']({},v=>rejected=v);
 assert.equal(rejected.status,'unavailable');
 fakeSocket.data={betaLocalDisabled:true};handlers['queue:join']({},v=>rejected=v);
 assert.equal(rejected.status,'unavailable');
 const saved=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));Object.assign(process.env,settings);
 try{
  assert.equal(requestContext(mock()),null);assert.equal(transportAllowed(mock()),false);
  assert.equal(requestContext(mock({cookie})).cookie,'__Host-nitefall_prod_session');
  assert.ok(publicHeaders(mock({cookie}))['Strict-Transport-Security']);
  assert.equal(transportAllowed(mock({cookie,origin:'https://wrong.example'})),false);
  assert.equal(transportAllowed(mock({cookie,origin})),true);
  assert.equal(requestContext({headers:{host:'localhost:3100','x-forwarded-for':'fake'},socket:{remoteAddress:'127.0.0.1'}}),null);
  assert.equal(requestContext({headers:{host:'localhost:3100'},socket:{remoteAddress:'127.0.0.1'}}).cookie,'nitefall_prod_session');
 }finally{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v}
 assert.ok(validPacket('rtc:credentials',{adultConfirmed:true}));assert.ok(!validPacket('rtc:credentials',{adultConfirmed:true,ttl:1000000}));
 assert.ok(scanText('NITEFALL_BETA_INVITE'+'='+config.invite).some(h=>h.rule==='credential-assignment'));
 assert.ok(scanText('NITEFALL_TURN_KEY_API_TOKEN'+'='+config.key).some(h=>h.rule==='credential-assignment'));
 await gateTest();await turnTest();browserTest();
 console.log('PASS: opt-in production beta, strict host and HTTPS, independent invite gate and cookie, expiry/rotation, origin and socket checks, server-only TURN key, Friday cutoff, bounded issuance, provider failure, relay-only browser and no fallback, secret scanning.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
