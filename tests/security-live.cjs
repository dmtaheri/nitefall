'use strict';
// Run only against your own private local Nitefall instance (Node running).
const assert=require('node:assert/strict');
const http=require('node:http');
const origin='http://127.0.0.1:3000';
async function main(){
    async function get(path,options){return fetch(origin+path,options)}
    const home=await get('/');
    assert.equal(home.status,200);
    assert.match(home.headers.get('content-security-policy'),/script-src 'self';/);
    assert.match(home.headers.get('content-security-policy'),/connect-src 'self' ws:\/\/127.0.0.1:3000/);
    assert.equal(home.headers.get('x-powered-by'),null);
    assert.equal(home.headers.get('x-frame-options'),'DENY');
    assert.equal(home.headers.get('x-content-type-options'),'nosniff');
    assert.match(home.headers.get('permissions-policy'),/microphone=\(self\)/);
    assert.equal(home.headers.get('strict-transport-security'),null);
    assert.match(await home.text(),/nitefall/i);
    const health=await get('/api/health');assert.equal(health.status,200);assert.equal((await health.json()).service,'Nitefall');
    for(const file of ['/server.js','/.env','/admin/index.html','/database-cleanup.js']){
        const res=await get(file);assert.ok([403,404].includes(res.status),file+' was not protected');
    }
    const wrong=await new Promise((r,j)=>{const q=http.get(origin+'/api/health',{headers:{Host:'evil.example'}},res=>{res.resume();r(res.statusCode)});q.on('error',j)});
    assert.equal(wrong,403);
    const denied=await get('/api/session',{method:'POST',headers:{Origin:'https://evil.example'}});
    assert.equal(denied.status,403);assert.equal(denied.headers.get('set-cookie'),null);
    assert.equal((await get('/api/session',{method:'POST',headers:{Origin:origin},body:'bad'})).status,413);
    const enginePath='/socket.io/?EIO=4&transport=polling';
    const bad=await get(enginePath,{headers:{Origin:'https://evil.example'}});assert.ok([400,403].includes(bad.status));
    const handshake=await get(enginePath,{headers:{Origin:origin}});assert.equal(handshake.status,200);
    assert.equal(handshake.headers.get('x-content-type-options'),'nosniff');
    const packet=await handshake.text();assert.equal(packet[0],'0');const sid=JSON.parse(packet.slice(1)).sid;
    assert.ok(sid);
    try{
        const invalid=await get(enginePath+'&sid='+encodeURIComponent(sid),{headers:{Origin:'https://evil.example'}});
        assert.ok([400,403].includes(invalid.status));
    }finally{
        await get(enginePath+'&sid='+encodeURIComponent(sid),{method:'POST',headers:{Origin:origin,'Content-Type':'text/plain;charset=UTF-8'},body:'1'}).catch(()=>{});
    }
    console.log('PASS: live public headers, private-file isolation, host/origin/method/body guards and all Socket.IO polling requests.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
