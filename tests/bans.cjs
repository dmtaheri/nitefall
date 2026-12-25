'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createBanStore, enforceBans } = require('../bans');
const { installSessions, hashToken } = require('../sessions');
const register = require('../matchmaking');

const sessions = new Map(), restrictions = new Map();
let fail = false;
const pool = { async query(sql, values) {
    if (fail) throw Error('mock database outage');
    if (sql.includes('FROM nitefall.bans')) {
        assert.match(sql, /lifted_at IS NULL/);
        assert.match(sql, /expires_at > now\(\)/);
        return { rows: [...restrictions.values()].filter(row =>
            !row.lifted_at && (row.expires_at === null || row.expires_at > Date.now()) &&
            (!values || row.session_id === values[0])) };
    }
    if (sql.startsWith('UPDATE nitefall.sessions')) {
        const row = sessions.get(values[0].toString('hex'));
        return { rows: row ? [row] : [] };
    }
    if (sql.startsWith('INSERT INTO nitefall.sessions')) {
        const row = { id: values[0], expires_at: new Date(Date.now()+604800000) };
        sessions.set(values[1].toString('hex'), row);
        return { rows: [row] };
    }
    throw Error('Unexpected SQL');
}};
const bans = createBanStore(pool);
let post, authenticate;
installSessions({ post(_path, fn) { post = fn; } }, { use(fn) { authenticate = fn; } }, pool, bans);
const req = { headers: { host:'localhost:3000', origin:'http://localhost:3000' } };
async function bootstrap(request) {
    const res = { code:200, set(){}, status(code){ this.code=code;return this; },
        cookie(name,value){this.cookieValue=name+'='+value;return this;},
        json(body){this.body=body;return this;} };
    await post(request,res); return res;
}
async function auth(request) {
    const socket={request,data:{}};
    let error; await authenticate(socket,e=>{error=e});
    return {socket,error};
}
const sockets = new Map();
const io = { of(){return {sockets}}, to(id){return {emit:(...args)=>sockets.get(id)?.emit(...args)}} };
function client(sessionId) {
    const events=[], handlers={};
    const socket={id:randomUUID(),data:{sessionId}, on(name,fn){handlers[name]=fn},
        emit(name,data){events.push([name,data])},
        disconnect(){sockets.delete(this.id);handlers.disconnect?.()}};
    sockets.set(socket.id,socket);
    register(io,socket,pool,null,bans);
    return {socket,events,join(){let result;handlers['queue:join']({lat:39,lon:-77.1,radius:25,requestId:1,adultConfirmed:true},r=>result=r);return result.status;}};
}

(async()=>{
    await bans.refresh();
    const first=await bootstrap(req); assert.equal(first.code,201);
    const existing={headers:{...req.headers,cookie:first.cookieValue}};
    const {socket}=await auth(existing);
    const id=socket.data.sessionId;
    assert.ok(id);
    const a=client(id), b=client(randomUUID()), otherTab=client(id);
    assert.equal(a.join(),'waiting');assert.equal(b.join(),'matched');
    const expires=new Date(Date.now()+60000);
    restrictions.set(id,{session_id:id,expires_at:expires,lifted_at:null});
    assert.deepEqual(await bans.find(id),{expiresAt:expires.toISOString()});
    // A banned session cookie is preserved, not silently replaced.
    const denied=await bootstrap(existing);
    assert.equal(denied.code,403);
    assert.equal(denied.body.error,'session-banned');
    assert.equal(denied.cookieValue,undefined);
    assert.equal(sessions.size,1);
    const rejected=await auth(existing);
    assert.equal(rejected.error.message,'SESSION_BANNED');
    assert.equal(rejected.error.data.expiresAt,expires.toISOString());
    await bans.refresh(); enforceBans(io,bans);
    assert.ok(!sockets.has(a.socket.id));assert.ok(!sockets.has(otherTab.socket.id));
    assert.ok(sockets.has(b.socket.id));assert.equal(b.events.at(-1)[0],'match:ended');
    assert.equal(a.events.at(-1)[0],'session:banned');
    const banned=client(id);assert.equal(banned.join(),'banned');
    assert.ok(!sockets.has(banned.socket.id));
    const reloaded=createBanStore(pool);await reloaded.refresh();assert.ok(reloaded.cached(id));
    // Another session remains allowed.
    const stranger=await bootstrap(req);assert.equal(stranger.code,201);
    assert.equal((await auth({headers:{...req.headers,cookie:stranger.cookieValue}})).error,undefined);
    restrictions.get(id).expires_at=new Date(Date.now()-1000);
    await bans.refresh();assert.equal(bans.cached(id),null);
    assert.equal((await bootstrap(existing)).code,200);
    assert.equal((await auth(existing)).socket.data.sessionId,id);
    // Indefinite restriction and explicit lift.
    restrictions.get(id).expires_at=null;await bans.refresh();
    assert.deepEqual(bans.cached(id),{expiresAt:null});
    assert.equal((await bootstrap(existing)).code,403);
    restrictions.get(id).lifted_at=new Date();await bans.refresh();
    assert.equal((await bootstrap(existing)).code,200);
    assert.equal((await auth(existing)).error,undefined);
    fail=true;await assert.rejects(bans.refresh());assert.equal(bans.isReady(),false);
    assert.equal(b.join(),'unavailable');
    assert.equal((await bootstrap(existing)).code,503);
    assert.equal((await auth(existing)).error.message,'SESSION_UNAVAILABLE');
    console.log('PASS: ban bootstrap, handshake, no replacement cookie, active chat teardown, all tabs, temporary expiry, indefinite ban, lift, restart persistence, unrelated sessions, failure handling.');
})().catch(e=>{console.error(e);process.exitCode=1});
