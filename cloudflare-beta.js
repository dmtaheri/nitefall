'use strict';
const {createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const {turnWindow}=require('./friday-schedule');
const COOKIE='__Host-nitefall_beta';
const HOST=/^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?\.trycloudflare\.com$/;
// Reserve beta.<registered-domain> for hosted beta; exact configured host is still checked.
const NAMED_HOST=/^beta\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const namedHost=host=>typeof host==='string'&&host.length<=253&&NAMED_HOST.test(host)&&!host.endsWith('.trycloudflare.com');
const vars=['NITEFALL_BETA_HOST','NITEFALL_BETA_INVITE','NITEFALL_TURN_KEY_ID','NITEFALL_TURN_KEY_API_TOKEN'];
const urlSet=new Set([
 'turn:turn.cloudflare.com:3478?transport=udp','turn:turn.cloudflare.com:3478?transport=tcp',
 'turns:turn.cloudflare.com:5349?transport=tcp','turn:turn.cloudflare.com:443?transport=udp',
 'turn:turn.cloudflare.com:80?transport=tcp','turns:turn.cloudflare.com:443?transport=tcp'
]);
function betaConfig(env=process.env){
 const [host,invite,keyId,key]=vars.map(k=>env[k]||'');
 if(![host,invite,keyId,key].some(Boolean))return null;
 if(env.NITEFALL_ENV!=='production'||env.NODE_ENV!=='production'||!(HOST.test(host)||namedHost(host))||
  !/^[A-Za-z0-9_-]{43}$/.test(invite)||!/^[a-f0-9]{32}$/i.test(keyId)||
  !/^(?:k1[A-Za-z0-9_-]{20,500}|[a-f0-9]{64})$/i.test(key))
  throw Object.assign(Error('Invalid private beta configuration'),{code:'configuration-error'});
 return {host,invite,keyId,key};
}
function betaOrigin(req,config=betaConfig()){
 if(!config||req.socket?.remoteAddress!=='127.0.0.1'||req.headers.host!==config.host||
    req.headers['x-forwarded-proto']!=='https')return null;
 // For named tunnels, cloudflared MUST validate the Access JWT (team + AUD)
 // on the exact ingress rule. This header-shape guard is not JWT validation;
 // it rejects missing/malformed assertions if the connector is misconfigured.
 if(namedHost(config.host)&&
    (typeof req.headers['cf-access-jwt-assertion']!=='string'||
    req.headers['cf-access-jwt-assertion'].length>16384||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(req.headers['cf-access-jwt-assertion'])))return null;
 if(req.headers['x-forwarded-host']!==undefined&&req.headers['x-forwarded-host']!==config.host)return null;
 if(req.headers.origin!==undefined&&req.headers.origin!=='https://'+config.host)return null;
 const sensitive=new Set(['host','origin','x-forwarded-proto','x-forwarded-host','cookie','cf-access-jwt-assertion','content-type','content-length','transfer-encoding']);
 const seen=new Set();
 for(let i=0;i<(req.rawHeaders||[]).length;i+=2){const name=req.rawHeaders[i].toLowerCase();if(!sensitive.has(name))continue;if(seen.has(name))return null;seen.add(name)}
 return 'https://'+config.host;
}
function equal(a,b){
 if(typeof a!=='string'||typeof b!=='string')return false;
 const x=Buffer.from(a),y=Buffer.from(b);
 return x.length===y.length&&timingSafeEqual(x,y);
}
function sign(config,payload){return createHmac('sha256',config.invite).update(config.host+'|'+payload).digest('base64url')}
function issueCookie(config,now=Date.now()){
 const payload=String(now+4*3600000)+'.'+randomBytes(16).toString('base64url');
 return payload+'.'+sign(config,payload);
}
function betaExpiry(req,config=betaConfig(),now=Date.now()){
 if(!betaOrigin(req,config)||typeof req.headers.cookie!=='string')return 0;
 const found=req.headers.cookie.split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='));
 if(found.length!==1)return 0;
 const token=found[0].slice(COOKIE.length+1);
 if(!/^\d{13}\.([A-Za-z0-9_-]{22})\.[A-Za-z0-9_-]{43}$/.test(token))return 0;
 const [expiry,nonce,mac]=token.split('.');
 if(Number(expiry)<=now||Number(expiry)>now+4*3600000||!equal(mac,sign(config,expiry+'.'+nonce)))return 0;
 return Number(expiry);
}
const gateHtml='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nitefall private beta</title><style>body{font:16px system-ui;background:#101521;color:#f7f7f9;display:grid;place-items:center;min-height:90vh;margin:0}main{width:min(85vw,380px)}h1{font-size:32px}input,button{box-sizing:border-box;width:100%;padding:12px;margin:8px 0;border-radius:8px;font:inherit}button{border:0;background:#a69afa;color:#171528;font-weight:700}</style><main><h1>nitefall.</h1><p>Private adult beta. Enter the invitation code shared by the host.</p><form method="post" action="/beta"><label for="invite">Invitation code</label><input id="invite" name="invite" type="password" maxlength="43" autocomplete="off" required><button>Continue</button></form></main></html>';
function createBetaGate(config,{now=Date.now}={}){
 let window=0,attempts=0;
 return async function gate(req,res,next){
  if(!config||req.headers.host!==config.host)return next();
  const origin=betaOrigin(req,config);
  function headers(){
   res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','same-origin');
   res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');
   res.setHeader('X-Robots-Tag','noindex, nofollow');res.setHeader('Strict-Transport-Security','max-age=86400');
   res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
   res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  }
  function send(code,message){headers();res.statusCode=code;res.setHeader('Content-Type','text/plain; charset=utf-8');return res.end(message)}
  function redirect(target){headers();res.statusCode=303;res.setHeader('Location',target);return res.end()}
  if(!origin)return send(403,'Request rejected.');
  const pathname=req.url.split('?')[0];
  if(req.method==='GET'&&pathname==='/beta'&&req.url!=='/beta')return redirect('/beta');
  if(req.url!=='/beta'){
   if(betaExpiry(req,config,now()))return next();
   if(req.method==='GET'&&(pathname==='/'||pathname==='/index.html'))return redirect('/beta');
   return send(403,'Private beta access required.');
  }
  if(req.method==='GET'){
   if(betaExpiry(req,config,now()))return redirect('/');
   headers();res.statusCode=200;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(gateHtml);
  }
  if(req.method!=='POST'||req.headers.origin!==origin||['cross-site','same-site'].includes(req.headers['sec-fetch-site']))return send(403,'Request rejected.');
  if(req.headers['content-type']!=='application/x-www-form-urlencoded'||req.headers['transfer-encoding']!==undefined||
   !/^\d{1,3}$/.test(req.headers['content-length']||'')||Number(req.headers['content-length'])>256)return send(400,'Request rejected.');
  const minute=Math.floor(now()/60000);
  if(window!==minute){window=minute;attempts=0}
  if(++attempts>12)return send(429,'Please wait and try again.');
  try{
   let body='',size=0;
   for await(const chunk of req){size+=chunk.length;if(size>256){req.destroy();return}body+=chunk.toString('utf8')}
   const form=new URLSearchParams(body);
   if([...form.keys()].length!==1||!equal(form.get('invite'),config.invite))return send(403,'Incorrect invitation code. Return to /beta to try again.');
   res.setHeader('Set-Cookie',COOKIE+'='+issueCookie(config,now())+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=14400');
   return redirect('/');
  }catch{return send(400,'Request rejected.')}
 };
}
function validatedIce(data){
 if(!Array.isArray(data?.iceServers)||data.iceServers.length>4)return null;
 const servers=[];
 for(const row of data.iceServers){
  if(!row||!Array.isArray(row.urls)||row.urls.length>8) return null;
  if(row.urls.every(u=>u==='stun:stun.cloudflare.com:3478'||u==='stun:stun.cloudflare.com:443'))continue;
  if(!row.urls.length||!row.urls.every(u=>urlSet.has(u))||
    typeof row.username!=='string'||!row.username.length||row.username.length>256||
    typeof row.credential!=='string'||!row.credential.length||row.credential.length>256)return null;
  servers.push({urls:[...new Set(row.urls)],username:row.username,credential:row.credential});
 }
 return servers.length?servers:null;
}
async function generateIce(config,ttl,fetcher){
 const response=await fetcher('https://rtc.live.cloudflare.com/v1/turn/keys/'+config.keyId+'/credentials/generate-ice-servers',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
  headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},
  body:JSON.stringify({ttl,customIdentifier:'nitefall-private-beta'})
 });
 if(!response.ok||!response.body)return null;
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();return null}chunks.push(Buffer.from(value))}}
 finally{reader.releaseLock()}
 return validatedIce(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
function createBetaTurn(config,schedule,{fetcher=globalThis.fetch,now=Date.now}={}){
 const entries=new Map(),pending=new Set();
 let cacheWindow=null,budgetWeek=null,issuedFriday=0,issuedBeta=0;
 function advance(state,key){
  if(cacheWindow!==key){cacheWindow=key;entries.clear()}
  if(budgetWeek!==state.start){budgetWeek=state.start;issuedFriday=0;issuedBeta=0}
 }
 function attach(socket){
  if(!config||!socket.data.betaRelayRequired)return;
  let cutoff;
  socket.on('disconnect',()=>clearTimeout(cutoff));
  function grant(key,end,row){
   socket.data.turnUntil=row.until;socket.data.betaTurnWindow=key;
   clearTimeout(cutoff);cutoff=setTimeout(()=>socket.disconnect(true),Math.max(0,end-now()));cutoff.unref?.();
  }
  socket.on('rtc:credentials',async(data,reply)=>{
   if(typeof reply!=='function')return;
   const answer=(status,more={})=>reply({status,...more});
   const t=now(),state=schedule.snapshot(),id=socket.data.sessionId,key=turnWindow(state);
   if(data?.adultConfirmed!==true||!socket.connected||!id||socket.data.sessionExpiresAt<=t||!key||!Number.isFinite(state.openUntil)||
      state.openUntil<=t)return answer('unavailable');
   advance(state,key);
   const cached=entries.get(id);
   if(cached&&cached.until>t+30000){
    grant(key,state.openUntil,cached);return answer('ready',{iceServers:cached.iceServers});
   }
   const isTest=key.startsWith('beta:');
   if((isTest&&state.openUntil-t<60000)||pending.has(id)||pending.size>=4||(isTest?issuedBeta:issuedFriday)>=24)return answer('unavailable');
   // Test windows share a weekly issuance budget, so reopening doesn't reset it.
   if(isTest)issuedBeta++;else issuedFriday++;
   pending.add(id);
   const ttl=Math.max(60,Math.min(7500,Math.ceil((state.openUntil-t)/1000)+(isTest?0:120)));
   try{
    const iceServers=await generateIce(config,ttl,fetcher),latest=schedule.snapshot(),completed=now();
    if(!iceServers||!socket.connected||socket.data.sessionExpiresAt<=completed||turnWindow(latest)!==key||
       latest.openUntil!==state.openUntil||latest.openUntil<=completed||cacheWindow!==key)return answer('unavailable');
    const row={iceServers,until:t+ttl*1000};
    if(row.until<=completed+30000)return answer('unavailable');
    entries.set(id,row);grant(key,state.openUntil,row);
    return answer('ready',{iceServers});
   }catch{return answer('unavailable')}
   finally{pending.delete(id)}
  });
 }
 // Immediate admin stop and one-second schedule polling both use this path.
 attach.enforce=(sockets,state)=>{
  const key=turnWindow(state);advance(state,key);
  for(const socket of sockets){
   if(socket.data?.betaRelayRequired&&socket.data.betaTurnWindow&&socket.data.betaTurnWindow!==key)socket.disconnect(true);
  }
 };
 return attach;
}
module.exports={betaConfig,betaOrigin,issueCookie,betaExpiry,createBetaGate,createBetaTurn,validatedIce};
