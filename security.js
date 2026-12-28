'use strict';
const {logEvent}=require('./event-log');
const {performance}=require('node:perf_hooks');
const {requestContext,allowedSocketRequest}=require('./sessions');
const commonHeaders=Object.freeze({
    'X-Content-Type-Options':'nosniff',
    'X-Frame-Options':'DENY',
    'Referrer-Policy':'no-referrer',
    'Cross-Origin-Resource-Policy':'same-origin',
    'X-XSS-Protection':'0',
    'X-Permitted-Cross-Domain-Policies':'none',
    'X-Robots-Tag':'noindex, nofollow',
    'Cache-Control':'no-store'
});
function publicHeaders(req){
    const ctx=requestContext(req);
    // Explicit WebSocket origin covers Safari's treatment of connect-src self.
    const ws=ctx?ctx.origin.replace(/^http/,'ws'):'';
    return {...commonHeaders,
        'Content-Security-Policy':[
            "default-src 'none'","script-src 'self'",
            // The existing UI has inline CSS/JS-set style properties, not inline scripts.
            "style-src 'self' 'unsafe-inline'","img-src 'self' data:",
            "font-src 'self'","media-src 'self' blob:",
            "connect-src 'self'"+(ws?' '+ws:''),
            "manifest-src 'self' data:","worker-src 'none'",
            "object-src 'none'","base-uri 'none'","frame-src 'none'",
            "frame-ancestors 'none'","form-action 'self'"
        ].join('; '),
        'Permissions-Policy':'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), browsing-topics=()',
        // Local HTTP keeps working; no HSTS preload for temporary tunnel.
        ...(ctx?.secure?{'Strict-Transport-Security':'max-age=86400'}:{})
    };
}
function duplicateSensitiveHeaders(req){
    const seen=new Set(), sensitive=new Set(['host','origin','content-length','transfer-encoding','content-type']);
    for(let i=0;i<(req.rawHeaders||[]).length;i+=2){
        const key=req.rawHeaders[i].toLowerCase();
        if(!sensitive.has(key))continue;
        if(seen.has(key))return true;
        seen.add(key);
    }
    return false;
}
function bodyDeclared(req){
    return req.headers['transfer-encoding']!==undefined||
        (req.headers['content-length']!==undefined && req.headers['content-length']!=='0');
}
function publicRequest(req,res,next,limits){
    for(const [name,value] of Object.entries(publicHeaders(req)))res.setHeader(name,value);
    const ctx=requestContext(req);
    const reject=(status,error,reason)=>{
        if(reason)limits?.record('http',reason);
        if(bodyDeclared(req))res.setHeader('Connection','close');
        return res.status(status).json({error});
    };
    if(!ctx||duplicateSensitiveHeaders(req))
        return reject(403,'request-rejected','origin-rejected');
    const raw=req.url||'';
    // Reject non-origin-form request targets and control/encoded path separators.
    if(!raw.startsWith('/')||raw.startsWith('//')||/[%](?:2f|5c|00)/i.test(raw.split('?')[0])||/[\\\x00-\x1f]/.test(raw))
        return reject(400,'invalid-request','invalid-input');
    const pathname=raw.split('?')[0];
    const api=pathname==='/api'||pathname.startsWith('/api/');
    if(api&&((req.headers.origin!==undefined&&req.headers.origin!==ctx.origin)||
            ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])))
        return reject(403,'origin-not-allowed','origin-rejected');
    if(!['GET','HEAD','POST'].includes(req.method)||(req.method==='POST'&&pathname!=='/api/session')){
        res.setHeader('Allow',pathname==='/api/session'?'POST':'GET, HEAD');
        return reject(405,'method-not-allowed','invalid-input');
    }
    if(bodyDeclared(req))return reject(413,'body-not-accepted','oversized');
    return next();
}
function transportAllowed(req){
    return allowedSocketRequest(req)&&!duplicateSensitiveHeaders(req)&&
        !['cross-site','same-site'].includes(req.headers['sec-fetch-site']);
}
function attachEngineSecurity(io,limits,authenticateAccess){
    // Runs on every Engine.IO polling request and upgrade, not only initial handshake.
    io.engine.use(async(req,res,next)=>{
        if((!authenticateAccess||await authenticateAccess(req))&&transportAllowed(req))return next();
        limits.record('socket','origin-rejected');
        return next(new Error('TRANSPORT_REJECTED'));
    });
    io.engine.on('headers',(headers,req)=>Object.assign(headers,publicHeaders(req)));
    // Avoid buffering/compressing per-socket WebSocket messages unnecessarily.
}
const keys=Object.freeze({
    'queue:join':['source','city','lat','lon','radius','adultConfirmed','requestId'],
    'queue:leave':['reason'],
    'location:ip':['refresh'],
    'chat:send':['matchId','text'],
    'rtc:credentials':['adultConfirmed'],
    'rtc:signal':['matchId','description','candidate'],
    'rtc:status':['matchId','event','reason'],
    'block:submit':['matchId'],
    'report:submit':['matchId','reason','block']
});
function plain(value){
    return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
        (Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
}
function allowedKeys(value,allowed){return plain(value)&&Object.keys(value).every(k=>allowed.includes(k))}
function validPacket(event,data){
    if(!Object.hasOwn(keys,event)||!allowedKeys(data,keys[event]))return false;
    if(event==='queue:leave')return data.reason===undefined||typeof data.reason==='string'&&data.reason.length<=32;
    if(event==='rtc:signal'){
        // Browser SDP and ICE candidate objects are reconstructed by the relay.
        // usernameFragment is emitted by some browsers but never stored.
        if(data.description!==undefined&&!allowedKeys(data.description,['type','sdp']))return false;
        if(data.candidate!==undefined&&!allowedKeys(data.candidate,['candidate','sdpMid','sdpMLineIndex','usernameFragment']))return false;
    }
    return true;
}
function attachPacketSecurity(socket,limits,{clock=()=>performance.now(),wall=Date.now}={}){
    let start=clock(),packets=0,rejected=0;
    // Socket.IO emits middleware errors as socket error events. Intentionally
    // do not log packet contents, descriptions, ICE candidates or credentials.
    socket.on('error',()=>{});
    socket.use((packet,next)=>{
        const now=clock();
        if(now-start>=10000){start=now;packets=0;rejected=0}
        const [event,data]=packet;
        const ack=typeof packet.at(-1)==='function'?packet.at(-1):null;
        const count=packet.length-(ack?1:0);
        function reject(reason,disconnect=false){
            limits.record('socket',reason,socket.data.sessionId);
            // Any malformed/over-limit packet fails closed; disconnect repeated abuse.
            if(ack)ack({status:'invalid-request'});
            if(disconnect||++rejected>=20)socket.disconnect(true);
            return next(new Error('PACKET_REJECTED'));
        }
        if(!Number.isFinite(socket.data.sessionExpiresAt)||socket.data.sessionExpiresAt<=wall()){
            socket.disconnect(true);return next(new Error('SESSION_EXPIRED'));
        }
        if(++packets>600)return reject('rate-limit',true);
        // Stop/Next always stays available for normal clients, even when a
        // malformed leave reason is sent. A revoked socket is disconnected.
        if(event==='queue:leave'&&count<=2&&!validPacket(event,data)){
            limits.record('socket','invalid-input',socket.data.sessionId);
            if(count===1){packet.splice(1,0,{reason:'leave'})}
            else packet[1]={reason:'leave'};
            return next();
        }
        if(count!==2||!validPacket(event,data))return reject('invalid-input');
        return next();
    });
}
async function revalidateConnectedSessions(io,pool){
    const current=[...io.of('/').sockets.values()];
    if(!current.length)return;
    const ids=[...new Set(current.map(s=>s.data.sessionId))];
    const result=await pool.query(
        'SELECT id FROM nitefall.sessions WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL AND expires_at > now()',[ids]);
    const valid=new Set(result.rows.map(row=>row.id));
    for(const socket of current)if(!valid.has(socket.data.sessionId)&&io.of('/').sockets.get(socket.id)===socket)socket.disconnect(true);
}
function genericHttpError(err,req,res,next){
    // Error internals stay off the wire; do not log supplied request paths or data.
    if(res.headersSent)return next(err);
    const safe=Number.isInteger(err?.status)&&[400,403,404,413,415,416].includes(err.status)?err.status:500;
    if(safe===500){logEvent('public-http-error',err);console.error('Public HTTP request failed');}
    return res.status(safe).json({error:safe===500?'service-unavailable':'request-rejected'});
}
module.exports={commonHeaders,publicHeaders,publicRequest,duplicateSensitiveHeaders,bodyDeclared,transportAllowed,attachEngineSecurity,validPacket,attachPacketSecurity,revalidateConnectedSessions,genericHttpError};
