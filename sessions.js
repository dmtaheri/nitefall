'use strict';
const {logEvent}=require('./event-log');
const {profileFor}=require('./runtime-config');
const {betaConfig,betaExpiry}=require('./cloudflare-beta');

const { randomBytes, randomUUID, createHash } = require('node:crypto');

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// Private test only: explicit allowed origins; no arbitrary forwarded headers.
const hosts = new Map([
    ['localhost:3000', { origin: 'http://localhost:3000', secure: false, cookie: 'nitefall_session' }],
    ['127.0.0.1:3000', { origin: 'http://127.0.0.1:3000', secure: false, cookie: 'nitefall_session' }],
    ['alright-deuce-unusable.ngrok-free.dev', {
        origin: 'https://alright-deuce-unusable.ngrok-free.dev',
        secure: true,
        cookie: '__Host-nitefall_session'
    }]
]);

function requestContext(req) {
    const profile=profileFor();
    const host=String(req.headers.host || '').toLowerCase();
    if(profile.allowTunnel)return hosts.get(host)||null;
    const beta=betaConfig();
    if(beta&&host===beta.host){
        const expiry=betaExpiry(req,beta);
        const cookie=profile.name==='beta'?profile.cookie:'__Host-nitefall_prod_session';
        return expiry?{origin:'https://'+beta.host,secure:true,cookie,betaExpiresAt:expiry}:null;
    }
    if(profile.name==='beta')return null;
    // The production listener keeps its existing private and legacy beta routes through cutover.
    if(req.socket?.remoteAddress!=='127.0.0.1'||['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-forwarded-port','x-real-ip','via','cf-connecting-ip'].some(h=>req.headers[h]!==undefined))return null;
    if(!['localhost:'+profile.publicPort,'127.0.0.1:'+profile.publicPort].includes(host))return null;
    return {origin:'http://'+host,secure:false,cookie:profile.cookie};
}

// Socket.IO polling requests may have no Origin. Browser WebSocket requests
// and cross-origin requests that do carry Origin must match the allowed host.
function allowedSocketRequest(req) {
    const ctx = requestContext(req);
    return Boolean(ctx && !['cross-site','same-site'].includes(req.headers['sec-fetch-site']) && (req.headers.origin === undefined || req.headers.origin === ctx.origin));
}

function tokenFromCookie(header, name) {
    if (typeof header !== 'string') return null;
    const tokens = header.split(';').map(part => part.trim())
        .filter(part => part.startsWith(name + '='))
        .map(part => part.slice(name.length + 1));
    if (tokens.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(tokens[0])) return null;
    return tokens[0];
}

function hashToken(token,environment) {
    const hash=createHash('sha256');
    if(environment==='beta')hash.update('nitefall:beta:session\0','utf8');
    return hash.update(token, 'utf8').digest();
}

function createSessionStore(pool,environment) {
    return {
        async resume(token) {
            if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
            const result = await pool.query(
                'UPDATE nitefall.sessions SET last_seen_at = now() ' +
                'WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() ' +
                'RETURNING id, expires_at',
                [hashToken(token,environment)]
            );
            return result.rows[0] || null;
        },
        async create() {
            const token = randomBytes(32).toString('base64url');
            const id = randomUUID();
            const result = await pool.query(
                'INSERT INTO nitefall.sessions (id, token_hash, expires_at) ' +
                "VALUES ($1, $2, now() + interval '7 days') RETURNING id, expires_at",
                [id, hashToken(token,environment)]
            );
            return { ...result.rows[0], token };
        }
    };
}

function installSessions(app, io, pool, bans, limits) {
    const store = createSessionStore(pool,profileFor().name);
    // Modest global issuance limit for the closed test; not a public abuse control.
    let issuanceWindow = 0, issued = 0;

    app.post('/api/session', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const ctx = requestContext(req);
        const budget=limits?.take('sessionRequest');
        if(budget&&!budget.allowed){
            res.set('Retry-After',String(Math.ceil(budget.retryAfterMs/1000)));
            return res.status(429).json({error:'try-again-later',retryAfterMs:budget.retryAfterMs});
        }
        // Session bootstrap has no request body. Reject before any database work.
        if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)>0){
            limits?.record('sessionRequest','oversized');
            res.set('Connection','close');
            return res.status(413).json({error:'body-not-accepted'});
        }
        // Strict same-origin POST; never mint sessions via a cross-site request.
        if (!ctx || !allowedSocketRequest(req) || req.headers.origin !== ctx.origin) {
            limits?.record('sessionRequest','origin-rejected');
            return res.status(403).json({ error: 'origin-not-allowed' });
        }
        try {
            const token = tokenFromCookie(req.headers.cookie, ctx.cookie);
            const resumed = await store.resume(token);
            if (resumed) {
                const restriction = await bans?.find(resumed.id);
                if (restriction) return res.status(403).json({ error: 'session-banned', ...restriction });
                return res.json({ status: 'ready' });
            }
            const now = Date.now();
            if (now - issuanceWindow >= 60000) {
                issuanceWindow = now;
                issued = 0;
            }
            if(limits){
                const budget=limits.take('sessionCreate');
                if(!budget.allowed){
                    res.set('Retry-After',String(Math.ceil(budget.retryAfterMs/1000)));
                    return res.status(429).json({error:'try-again-later',retryAfterMs:budget.retryAfterMs});
                }
            }else{
                if (issued >= 30) return res.status(429).json({ error: 'try-again-later' });
                issued++;
            }
            const fresh = await store.create();
            const maxAge = Math.min(SESSION_MS, Math.max(0, new Date(fresh.expires_at).getTime() - Date.now()));
            res.cookie(ctx.cookie, fresh.token, {
                httpOnly: true, secure: ctx.secure, sameSite: 'strict',
                path: '/', maxAge
            });
            return res.status(201).json({ status: 'ready' });
        } catch (err) {
            logEvent('session-operation-failed',err);
            console.error('Session database operation failed:', err.code || 'database-error');
            return res.status(503).json({ error: 'session-unavailable' });
        }
    });

    // Runs before the existing connection handler: no unauthenticated matching.
    io.use(async (socket, next) => {
        const req = socket.request;
        if (!allowedSocketRequest(req)) {limits?.record('auth','origin-rejected');return next(new Error('ORIGIN_NOT_ALLOWED'));}
        const budget=limits?.take('auth');
        if(budget&&!budget.allowed){
            const error=new Error('SESSION_RATE_LIMITED');error.data={retryAfterMs:budget.retryAfterMs};return next(error);
        }
        const ctx = requestContext(req);
        try {
            const session = await store.resume(tokenFromCookie(req.headers.cookie, ctx.cookie));
            if (!session) return next(new Error('SESSION_REQUIRED'));
            const restriction = await bans?.find(session.id);
            if (restriction) {
                const error = new Error('SESSION_BANNED');
                error.data = restriction;
                return next(error);
            }
            socket.data.sessionId = session.id;
            socket.data.sessionExpiresAt = Math.min(new Date(session.expires_at).getTime(),ctx.betaExpiresAt||Infinity);
            socket.data.betaRelayRequired=Boolean(ctx.betaExpiresAt);
            socket.data.betaLocalDisabled=Boolean(betaConfig()&&!ctx.betaExpiresAt);
            return next();
        } catch (err) {
            logEvent('session-auth-failed',err);
            console.error('Session authentication failed:', err.code || 'database-error');
            return next(new Error('SESSION_UNAVAILABLE'));
        }
    });
}

module.exports = { requestContext, allowedSocketRequest, tokenFromCookie, hashToken, createSessionStore, installSessions };
