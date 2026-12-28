'use strict';
const {createPublicKey,verify}=require('node:crypto');

const KEY_TTL=5*60*1000;
const REFRESH_INTERVAL=30*1000;
const KEY_DOCUMENT_LIMIT=64*1024;
const isKeyId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);

async function readKeys(fetcher,url){
    const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(4000),headers:{Accept:'application/json'}});
    if(!response.ok){await response.body?.cancel();return null;}
    if(!response.body)return null;
    const reader=response.body.getReader(),chunks=[];
    let bytes=0;
    try {
        for(;;){
            const {done,value}=await reader.read();
            if(done)break;
            bytes+=value.byteLength;
            if(bytes>KEY_DOCUMENT_LIMIT){await reader.cancel();return null;}
            chunks.push(Buffer.from(value));
        }
    } finally {reader.releaseLock();}
    const {keys}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!Array.isArray(keys)||keys.length===0||keys.length>16)return null;
    const publicKeys=new Map();
    for(const jwk of keys){
        if(jwk?.kty!=='RSA'||!isKeyId(jwk.kid)||(jwk.alg!==undefined&&jwk.alg!=='RS256')||
            (jwk.use!==undefined&&jwk.use!=='sig'))continue;
        if(publicKeys.has(jwk.kid))return null;
        const key=createPublicKey({key:{kty:'RSA',n:jwk.n,e:jwk.e},format:'jwk'});
        if(key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails.modulusLength>=2048)publicKeys.set(jwk.kid,key);
    }
    return publicKeys.size?publicKeys:null;
}

function createAccessVerifier({issuer,audience},{fetcher=globalThis.fetch,now=Date.now}={}){
    const url=issuer+'/cdn-cgi/access/certs';
    let keys=new Map(),expiresAt=0,nextRefresh=0,pending;
    async function keyFor(id){
        const t=now();
        if(t<expiresAt&&keys.has(id))return keys.get(id);
        if(!pending&&t>=nextRefresh){
            nextRefresh=t+REFRESH_INTERVAL;
            // Only the configured issuer supplies keys. Unknown kids share the same refresh budget.
            pending=readKeys(fetcher,url).then(updated=>{
                if(updated){keys=updated;expiresAt=now()+KEY_TTL;}
            }).catch(()=>{}).finally(()=>{pending=null;});
        }
        if(pending)await pending;
        return now()<expiresAt?keys.get(id):null;
    }
    return async function verifyAssertion(assertion){
        if(typeof assertion!=='string'||assertion.length>16384||
            !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(assertion))return 0;
        try{
            const [head,body,signature]=assertion.split('.');
            const header=JSON.parse(Buffer.from(head,'base64url').toString('utf8'));
            if(header?.alg!=='RS256'||!isKeyId(header.kid)||header.crit!==undefined)return 0;
            const claims=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
            const t=now()/1000;
            if(claims?.iss!==issuer||claims.type!=='app'||!Array.isArray(claims.aud)||!claims.aud.includes(audience)||
                !Number.isSafeInteger(claims.exp)||claims.exp<=t||claims.exp>Number.MAX_SAFE_INTEGER/1000||
                !Number.isSafeInteger(claims.iat)||claims.iat>t||
                (claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>t)))return 0;
            const key=await keyFor(header.kid);
            const expires=claims.exp*1000;
            if(!key||expires<=now())return 0;
            return verify('RSA-SHA256',Buffer.from(head+'.'+body),key,Buffer.from(signature,'base64url'))?expires:0;
        }catch{return 0;}
    };
}
module.exports={createAccessVerifier};
