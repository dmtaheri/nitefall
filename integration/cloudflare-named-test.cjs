'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {betaConfig,betaOrigin,betaExpiry,issueCookie,createBetaGate}=require('../cloudflare-beta');
const env={NITEFALL_ENV:'production',NODE_ENV:'production',NITEFALL_BETA_HOST:'beta.nitefall.example',NITEFALL_BETA_INVITE:'i'.repeat(43),NITEFALL_TURN_KEY_ID:'a'.repeat(32),NITEFALL_TURN_KEY_API_TOKEN:'b'.repeat(64)};
const cfg=betaConfig(env),origin='https://'+cfg.host;
const assertion='synthetic.fixture.assertion'; // shape only; actual signature verification belongs to cloudflared
const base={host:cfg.host,'x-forwarded-proto':'https','cf-access-jwt-assertion':assertion};
const req=(extra={},remote='127.0.0.1',rawHeaders=[])=>({headers:{...base,...extra},socket:{remoteAddress:remote},rawHeaders});
async function main(){
 assert.equal(betaOrigin(req(),cfg),origin);
 for(const host of ['evil.example','beta.localhost','beta.example.123','beta.-bad.example','beta.example.com:443','beta.example.com/','beta.example.com.evil/path','*.example.com','beta.example.com.'])assert.throws(()=>betaConfig({...env,NITEFALL_BETA_HOST:host}));
 assert.throws(()=>betaConfig({...env,NITEFALL_ENV:'development'}));
 assert.equal(betaConfig({}),null);
 assert.equal(betaOrigin(req({'cf-access-jwt-assertion':undefined}),cfg),null);
 assert.equal(betaOrigin(req({'cf-access-jwt-assertion':'not-a-jwt'}),cfg),null);
 assert.equal(betaOrigin(req({'x-forwarded-proto':'http'}),cfg),null);
 assert.equal(betaOrigin(req({host:'beta.other.example'}),cfg),null);
 assert.equal(betaOrigin(req({},'192.0.2.4'),cfg),null);
 assert.equal(betaOrigin(req({},'127.0.0.1',['Cf-Access-Jwt-Assertion',assertion,'cf-access-jwt-assertion',assertion]),cfg),null);
 const gate=createBetaGate(cfg),cookie='__Host-nitefall_beta='+issueCookie(cfg);
 assert.equal(betaExpiry(req({cookie,'cf-access-jwt-assertion':undefined}),cfg),0);
 assert.ok(betaExpiry(req({cookie}),cfg)>Date.now());
 const server=http.createServer((q,r)=>gate(q,r,()=>r.end('fixture')));
 await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
 const request=(url,{method='GET',extra={},body}={})=>new Promise((resolve,reject)=>{
  const headers={...base,...extra};for(const name of Object.keys(headers))if(headers[name]===undefined)delete headers[name];
  const q=http.request({host:'127.0.0.1',port:server.address().port,path:url,method,headers},r=>{let data='';r.on('data',d=>data+=d);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,data}))});q.on('error',reject);q.end(body);
 });
 try{
  assert.equal((await request('/',{extra:{'cf-access-jwt-assertion':undefined}})).status,403);
  assert.equal((await request('/?utm_source=example')).headers.location,'/beta');
  assert.equal((await request('/beta?utm_source=example')).headers.location,'/beta');
  const form=await request('/beta');assert.equal(form.status,200);assert.equal(form.headers['referrer-policy'],'same-origin');
  assert.equal((await request('/api/session')).status,403);
  assert.equal((await request('/socket.io/?EIO=4')).status,403);
  const post=(invite,extra={})=>{const body='invite='+invite;return request('/beta',{method:'POST',body,extra:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body),...extra}})};
  assert.equal((await post(cfg.invite,{'cf-access-jwt-assertion':undefined})).status,403);
  assert.equal((await post('wrong')).status,403);
  assert.equal((await post(cfg.invite,{Origin:'null'})).status,403);
  const good=await post(cfg.invite);assert.equal(good.status,303);
  const set=good.headers['set-cookie'][0];assert.match(set,/Secure; HttpOnly; SameSite=Strict/);
  assert.equal((await request('/',{extra:{Cookie:set.split(';')[0]}})).status,200);
  assert.equal((await request('/',{extra:{Cookie:set.split(';')[0],'cf-access-jwt-assertion':undefined}})).status,403);
 }finally{await new Promise(r=>server.close(r))}
 const app=fs.readFileSync(path.join(__dirname,'../public/js/app.js'),'utf8');
 const mode=app.match(/^function betaRelayMode\(\).*$/m)[0];
 for(const [hostname,expected] of [[cfg.host,true],['localhost',false],['127.0.0.1',false],['demo.ngrok-free.app',false],['other.example',false],['fixture.trycloudflare.com',true]])assert.equal(vm.runInNewContext(mode+';betaRelayMode()', {location:{hostname}}),expected);
 assert.match(app,/iceTransportPolicy:'relay'/);
 assert.match(app,/rtc:credentials/);
 console.log('PASS: named beta hostname, Access assertion presence guard, exact loopback host and HTTPS, canonical login, invitation cookie, browser relay mode. Connector JWT verification requires live configuration and testing.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
