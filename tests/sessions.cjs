'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { installSessions, allowedSocketRequest, hashToken } = require('../sessions');

const host = 'alright-deuce-unusable.ngrok-free.dev';
const origin = 'https://' + host;
const cookie = '__Host-nitefall_session';
const rows = new Map();
let fail = false;
const pool = {
    async query(sql, values) {
        if (fail) throw Object.assign(new Error('Mock failure'), { code: 'TEST' });
        if (sql.startsWith('INSERT')) {
            assert.equal(values.length, 2);
            assert.ok(Buffer.isBuffer(values[1]));
            assert.equal(values[1].length, 32);
            const row = { id: values[0], expires_at: new Date(Date.now() + 604800000), revoked_at: null };
            rows.set(values[1].toString('hex'), row);
            return { rows: [row] };
        }
        assert.ok(sql.startsWith('UPDATE'));
        assert.ok(sql.includes('revoked_at IS NULL') && sql.includes('expires_at > now()'));
        const row = rows.get(values[0].toString('hex'));
        return { rows: row && !row.revoked_at && row.expires_at > Date.now() ? [row] : [] };
    }
};
let route, auth;
installSessions({ post(name, fn) { assert.equal(name, '/api/session'); route = fn; } },
    { use(fn) { auth = fn; } }, pool);

function request(headers = {}) { return { headers: { host, origin, ...headers } }; }
async function post(req) {
    const response = {
        statusCode: 200,
        headers: {},
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        cookie(name, value, options) { this.cookieData = { name, value, options }; return this; },
        json(body) { this.body = body; return this; }
    };
    await route(req, response);
    return response;
}
async function authenticate(req) {
    const socket = { request: req, data: {} };
    let called = false, error;
    await auth(socket, err => { called = true; error = err; });
    assert.equal(called, true);
    return { socket, error };
}

(async () => {
    assert.equal(allowedSocketRequest(request()), true);
    assert.equal(allowedSocketRequest(request({ origin: undefined })), true);
    assert.equal(allowedSocketRequest(request({ origin: 'https://other.example' })), false);
    assert.equal(allowedSocketRequest(request({ host: 'other.example' })), false);
    assert.equal((await authenticate(request())).error.message, 'SESSION_REQUIRED');
    assert.equal((await post(request({ origin: 'https://other.example' }))).statusCode, 403);
    assert.equal((await post(request({ origin: undefined }))).statusCode, 403);
    assert.equal(rows.size, 0);

    const first = await post(request());
    assert.equal(first.statusCode, 201);
    assert.equal(first.headers['Cache-Control'], 'no-store');
    assert.equal(first.cookieData.name, cookie);
    assert.equal(first.cookieData.options.httpOnly, true);
    assert.equal(first.cookieData.options.secure, true);
    assert.equal(first.cookieData.options.sameSite, 'strict');
    assert.equal(first.cookieData.options.path, '/');
    assert.equal(first.cookieData.options.domain, undefined);
    assert.equal(first.cookieData.value.length, 43);
    assert.equal(rows.size, 1);
    assert.ok(rows.has(hashToken(first.cookieData.value).toString('hex')));
    assert.equal(JSON.stringify(first.body).includes(first.cookieData.value), false);

    const req = request({ cookie: cookie + '=' + first.cookieData.value });
    const firstSocket = await authenticate(req);
    assert.equal(firstSocket.error, undefined);
    assert.ok(firstSocket.socket.data.sessionId);
    const resumed = await post(req);
    assert.equal(resumed.statusCode, 200);
    assert.equal(resumed.cookieData, undefined);
    assert.equal(rows.size, 1);
    assert.equal((await authenticate(req)).socket.data.sessionId, firstSocket.socket.data.sessionId);
    assert.equal((await authenticate(request({ cookie: req.headers.cookie + '; ' + req.headers.cookie }))).error.message, 'SESSION_REQUIRED');

    const row = [...rows.values()][0];
    row.revoked_at = new Date();
    assert.equal((await authenticate(req)).error.message, 'SESSION_REQUIRED');
    const second = await post(req);
    assert.equal(second.statusCode, 201);
    assert.equal(rows.size, 2);
    const secondRow = [...rows.values()][1];
    secondRow.expires_at = new Date(Date.now() - 1000);
    assert.equal((await authenticate(request({ cookie: cookie + '=' + second.cookieData.value }))).error.message, 'SESSION_REQUIRED');

    const local = await post(request({ host: 'localhost:3000', origin: 'http://localhost:3000' }));
    assert.equal(local.cookieData.name, 'nitefall_session');
    assert.equal(local.cookieData.options.secure, false);
    assert.equal(local.statusCode, 201);
    fail = true;
    assert.equal((await post(req)).statusCode, 503);
    assert.equal((await authenticate(req)).error.message, 'SESSION_UNAVAILABLE');
    console.log('PASS: secure cookie, hash-only storage, reuse, invalid/duplicate cookie, expiry, revocation, origin restrictions, database failure.');

    // The browser must fetch its session before connecting the existing Socket.IO client.
    const events = [];
    const handlers = {};
    const socket = {
        connected: false,
        on(name, handler) { handlers[name] = handler; },
        connect() { events.push('socket.connect'); }
    };
    const context = {
        io: options => { assert.equal(options.autoConnect, false); return socket; },
        localMatchMode: true,
        attachLiveMatchmaking(s) { assert.equal(s, socket); events.push('attach'); },
        document: { readyState: 'complete' },
        fetch: async (url, opts) => {
            assert.equal(url, '/api/session');
            assert.equal(opts.method, 'POST');
            assert.equal(opts.credentials, 'same-origin');
            events.push('fetch');
            return { ok: true, json: async () => ({ status: 'ready' }) };
        },
        console
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/socket-client.js'), 'utf8'), context);
    await new Promise(setImmediate);
    assert.deepEqual(events, ['attach', 'fetch', 'socket.connect']);
    console.log('PASS: browser initialization creates/resumes session before Socket.IO connect.');
})().catch(err => { console.error(err); process.exitCode = 1; });
