'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),files=new Map();
function edit(file,fn){
 const f=path.join(root,file),raw=fs.readFileSync(f,'utf8');
 const input=raw.replace(/\r\n/g,'\n'),out=fn(input);
 files.set(f,raw.includes('\r\n')?out.replace(/\n/g,'\r\n'):out);
}
function replace(s,a,b){
 if(s.includes(b))return s;
 if(s.split(a).length!==2)throw Error('Expected exactly one matching anchor: '+a.slice(0,90));
 return s.replace(a,b);
}
try{
 edit('runtime-config.js',s=>replace(s,"    const p=profileFor(env);","    const p=profileFor(env);\n    require('./cloudflare-beta').betaConfig(env);"));
 edit('sessions.js',s=>{
  s=replace(s,"const {profileFor}=require('./runtime-config');","const {profileFor}=require('./runtime-config');\nconst {betaConfig,betaExpiry}=require('./cloudflare-beta');");
  s=replace(s,"    // Production preparation stays private, not behind the development tunnel.","    const beta=betaConfig();\n    if(beta&&host===beta.host){\n        const expiry=betaExpiry(req,beta);\n        return expiry?{origin:'https://'+beta.host,secure:true,cookie:'__Host-nitefall_prod_session',betaExpiresAt:expiry}:null;\n    }\n    // Production stays private except the explicitly invited beta hostname.");
  s=replace(s,"            socket.data.sessionExpiresAt = new Date(session.expires_at).getTime();","            socket.data.sessionExpiresAt = Math.min(new Date(session.expires_at).getTime(),ctx.betaExpiresAt||Infinity);\n            socket.data.betaRelayRequired=Boolean(ctx.betaExpiresAt);\n            socket.data.betaLocalDisabled=Boolean(betaConfig()&&!ctx.betaExpiresAt);");
  return s;
 });
 edit('server.js',s=>{
  s=replace(s,"const { createLocationService, cities } = require('./location-validation');","const { createLocationService, cities } = require('./location-validation');\nconst {betaConfig,createBetaGate,createBetaTurn}=require('./cloudflare-beta');\nconst beta=betaConfig();");
  s=replace(s,"const schedule=createFridaySchedule();","const schedule=createFridaySchedule();\nconst attachBetaTurn=createBetaTurn(beta,schedule);");
  s=replace(s,"app.use((req,res,next)=>publicRequest(req,res,next,limits));","app.use(createBetaGate(beta));\napp.use((req,res,next)=>publicRequest(req,res,next,limits));");
  s=replace(s,"    attachPacketSecurity(socket,limits);","    attachPacketSecurity(socket,limits);\n    attachBetaTurn(socket);");
  s=replace(s,"()=>connections.snapshot(),schedule,","()=>({...connections.snapshot(),betaRelayEnabled:Boolean(beta)}),schedule,");
  s=replace(s,"console.log('STUN-only connection diagnostics active (no TURN)');","console.log(beta?'Private Cloudflare beta relay enabled':'STUN-only connection diagnostics active (no TURN)');");
  return s;
 });
 edit('security.js',s=>replace(s,"    'rtc:signal':['matchId','description','candidate'],","    'rtc:credentials':['adultConfirmed'],\n    'rtc:signal':['matchId','description','candidate'],"));
 edit('matchmaking.js',s=>replace(s,"        if (bans && !bans.isReady()) return respond({ status: 'unavailable' });","        if(socket.data?.betaLocalDisabled||socket.data?.betaRelayRequired&&(!Number.isFinite(socket.data.turnUntil)||socket.data.turnUntil<=Date.now()+30000))return respond({status:'unavailable'});\n        if (bans && !bans.isReady()) return respond({ status: 'unavailable' });"));
 edit('public/js/app.js',s=>{
  s=replace(s,"].includes(window.location.hostname);","].includes(window.location.hostname)||betaRelayMode();");
  s=replace(s,'function liveQueueJoin(){',"let liveRelayConfig=null;\nfunction betaRelayMode(){return typeof globalThis.location?.hostname==='string'&&/^[a-z0-9-]+\\.trycloudflare\\.com$/.test(globalThis.location.hostname)}\nfunction liveQueueJoin(){");
  s=replace(s," const requestId=++liveSerial;liveRequestId=requestId;connectionPhase='searching';render();\n liveSocket.timeout(5000).emit('queue:join',{"," const requestId=++liveSerial;liveRequestId=requestId;connectionPhase='searching';render();\n liveRelayConfig=null;\n const join=()=>liveSocket.timeout(5000).emit('queue:join',{");
  s=replace(s," })\n}\nfunction liveConnectionLost(){"," })\n if(!betaRelayMode())return join();\n liveSocket.timeout(8000).emit('rtc:credentials',{adultConfirmed:true},(error,response)=>{\n  if(liveRequestId!==requestId||page!=='queue'||!liveSocket?.connected)return;\n  if(error||response?.status!=='ready'||!Array.isArray(response.iceServers)||!response.iceServers.length){\n   leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('Private video relay unavailable. Try again later.');return\n  }\n  liveRelayConfig={requestId,iceServers:response.iceServers};join();\n });\n}\nfunction liveConnectionLost(){");
  // Keep the complete local test STUN path intact: no hosted direct fallback.
  s=replace(s,"  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });","  const relay=typeof betaRelayMode==='function'&&betaRelayMode();\n  if(relay&&(!liveRelayConfig||liveRelayConfig.requestId!==data.requestId))throw Error('Private relay required');\n  const pc = new RTCPeerConnection(relay?{iceServers:liveRelayConfig.iceServers,iceTransportPolicy:'relay'}:{ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });\n  if(relay)liveRelayConfig=null;");
  s=replace(s," liveRequestId=null;liveChatPending=null;\n if((active||reason==='stop')"," liveRequestId=null;liveChatPending=null;\n if(typeof liveRelayConfig!=='undefined')liveRelayConfig=null;\n if((active||reason==='stop')");
  s=replace(s,'// Private WebRTC test using free Cloudflare STUN. TURN is not configured.','// Private WebRTC test using free Cloudflare STUN. Hosted beta uses TURN only.');
  // Correct the existing disclosures, not the frontpage layout.
  s=replace(s,"This private test sends your camera and microphone directly to your matched browser after you start.","This private test sends your camera and microphone to your matched browser after you start.");
  s=replace(s,"Cloudflare STUN assists the connection; direct calls may reveal your public IP address to your partner.","Hosted Cloudflare beta calls require encrypted TURN relay; local STUN-only tests may reveal your public IP address to your partner.");
  s=replace(s,"After you consent and match, WebRTC sends your camera and microphone directly to the matched browser. Free Cloudflare STUN helps discover a public network address for direct connections. Cloudflare receives connection information, and your chat partner could learn your public IP address. No TURN relay is configured.","After you consent and match, WebRTC sends camera and microphone media to the matched browser. The hosted Cloudflare beta relays encrypted media through Cloudflare TURN; the local STUN-only test uses direct connections and may reveal your public IP to your partner. Cloudflare receives network information.");
  s=replace(s,"Consented video and audio are sent directly between matched browsers.","Consented video and audio use WebRTC; hosted beta calls require Cloudflare TURN relay.");
  s=replace(s,"Free Cloudflare STUN receives network connection information to assist direct video calls; TURN is not configured.","Cloudflare Tunnel forwards beta website traffic; Cloudflare email access processes invited email addresses and Cloudflare TURN relays encrypted media and processes connection information. The hosted beta supports manual city or GPS instead of sending proxy IP addresses to IP.SB. Local STUN-only tests can use direct video calls.");
  s=replace(s,"No live SMS, age-verification, advertising, analytics or video relay provider is integrated. Hosting is not yet specified.","No live SMS or age-verification provider is integrated. Beta hosting is on a private operator-controlled computer.");
  s=replace(s,"Cloudflare STUN assists private live video connections. Hosting is not selected. Live video relay, SMS, age-assurance, moderation, analytics and payment providers have not been integrated.","Cloudflare Tunnel and TURN provide hosted beta access and encrypted video relay; local tests use Cloudflare STUN. Cloudflare may process invited email addresses and network data. SMS, age-assurance and payment providers have not been integrated.");
  s=replace(s,"For the configured ngrok tunnel, the backend uses the proxy-observed public IP; on localhost, IP.SB estimates the server computer’s public IP.","For the configured development ngrok tunnel, the backend uses the proxy-observed public IP; on development localhost, IP.SB estimates the server computer’s public IP. Hosted beta users choose a city manually or use optional GPS; the beta does not forward proxy IPs to IP.SB.");
  s=replace(s,"This prototype does not ask for your name or email.","Nitefall does not ask for your name or email; the hosted beta uses Cloudflare email access before Nitefall opens.");
  return s;
 });
 edit('admin/index.html',s=>replace(s,'<p class="panel-note">Cloudflare STUN · Direct WebRTC · No TURN relay configured. No paid relay usage. Direct connections may expose IP addresses to partners. Diagnostics do not store network addresses, SDP, media or chat content.</p>','<p id="connections-ice" class="panel-note">Loading ICE configuration…</p>'));
 edit('admin/admin.js',s=>replace(s,'function renderConnections(r){',"function renderConnections(r){\n $('connections-ice').textContent=r.betaRelayEnabled===true?'Private Cloudflare beta · TURN relay required · Local matching disabled while hosted beta is enabled. Check Realtime usage in Cloudflare; diagnostics do not store network addresses, SDP, media or chat content.':'Cloudflare STUN · Direct local WebRTC · No TURN relay configured. Direct connections may expose IP addresses to partners. Diagnostics do not store network addresses, SDP, media or chat content.';"));
 edit('secret-scan.js',s=>replace(s,'|NITEFALL_WATCHDOG_TOKEN|GH_TOKEN|','|NITEFALL_WATCHDOG_TOKEN|NITEFALL_BETA_INVITE|NITEFALL_TURN_KEY_API_TOKEN|TURN_KEY_API_TOKEN|GH_TOKEN|'));
 edit('.github/workflows/nitefall-regression.yml',s=>replace(s,"        run: node integration/database-migrations-postgres.cjs","        run: node integration/database-migrations-postgres.cjs\n      - name: Verify Cloudflare private beta safety\n        run: node integration/cloudflare-beta-test.cjs"));
 // Validate all anchors before writing any existing file.
 for(const [file,out] of files)if(fs.readFileSync(file,'utf8')!==out)fs.writeFileSync(file,out);
 console.log('Cloudflare private beta integration applied (no frontend layout or database changes).');
}catch(err){console.error('Cloudflare update not applied:',err.message);process.exitCode=1}
