'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');

const PORT=3001, COOKIE='nitefall_admin', IDLE=30*60*1000, MAX=8*60*60*1000;
const digest=value=>createHash('sha256').update(value).digest();
const random=()=>randomBytes(32).toString('base64url');
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(digest(a),digest(b));
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
    'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'","Permissions-Policy":"camera=(), microphone=(), geolocation=()"};
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value))}
function readCookie(req){
    const entries=String(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+'='));
    const token=entries.length===1?entries[0].slice(COOKIE.length+1):'';
    return /^[A-Za-z0-9_-]{43}$/.test(token)?token:null;
}
function readBody(req){
    return new Promise((resolve,reject)=>{
        let bytes=0,parts=[],bad=false;
        req.on('data',chunk=>{bytes+=chunk.length;if(bytes>8192){bad=true;parts=[];}else if(!bad)parts.push(chunk);});
        req.on('end',()=>{if(bad)return reject(Object.assign(Error('Request too large.'),{status:413}));
            try{const data=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw Error();resolve(data)}
            catch{reject(Object.assign(Error('Invalid JSON.'),{status:400}))}});
        req.on('error',reject);
    });
}
function createAdminServer({password,store,port=PORT,now=Date.now}){
    if(typeof password!=='string'||password.length<16||password.length>128)throw Error('ADMIN_PASSWORD_REQUIRED');
    const passwordHash=digest(password);let auth=null,failures=0,lockUntil=0,windowStart=0;
    const host='127.0.0.1:'+port,origin='http://'+host;
    const assets=new Map([['/',['index.html','text/html; charset=utf-8']],['/admin.css',['admin.css','text/css; charset=utf-8']],['/admin.js',['admin.js','application/javascript; charset=utf-8']]]);
    function validSession(req){
        const token=readCookie(req);
        if(!auth||now()>=auth.until||now()-auth.last>=IDLE){auth=null;return null}
        if(!token||!timingSafeEqual(digest(token),auth.hash))return null;
        // Automatic overview polling does not keep an unattended admin logged in.
        if(req.method==='POST'||req.url==='/api/session')auth.last=now();
        return auth;
    }
    const server=http.createServer(async(req,res)=>{
        for(const [key,value] of Object.entries(headers))res.setHeader(key,value);
        if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||
            (req.headers.origin&&req.headers.origin!==origin)||req.headers['sec-fetch-site']==='cross-site')
            return json(res,403,{error:'Local administrator access only.'});
        const route=req.url;
        if(req.method==='GET'&&assets.has(route)){
            const [file,type]=assets.get(route);
            try{const data=fs.readFileSync(path.join(__dirname,'admin',file));res.writeHead(200,{'Content-Type':type});return res.end(data)}
            catch{return json(res,500,{error:'Dashboard assets unavailable.'})}
        }
        if(!route?.startsWith('/api/'))return json(res,404,{error:'Not found.'});
        if(req.method==='POST'&&(req.headers.origin!==origin||
            req.headers['x-nitefall-admin']!=='1'||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')))
            return json(res,403,{error:'Same-origin JSON required.'});
        try{
            if(req.method==='POST'&&route==='/api/login'){
                const time=now();
                if(time<lockUntil){res.setHeader('Retry-After',String(Math.ceil((lockUntil-time)/1000)));return json(res,429,{error:'Too many attempts. Try again in five minutes.'})}
                if(failures===0||time-windowStart>=300000){failures=0;windowStart=time}
                const data=await readBody(req);
                const candidate=typeof data.password==='string'&&data.password.length<=128?data.password:'';
                // Recheck after reading the body in case concurrent requests were queued.
                if(now()<lockUntil)return json(res,429,{error:'Too many attempts. Try again in five minutes.'});
                if(!timingSafeEqual(digest(candidate),passwordHash)){
                    if(++failures>=5)lockUntil=now()+300000;
                    return json(res,401,{error:'Incorrect administrator password.'});
                }
                failures=0;lockUntil=0;
                const token=random();auth={hash:digest(token),csrf:random(),last:now(),until:now()+MAX};
                res.setHeader('Set-Cookie',COOKIE+'='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+MAX/1000);
                return json(res,200,{csrf:auth.csrf});
            }
            const session=validSession(req);
            if(!session)return json(res,401,{error:'Administrator login required.'});
            if(req.method==='GET'&&route==='/api/session')return json(res,200,{csrf:session.csrf});
            if(req.method==='GET'&&route==='/api/schedule')return json(res,200,await store.schedule());
            if(req.method==='GET'&&route==='/api/connections')return json(res,200,await store.connections());
            if(req.method==='GET'&&route==='/api/security')return json(res,200,await store.security());
            if(req.method==='GET'&&route==='/api/overview')return json(res,200,await store.overview());
            if(req.method==='GET'&&/^\/api\/analytics\?days=(7|30)$/.test(route))return json(res,200,await store.analytics(Number(route.split('=')[1])));
            if(req.method!=='POST')return json(res,404,{error:'Not found.'});
            if(!equal(req.headers['x-csrf-token'],session.csrf))return json(res,403,{error:'Invalid request token.'});
            if(route==='/api/logout'){
                auth=null;res.setHeader('Set-Cookie',COOKIE+'=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
                return json(res,200,{status:'signed-out'});
            }
            const operations={'/api/ban':'ban','/api/lift':'lift','/api/review':'review','/api/schedule':'setSchedule'};
            if(!Object.hasOwn(operations,route))return json(res,404,{error:'Not found.'});
            const data=await readBody(req);
            if(auth!==session||now()>=session.until||now()-session.last>=IDLE)return json(res,401,{error:'Administrator session expired.'});
            return json(res,200,await store[operations[route]](data));
        }catch(err){
            if(err.status&&[400,404,409,413].includes(err.status))return json(res,err.status,{error:err.message});
            console.error('Admin operation failed:',err.code||'internal-error');return json(res,503,{error:'Dashboard database or service unavailable.'});
        }
    });
    server.requestTimeout=15000;
    server.headersTimeout=10000;
    server.maxHeadersCount=50;
    return server;
}
module.exports={createAdminServer};
