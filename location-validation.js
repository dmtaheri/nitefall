'use strict';
const net=require('node:net');
const {betaExpiry}=require('./cloudflare-beta');
const cities=require('./analytics-cities.json');
const cityByName=new Map(cities.map(c=>[c[0],c]));
const TUNNEL='alright-deuce-unusable.ngrok-free.dev';
const TTL=30*60*1000;
const MAX_CACHE=5000;
const validRadius=r=>Number.isInteger(r)&&r>=5&&r<=50&&r%5===0;
const finite=(lat,lon)=>Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180;
const rounded=(lat,lon)=>({lat:Math.round(lat*20)/20,lon:Math.round(lon*20)/20});
function miles(lat,lon,a,b){
 const r=Math.PI/180,x=Math.sin((a-lat)*r/2)**2+Math.cos(lat*r)*Math.cos(a*r)*Math.sin((b-lon)*r/2)**2;
 return 3958.8*2*Math.asin(Math.sqrt(Math.min(1,x)));
}
function nearest(lat,lon,region){
 if(!finite(lat,lon))return null;
 let closest=null,best=Infinity;
 for(const c of cities){if(region&&!c[0].endsWith(', '+region))continue;const d=miles(lat,lon,c[1],c[2]);if(d<best){best=d;closest=c}}
 return best<=12?closest:null;
}
function publicIP(value){
 if(typeof value!=='string'||value.length>64)return null;
 let v=value.trim().toLowerCase();
 if(v.startsWith('::ffff:'))v=v.slice(7);
 const kind=net.isIP(v);
 if(kind===4){
  const [a,b,c]=v.split('.').map(Number);
  if(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a===192&&b===0||a===198&&(b===18||b===19)||a===198&&b===51&&c===100||a===203&&b===0&&c===113)return null;
  return v;
 }
 // Only global-unicast IPv6, not local/link-local/multicast/mapped ranges.
 if(kind===6&&/^[23][0-9a-f]{3}:/.test(v)&&!/^2001:db8(?::|$)/.test(v))return v;
 return null;
}
function lookupAddress(req){
 const host=String(req?.headers?.host||'').toLowerCase();
 const remote=req?.socket?.remoteAddress;
 if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote))return null;
 if(['localhost:3000','127.0.0.1:3000'].includes(host))return {mode:'local',ip:null};
 if(host!==TUNNEL)return null;
 // ngrok appends its observed client IP at the RIGHT end; earlier values
 // can be supplied by a client. Only trust this on the configured loopback
 // dev listener behind this known tunnel. Never trust CF/other headers.
 const forwarded=req.headers['x-forwarded-for'];
 if(typeof forwarded!=='string'||forwarded.length>2048)return null;
 const ip=publicIP(forwarded.split(',').at(-1));
 return ip?{mode:'tunnel',ip}:null;
}
function parseProvider(data,provider='IP.SB'){
 if(!data||typeof data!=='object'||data.error||data.success===false)return {status:'unavailable'};
 const country=String(data.country_code||data.country||'').toUpperCase();
 if(!country)return {status:'unavailable'};
 if(!['US','USA','UNITED STATES'].includes(country))return {status:'outside'};
 const aliases={MD:'MD',MARYLAND:'MD',VA:'VA',VIRGINIA:'VA',DC:'DC','DISTRICT OF COLUMBIA':'DC','WASHINGTON DC':'DC'};
 const region=aliases[String(data.region_code||'').toUpperCase().replace(/^US-/,'')]||aliases[String(data.region||'').toUpperCase()];
 if(!region)return {status:data.region_code||data.region?'outside':'unavailable'};
 const label=String(data.city||'').trim().slice(0,60).toLowerCase();
 const named=cities.find(c=>c[0].toLowerCase()===label+', '+region.toLowerCase()||(region==='DC'&&c[0]==='Washington, DC'&&['washington','washington dc','district of columbia'].includes(label)));
 const lat=data.latitude,lon=data.longitude;
 const chosen=named||nearest(lat,lon,region);
 if(!chosen)return {status:'outside'};
 // IP location is approximate: canonical city midpoint, no raw provider
 // coordinates stored. A provider's precise-looking lat/lon is not GPS.
 return {status:'ready',city:chosen[0],anchor:rounded(chosen[1],chosen[2]),source:'ip',provider};
}
// Only an admitted named beta request can use the connector's location hints.
// betaExpiry also requires verified Access on the isolated beta profile.
// Managed location headers are approximate matchmaking hints, not identity,
// access control or proof of residency. Never forward the visitor IP.
function cloudflareEstimate(req,beta,now){
 if(!beta||!beta.host.startsWith('beta.')||!betaExpiry(req,beta,now))return {status:'unavailable'};
 const names=['cf-ipcountry','cf-region-code','cf-region','cf-ipcity','cf-iplatitude','cf-iplongitude'];
 const seen=new Set();
 for(let i=0;i<(req.rawHeaders||[]).length;i+=2){
  const name=req.rawHeaders[i].toLowerCase();
  if(!names.includes(name))continue;
  if(seen.has(name))return {status:'unavailable'};
  seen.add(name);
 }
 function field(name,max){
  const value=req.headers[name];
  if(typeof value!=='string'||value.length>max||/[\x00-\x1f,]/.test(value))return '';
  return value.trim();
 }
 function coordinate(name){
  const value=field(name,32);
  return /^-?\d{1,3}(?:\.\d{1,16})?$/.test(value)?Number(value):NaN;
 }
 const country=field('cf-ipcountry',2).toUpperCase();
 if(!/^[A-Z]{2}$/.test(country)||country==='XX')return {status:'unavailable'};
 if(country!=='US')return {status:'outside'};
 const regionCode=field('cf-region-code',8),region=field('cf-region',64);
 if(!regionCode&&!region)return {status:'unavailable'};
 const city=field('cf-ipcity',80),latitude=coordinate('cf-iplatitude'),longitude=coordinate('cf-iplongitude');
 if(!city&&!finite(latitude,longitude))return {status:'unavailable'};
 return parseProvider({country_code:country,region_code:regionCode,region,city,latitude,longitude},'Cloudflare');
}
function createLocationService({limits,beta=null,allowDevelopment=true,fetcher=globalThis.fetch,now=Date.now}={}){
 const cache=new Map(),pending=new Map();
 let inflight=0;
 function sweep(){const t=now();for(const [id,row] of cache)if(row.until<=t)cache.delete(id)}
 function sid(socket){return socket?.data?.sessionId}
 async function lookup(socket,refresh=false){
  const id=sid(socket);
  if(!id||!socket.connected||!Number.isFinite(socket.data.sessionExpiresAt)||socket.data.sessionExpiresAt<=now())return {status:'unavailable'};
  const budget=limits?.take('ipLookup',id);
  if(budget&&!budget.allowed)return {status:'rate-limited',retryAfterMs:budget.retryAfterMs};
  sweep();
  if(beta&&socket.request?.headers?.host===beta.host){
   if(!socket.data.betaRelayRequired)return {status:'unavailable'};
   const estimate=cloudflareEstimate(socket.request,beta,now());
   // One bounded per-session canonical estimate; never cache proxy headers,
   // the original IP, raw coordinates or the JWT. Re-evaluate on reconnect.
   if(estimate.status==='ready'||estimate.status==='outside'){
    if(!cache.has(id)&&cache.size>=MAX_CACHE)return {status:'unavailable'};
    cache.set(id,{value:estimate,until:now()+TTL});
   }else cache.delete(id);
   return estimate;
  }
  if(!allowDevelopment||socket.data.betaRelayRequired)return {status:'unavailable'};
  const address=lookupAddress(socket.request);
  if(!address)return {status:'unavailable'};
  // Cached by session, not by IP; no IP address is retained in the cache.
  const cached=cache.get(id);
  if(cached&&!refresh)return cached.value;
  if(pending.has(id))return {status:'unavailable'};
  if((!cached&&cache.size>=MAX_CACHE)||inflight>=4)return {status:'unavailable'};
  const providerBudget=limits?.take('ipProvider');
  if(providerBudget&&!providerBudget.allowed)return {status:'rate-limited',retryAfterMs:providerBudget.retryAfterMs};
  const marker={};pending.set(id,marker);inflight++;if(refresh)cache.delete(id);
  try{
   const url='https://api.ip.sb/geoip'+(address.mode==='tunnel'?'/'+encodeURIComponent(address.ip):'');
   const res=await fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(4500),headers:{Accept:'application/json'}});
   if(!res.ok)return {status:'unavailable'};
   // Provider response is small JSON. Bound the payload and retain only the
   // canonical city, never ISP, postal code, raw IP or raw coordinates.
   const reader=res.body?.getReader();
   let data;
   if(reader){
    let size=0;const chunks=[];
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();return {status:'unavailable'}}chunks.push(Buffer.from(value))}}
    finally{reader.releaseLock()}
    data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   }else{const raw=await res.text();if(raw.length>16384)return {status:'unavailable'};data=JSON.parse(raw)}
   const result=parseProvider(data);
   if(!socket.connected||socket.data.sessionExpiresAt<=now())return {status:'unavailable'};
   if(result.status==='ready'||result.status==='outside')cache.set(id,{value:result,until:now()+TTL});
   return result;
  }catch{return {status:'unavailable'}}
  finally{if(pending.get(id)===marker)pending.delete(id);inflight--}
 }
 function resolve(socket,data){
  if(!data||!validRadius(data.radius)||data.adultConfirmed!==true||!Number.isSafeInteger(data.requestId)||data.requestId<=0)return {status:'invalid-location'};
  let anchor,city;
  if(data.source==='manual'){
   const canonical=typeof data.city==='string'&&cityByName.get(data.city);
   if(!canonical)return {status:'invalid-location'};
   // Never let coordinates override the selected city.
   if('lat' in data||'lon' in data)return {status:'invalid-location'};
   anchor=rounded(canonical[1],canonical[2]);city=canonical[0];
  }else if(data.source==='gps'){
   if(!finite(data.lat,data.lon))return {status:'invalid-location'};
   anchor=rounded(data.lat,data.lon);
   const c=nearest(anchor.lat,anchor.lon);
   if(!c)return {status:'invalid-location'};
   city=c[0];
  }else if(data.source==='ip'){
   if('lat' in data||'lon' in data)return {status:'invalid-location'};
   if(beta&&socket.request?.headers?.host===beta.host){
    if(!socket.data.betaRelayRequired)return {status:'location-refresh'};
    const estimate=cloudflareEstimate(socket.request,beta,now());
    const cached=cache.get(sid(socket));
    if(estimate.status!=='ready'||cached?.value.city!==estimate.city||cached?.value.provider!=='Cloudflare')return {status:'location-refresh'};
   }else if(!allowDevelopment||socket.data.betaRelayRequired)return {status:'location-refresh'};
   const row=cache.get(sid(socket));
   if(!row||row.until<=now()||row.value.status!=='ready')return {status:'location-refresh'};
   anchor=row.value.anchor;city=row.value.city;
  }else return {status:'invalid-location'};
  return {status:'ready',user:{...anchor,city,source:data.source,radius:data.radius,requestId:data.requestId}};
 }
 function attach(socket){
  socket.on('location:ip',async(data,reply)=>{
   const respond=typeof reply==='function'?reply:()=>{};
   if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>k!=='refresh')||(data.refresh!==undefined&&typeof data.refresh!=='boolean')){limits?.record('ipLookup','invalid-input',sid(socket));return respond({status:'invalid-location'})}
   respond(await lookup(socket,data.refresh===true));
  });
 }
 return {lookup,resolve,attach,sweep};
}
module.exports={createLocationService,lookupAddress,parseProvider,nearest,publicIP,cities};
