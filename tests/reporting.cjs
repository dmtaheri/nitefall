'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const register = require('../matchmaking');
const sockets = new Map();
const io = { of() { return { sockets }; }, to(id) { return { emit: (name, data) => sockets.get(id)?.emit(name, data) }; } };
const saved = [];
let fail = false;
const pool = { async query(sql, values) {
    assert.match(sql, /^INSERT INTO nitefall\.reports/);
    assert.equal(values.length, 5);
    if (fail) throw Object.assign(Error('Mock failure'), { code: 'TEST' });
    if (saved.some(row => row[1] === values[1] && row[2] === values[2]))
        throw Object.assign(Error('Duplicate'), { code: '23505' });
    saved.push(values);
    return { rowCount: 1 };
} };
function client(id, session = randomUUID()) {
    const handlers = {}, events = [];
    const socket = { id, data: { sessionId: session }, on(name, handler) { handlers[name] = handler; },
        emit(name, data) { events.push([name, data]); } };
    sockets.set(id, socket); register(io, socket, pool);
    return { session, events, join(radius = 25, lat = 39, requestId = 1) {
        let result; handlers['queue:join']({ radius, lat, lon: -77.1, requestId, adultConfirmed: true }, r => result = r);
        return result.status;
    }, report(data) { return new Promise(resolve => handlers['report:submit'](data, resolve)); },
    leave() { handlers['queue:leave'](); },
    disconnect() { sockets.delete(id); handlers.disconnect(); } };
}
(async () => {
    const a = client('a'), duplicate = client('a-tab', a.session), b = client('b'), c = client('c');
    assert.equal(a.join(), 'waiting');
    assert.equal(duplicate.join(), 'waiting', 'same anonymous session must not match itself');
    duplicate.leave();
    assert.equal(b.join(), 'matched');
    const matchId = a.events[0][1].matchId;
    assert.equal((await c.report({ matchId, reason: 'spam' })).status, 'match-expired');
    assert.equal((await a.report({ matchId, reason: 'fake' })).status, 'invalid-report');
    assert.equal((await a.report({ matchId: randomUUID(), reason: 'spam' })).status, 'match-expired');
    a.leave(); // Reporter shuts down media before selecting a reason.
    assert.equal(b.events.at(-1)[0], 'match:ended');
    fail = true;
    assert.equal((await a.report({ matchId, reason: 'spam' })).status, 'unavailable');
    assert.equal(saved.length, 0);
    fail = false;
    const result = await a.report({ matchId, reason: 'spam', reported_session_id: c.session });
    assert.equal(result.status, 'reported');
    assert.deepEqual(saved[0], [result.reportId, matchId, a.session, b.session, 'spam']);
    assert.equal((await a.report({ matchId, reason: 'spam' })).status, 'already-reported');
    assert.equal(saved.length, 1);
    assert.equal((await b.report({ matchId, reason: 'harassment' })).status, 'reported');
    assert.deepEqual(saved[1].slice(1), [matchId, b.session, a.session, 'harassment']);
    // A third party cannot report someone else's match even after it ended.
    assert.equal((await c.report({ matchId, reason: 'other' })).status, 'match-expired');
    a.disconnect(); b.disconnect(); c.disconnect(); duplicate.disconnect();
    const d = client('d'), e = client('e');
    assert.equal(d.join(), 'waiting'); assert.equal(e.join(), 'matched');
    const second = d.events[0][1].matchId;
    e.disconnect(); // The surviving socket may still report the actual former partner.
    const realNow = Date.now; Date.now = () => realNow() + 121000;
    try { assert.equal((await d.report({ matchId: second, reason: 'other' })).status, 'match-expired'); }
    finally { Date.now = realNow; }
    d.disconnect();
    const f = client('f'), g = client('g');
    assert.equal(f.join(), 'waiting'); assert.equal(g.join(), 'matched');
    const third = f.events[0][1].matchId;
    assert.equal((await f.report({ matchId: third, reason: 'threats' })).status, 'reported');
    assert.equal(g.events.at(-1)[0], 'match:ended');
    assert.equal(f.events.at(-1)[1].reason, 'report');
    f.disconnect(); g.disconnect();
    console.log('PASS: authorized report targets, own-session exclusion, no spoofing, recent match window, DB failure/retry, duplicate protection and active match end.');
})().catch(err => { console.error(err); process.exitCode = 1; });
