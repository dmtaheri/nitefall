'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createLocationService,lookupAddress,parseProvider,publicIP}=require('../location-validation');
const {createRateLimits}=require('../rate-limits');
const {betaConfig,issueCookie}=require('../cloudflare-beta');
const register=require('../matchmaking');
const tunnel='alright-deuce-unusable.ngrok-free.dev';
const request=(host,xff,remote='127.0.0.1')=>({headers:{host,'x-forwarded-for':xff},socket:{remoteAddress:remote}});
const epoch=Date.parse('2026-12-25T12:00:00Z');let time=epoch;let urls=[];
const provider={country_code:'US',region_code:'MD',city:'Bethesda',latitude:39.00123,longitude:-77.10234,ip:'8.8.8.8',postal_code:'private',organization:'private'};
let result=provider,fail=false;
const service=createLocationService({now:()=>time,fetcher:async url=>{urls.push(url);if(fail)throw Error('offline');return {ok:true,text:async()=>JSON.stringify(result)}}});
function newSocket(req=request(tunnel,'1.1.1.1, 8.8.8.8'),id=randomUUID()){
 return {id:randomUUID(),data:{sessionId:id,sessionExpiresAt:epoch+604800000},connected:true,request:req}
}
const base={radius:25,adultConfirmed:true,requestId:1};
async function main(){
 assert.deepEqual(lookupAddress(request(tunnel,'1.1.1.1, 8.8.8.8')),{mode:'tunnel',ip:'8.8.8.8'});
 assert.deepEqual(lookupAddress(request(tunnel,'1.1.1.1, 2606:4700:4700::1111')),{mode:'tunnel',ip:'2606:4700:4700::1111'});
 assert.equal(lookupAddress(request(tunnel,'8.8.8.8, 127.0.0.1')),null);
 assert.equal(lookupAddress(request(tunnel,'8.8.8.8','10.0.0.1')),null);
 assert.equal(lookupAddress(request(tunnel,undefined)),null);
 assert.deepEqual(lookupAddress(request('localhost:3000','8.8.8.8')),{mode:'local',ip:null});
 assert.equal(publicIP('http://evil.test'),null);assert.equal(publicIP('192.168.0.1'),null);assert.equal(publicIP('::1'),null);
 assert.equal(parseProvider({...provider,country_code:'CA'}).status,'outside');
 assert.equal(parseProvider({...provider,region_code:'NY'}).status,'outside');
 assert.equal(parseProvider({...provider,city:'Unknown',latitude:0,longitude:0}).status,'outside');
 // The named beta uses Cloudflare geolocation, without any IP.SB request.
 const beta=betaConfig({NITEFALL_ENV:'production',NODE_ENV:'production',NITEFALL_BETA_HOST:'beta.fixture.example',NITEFALL_BETA_INVITE:'i'.repeat(43),NITEFALL_TURN_KEY_ID:'a'.repeat(32),NITEFALL_TURN_KEY_API_TOKEN:'b'.repeat(64)});
 const cfHeaders={host:beta.host,'x-forwarded-proto':'https','cf-access-jwt-assertion':'fixture.only.assertion',cookie:'__Host-nitefall_beta='+issueCookie(beta,time),
  'cf-ipcountry':'US','cf-region-code':'MD','cf-ipcity':'Bethesda','cf-iplatitude':'39.00123','cf-iplongitude':'-77.10234','cf-connecting-ip':'8.8.8.8','cf-postal-code':'private'};
 const cfSocket=(extra={},remote='127.0.0.1',rawHeaders=[],authenticated=true)=>{
  const s=newSocket({headers:{...cfHeaders,...extra},socket:{remoteAddress:remote},rawHeaders});
  s.data.betaRelayRequired=authenticated;return s;
 };
 let outbound=0;
 const hosted=createLocationService({beta,allowDevelopment:false,now:()=>time,fetcher:async()=>{outbound++;throw Error('No external request allowed')}});
 const good=cfSocket();
 const estimate=await hosted.lookup(good);
 assert.deepEqual(estimate,{status:'ready',city:'Bethesda, MD',anchor:{lat:39,lon:-77.1},source:'ip',provider:'Cloudflare'});
 assert.equal(hosted.resolve(good,{...base,source:'ip'}).user.city,'Bethesda, MD');
 assert.equal(hosted.resolve(good,{...base,source:'ip',lat:0,lon:0}).status,'invalid-location');
 assert.equal(hosted.resolve(cfSocket(),{...base,source:'ip'}).status,'location-refresh');
 assert.ok(!JSON.stringify(estimate).includes('8.8.8.8')&&!JSON.stringify(estimate).includes('private')&&!JSON.stringify(estimate).includes('39.00123'));
 const nearby=await hosted.lookup(cfSocket({'cf-ipcity':'Unknown'}));assert.equal(nearby.city,'Bethesda, MD');
 assert.equal((await hosted.lookup(cfSocket({'cf-ipcity':'Arlington','cf-region-code':'VA','cf-iplatitude':undefined,'cf-iplongitude':undefined}))).city,'Arlington, VA');
 assert.equal((await hosted.lookup(cfSocket({'cf-ipcity':'Washington','cf-region-code':'DC','cf-iplatitude':undefined,'cf-iplongitude':undefined}))).city,'Washington, DC');
 const limited=createLocationService({beta,allowDevelopment:false,now:()=>time,limits:createRateLimits({now:()=>time,wallNow:()=>time}),fetcher:async()=>{outbound++;throw Error('No external lookup')}});
 for(let i=0;i<3;i++)assert.equal((await limited.lookup(good)).status,'ready');
 assert.equal((await limited.lookup(good)).status,'rate-limited');
 assert.equal((await hosted.lookup(cfSocket({'cf-ipcountry':'CA'}))).status,'outside');
 assert.equal((await hosted.lookup(cfSocket({'cf-region-code':'NY'}))).status,'outside');
 for(const headers of [
  {cookie:undefined},{'cf-access-jwt-assertion':undefined},{'x-forwarded-proto':'http'},
  {host:'beta.other.example'},{host:'localhost:3100'},{host:tunnel},
  {'cf-ipcountry':undefined},{'cf-ipcountry':'XX'},{'cf-region-code':undefined},
  {'cf-ipcity':'','cf-iplatitude':'','cf-iplongitude':''},
  {'cf-ipcity':'','cf-iplatitude':'Infinity','cf-iplongitude':'-77.1'}
 ])assert.equal((await hosted.lookup(cfSocket(headers))).status,'unavailable');
 assert.equal((await hosted.lookup(cfSocket({},'192.0.2.4'))).status,'unavailable');
 assert.equal((await hosted.lookup(cfSocket({},'127.0.0.1',[],false))).status,'unavailable');
 assert.equal((await hosted.lookup(cfSocket({},'127.0.0.1',['cf-ipcity','Bethesda','CF-IPCity','Arlington']))).status,'unavailable');
 assert.equal((await hosted.lookup(newSocket(request('localhost:3100','8.8.8.8')))).status,'unavailable');
 good.request.headers['cf-ipcity']='Arlington';good.request.headers['cf-region-code']='VA';
 assert.equal(hosted.resolve(good,{...base,source:'ip'}).status,'location-refresh');
 assert.equal((await hosted.lookup(good,true)).city,'Arlington, VA');
 assert.equal(outbound,0,'Hosted beta never contacts an IP provider');
 const a=newSocket(),b=newSocket();
 assert.equal(service.resolve(a,{...base,source:'ip'}).status,'location-refresh');
 const ip=await service.lookup(a);
 assert.deepEqual(ip,{status:'ready',city:'Bethesda, MD',anchor:{lat:39,lon:-77.1},source:'ip',provider:'IP.SB'});
 assert.equal(urls.at(-1),'https://api.ip.sb/geoip/8.8.8.8');
 assert.ok(!JSON.stringify(ip).includes('8.8.8.8'));assert.ok(!JSON.stringify(ip).includes('private'));
 assert.deepEqual(await service.lookup(a),ip);assert.equal(urls.length,1);
 assert.equal(service.resolve(b,{...base,source:'ip'}).status,'location-refresh');
 assert.equal(service.resolve(a,{...base,source:'ip',lat:39,lon:-77.1}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'ip',city:'Arlington, VA'}).user.city,'Bethesda, MD');
 assert.equal(service.resolve(a,{...base,source:'manual',city:'Invalid, MD'}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'manual',city:'Bethesda, MD',lat:0,lon:0}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'manual',city:'Bethesda, MD',radius:100}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'gps',lat:'39',lon:-77.1}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'gps',lat:40,lon:-80}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'gps',lat:39.01234,lon:-77.10234}).user.lat,39);
 assert.equal(service.resolve(a,{...base,source:'manual',city:'Bethesda, MD',adultConfirmed:false}).status,'invalid-location');
 assert.equal(service.resolve(a,{...base,source:'manual',city:'Bethesda, MD'}).user.lon,-77.1);
 assert.equal(service.resolve(a,{...base,lat:39,lon:-77.1}).status,'invalid-location');
 const local=newSocket(request('localhost:3000','8.8.8.8'));
 assert.equal((await service.lookup(local)).status,'ready');assert.equal(urls.at(-1),'https://api.ip.sb/geoip');
 time+=1800001;service.sweep();assert.equal(service.resolve(a,{...base,source:'ip'}).status,'location-refresh');
 fail=true;assert.equal((await service.lookup(a)).status,'unavailable');fail=false;
 result={...provider,country_code:'CA'};assert.equal((await service.lookup(a)).status,'outside');assert.equal(service.resolve(a,{...base,source:'ip'}).status,'location-refresh');
 result=provider;assert.equal((await service.lookup(a,true)).status,'ready');
 const limits=createRateLimits({now:()=>time,wallNow:()=>time});
 const bounded=createLocationService({limits,now:()=>time,fetcher:async()=>({ok:true,text:async()=>JSON.stringify(provider)})});
 for(let i=0;i<3;i++)assert.equal((await bounded.lookup(a)).status,'ready');
 assert.equal((await bounded.lookup(a)).status,'rate-limited');
 // Test actual deployed matchmaking registration path (mock sockets).
 const sockets=new Map(),io={of:()=>({sockets}),to:id=>({emit:(...args)=>sockets.get(id)?.emit(...args)})};
 function client(){
  const s=newSocket(),handlers={},events=[];s.on=(n,f)=>handlers[n]=f;s.emit=(...args)=>events.push(args);
  sockets.set(s.id,s);service.attach(s);register(io,s,null,null,null,null,limits,service);
  return {s,events,join(data){let r;handlers['queue:join']({...base,...data},v=>r=v);return r.status},
    ip(data){return new Promise(r=>handlers['location:ip'](data,r))},
    leave(){handlers['queue:leave']({reason:'stop'})}};
 }
 const x=client(),y=client();
 assert.equal(x.join({source:'manual',city:'Paris, France'}),'invalid-location');
 assert.equal(x.join({source:'manual',city:'Bethesda, MD'}),'waiting');
 assert.equal(y.join({source:'manual',city:'Alexandria, VA',radius:5}),'waiting');
 y.leave();assert.equal(y.join({source:'manual',city:'Alexandria, VA',requestId:2}),'matched');
 assert.equal(register.getStats(io).locationSources[x.s.data.sessionId],'manual');
 assert.equal(register.getStats(io).locationSources[y.s.data.sessionId],'manual');
 x.leave();y.leave();
 assert.equal((await x.ip({ip:'8.8.8.8'})).status,'invalid-location');
 assert.equal((await x.ip({})).status,'ready');
 assert.equal(x.join({source:'ip',requestId:3}),'waiting');
 assert.equal(register.getStats(io).locationSources[x.s.data.sessionId],'ip');x.leave();
 assert.ok(!Object.hasOwn(register.getStats(io).locationSources,x.s.data.sessionId));
 console.log('PASS: trusted Cloudflare location headers, no beta IP forwarding, trusted dev tunnel/local addresses, provider bounds/failure, cache expiry and session isolation, manual/GPS/IP validation, mutual radius, rate limits, private source indicators.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
