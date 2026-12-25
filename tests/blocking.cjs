'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createBlockStore } = require('../blocks');
const register = require('../matchmaking');

const savedBlocks = new Map(), savedReports = [];
let failBlock = false, failReport = false;
const pair = (a,b) => a + ':' + b;
const pool = { async query(sql, values) {
    if (sql.startsWith('SELECT')) return { rows: [...savedBlocks.values()] };
    if (sql.startsWith('INSERT INTO nitefall.blocks')) {
        assert.equal(values.length, 2);
        if (failBlock) throw Object.assign(Error('mock block failure'), { code: 'TEST_BLOCK' });
        savedBlocks.set(pair(...values), { blocker_session_id: values[0], blocked_session_id: values[1] });
        return { rowCount: 1 };
    }
    assert.match(sql, /^INSERT INTO nitefall\.reports/);
    if (failReport) throw Object.assign(Error('mock report failure'), { code: 'TEST_REPORT' });
    savedReports.push(values);
    return { rowCount: 1 };
} };
const sockets = new Map();
const io = { of() { return { sockets }; }, to(id) { return { emit: (name, data) => sockets.get(id)?.emit(name, data) }; } };
let store;
function client(id, session = randomUUID()) {
    const handlers = {}, events = [];
    const socket = { id, data: { sessionId: session },
        on(name, handler) { handlers[name] = handler; },
        emit(name, data) { events.push([name, data]); } };
    sockets.set(id, socket); register(io, socket, pool, store);
    return { session, events,
        join(requestId=1) { let r; handlers['queue:join']({lat:39,lon:-77.1,radius:25,requestId,adultConfirmed:true}, x=>r=x); return r.status; },
        block(data) { return new Promise(resolve=>handlers['block:submit'](data,resolve)); },
        report(data) { return new Promise(resolve=>handlers['report:submit'](data,resolve)); },
        leave() { handlers['queue:leave'](); },
        disconnect() { sockets.delete(id); handlers.disconnect(); } };
}
(async () => {
    store = createBlockStore(pool); await store.load();
    const a = client('a'), b = client('b'), stranger = client('stranger');
    assert.equal(a.join(),'waiting'); assert.equal(b.join(),'matched');
    const matchId = a.events[0][1].matchId;
    a.leave();
    assert.equal((await stranger.block({matchId})).status,'match-expired');
    assert.equal((await a.block({matchId:randomUUID()})).status,'match-expired');
    assert.equal(savedBlocks.size,0);
    // Failure does not confirm a block or create a persistent row.
    failBlock=true; assert.equal((await a.block({matchId})).status,'unavailable');
    assert.equal(savedBlocks.size,0); assert.equal(store.isBlocked(a.session,b.session),false);
    failBlock=false;
    // Other tabs in the two sessions are currently matched.
    const aTab=client('a-tab',a.session), bTab=client('b-tab',b.session);
    assert.equal(aTab.join(),'waiting'); assert.equal(bTab.join(),'matched');
    const result=await a.block({matchId,blocked_session_id:stranger.session});
    assert.equal(result.status,'blocked');
    assert.equal(savedBlocks.size,1);
    assert.ok(savedBlocks.has(pair(a.session,b.session)), 'client-supplied target ignored');
    assert.equal(savedReports.length,0,'block only does not report');
    assert.equal(aTab.events.at(-1)[0],'match:ended');
    assert.equal(bTab.events.at(-1)[0],'match:ended');
    assert.ok(store.isBlocked(a.session,b.session)); assert.ok(store.isBlocked(b.session,a.session));
    assert.equal((await a.block({matchId})).status,'blocked'); assert.equal(savedBlocks.size,1);
    for (const c of [a,b,stranger,aTab,bTab]) c.disconnect();

    // Fresh store simulates a restart; entirely new socket IDs use the same session IDs.
    store=createBlockStore(pool); await store.load();
    const b2=client('b2',b.session), a2=client('a2',a.session), c2=client('c2');
    assert.equal(b2.join(),'waiting'); assert.equal(a2.join(),'waiting');
    assert.equal(c2.join(),'matched'); assert.equal(b2.events[0][0],'match:found');
    assert.equal(a2.events.length,0);
    for (const c of [b2,a2,c2]) c.disconnect();
    const a3=client('a3',a.session), b3=client('b3',b.session);
    assert.equal(a3.join(),'waiting'); assert.equal(b3.join(),'waiting');
    a3.disconnect(); b3.disconnect();

    // Report + block are independent confirmations; even a failed report may save a block.
    const d=client('d'), e=client('e');
    assert.equal(d.join(),'waiting'); assert.equal(e.join(),'matched');
    let id=d.events[0][1].matchId; d.leave();
    failReport=true;
    let response=await d.report({matchId:id,reason:'spam',block:true});
    assert.equal(response.status,'unavailable'); assert.equal(response.blockStatus,'blocked');
    assert.ok(store.isBlocked(d.session,e.session)); assert.equal(savedReports.length,0);
    failReport=false;
    response=await d.report({matchId:id,reason:'spam',block:true});
    assert.equal(response.status,'reported'); assert.equal(response.blockStatus,'blocked');
    assert.equal(savedReports.length,1);
    d.disconnect();e.disconnect();
    const f=client('f'),g=client('g');
    assert.equal(f.join(),'waiting');assert.equal(g.join(),'matched');
    id=f.events[0][1].matchId;f.leave();
    failBlock=true;
    response=await f.report({matchId:id,reason:'other',block:true});
    assert.equal(response.status,'reported'); assert.equal(response.blockStatus,'unavailable');
    assert.ok(!store.isBlocked(f.session,g.session));assert.equal(savedReports.length,2);
    failBlock=false;
    f.disconnect();g.disconnect();

    // Check that matchmaking cannot slip through while the DB write is pending.
    let finish;
    const deferredPool={query(sql,values){
        if(sql.startsWith('SELECT'))return Promise.resolve({rows:[]});
        return new Promise(resolve=>{finish=resolve});
    }};
    const deferred=createBlockStore(deferredPool);await deferred.load();
    const x=randomUUID(),y=randomUUID();
    const inFlight=deferred.block(x,y);
    assert.ok(deferred.isBlocked(y,x));
    await Promise.resolve();finish({rowCount:1});await inFlight;
    assert.ok(deferred.isBlocked(x,y));
    console.log('PASS: verified block targets, block-only, duplicate safety, cross-tab cleanup, symmetric exclusion, reload/restart, unrelated matching, independent report outcomes, pending-write guard.');
})().catch(err=>{console.error(err);process.exitCode=1});
