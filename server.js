'use strict';

const express = require('express');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const { allowedSocketRequest, installSessions } = require('./sessions');
const registerMatchmaking = require('./matchmaking');
const { createBlockStore } = require('./blocks');
const { createBanStore, enforceBans } = require('./bans');

const PORT = 3000;

// Credentials are loaded from your separate Nitefall-Secrets file.
if (process.env.PGHOST !== '127.0.0.1' ||
    process.env.PGDATABASE !== 'nitefall' ||
    process.env.PGUSER !== 'nitefall_app' ||
    !process.env.PGPASSWORD) {
    console.error('Missing or unexpected local database configuration. Start with the Nitefall env file.');
    process.exit(1);
}

const pool = new Pool({
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    statement_timeout: 5000
});
pool.on('error', err => console.error('Database connection error:', err.code || 'database-error'));

const blocks = createBlockStore(pool);
const bans = createBanStore(pool);
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    allowRequest: (req, callback) => callback(null, allowedSocketRequest(req))
});

installSessions(app, io, pool, bans);

// Serve only public frontend files; credentials never reside in public.
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let online = true;
    try { await pool.query('SELECT 1'); online = bans.isReady(); }
    catch { online = false; }
    res.status(online ? 200 : 503).json({
        service: 'Nitefall',
        status: online ? 'online' : 'degraded',
        database: online ? 'online' : 'unavailable',
        connectedClients: io.of('/').sockets.size,
        timestamp: new Date().toISOString()
    });
});

io.on('connection', socket => {
    console.log('Client connected:', socket.id);

    // Expiry is fixed, not extended on refresh. End the socket at expiry.
    const remaining = socket.data.sessionExpiresAt - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
        socket.disconnect(true);
        return;
    }
    registerMatchmaking(io, socket, pool, blocks, bans);
    const expiry = setTimeout(() => {
        socket.disconnect(true);
    }, remaining);
    expiry.unref?.();

    socket.on('disconnect', () => {
        clearTimeout(expiry);
        console.log('Client disconnected:', socket.id);
    });
});

async function start() {
    // Refuse to start if the restricted account cannot access the session table.
    await pool.query('SELECT id FROM nitefall.sessions LIMIT 0');
    const reportCheck = await pool.query(
        "SELECT bool_and(has_column_privilege('nitefall.reports', col, 'INSERT')) AS ready " +
        "FROM unnest(ARRAY['id','match_id','reporter_session_id','reported_session_id','reason']) AS t(col)"
    );
    if (!reportCheck.rows[0]?.ready)
        throw Object.assign(new Error('Report schema or privileges missing'), { code: 'REPORTS_SCHEMA_REQUIRED' });
    const blockCheck = await pool.query(
        "SELECT has_column_privilege('nitefall.blocks', 'blocker_session_id', 'INSERT') " +
        "AND has_column_privilege('nitefall.blocks', 'blocked_session_id', 'INSERT') AS ready"
    );
    if (!blockCheck.rows[0]?.ready)
        throw Object.assign(new Error('Block schema or privileges missing'), { code: 'BLOCKS_SCHEMA_REQUIRED' });
    await blocks.load();
    await bans.refresh();
    // Refresh administrator changes without a restart. Do not overlap polls.
    let polling = false;
    const poll = setInterval(async () => {
        if (polling) return;
        polling = true;
        try {
            await bans.refresh();
            enforceBans(io, bans);
        } catch (err) {
            console.error('Ban enforcement unavailable:', err.code || 'database-error');
            // Fail closed: no new matching while the restriction store is unavailable.
            io.disconnectSockets(true);
        } finally { polling = false; }
    }, 3000);
    poll.unref();
    server.on('close', () => clearInterval(poll));
    server.listen(PORT, '127.0.0.1', () => {
        console.log('PostgreSQL session storage connected');
        console.log('Persistent blocks loaded');
        console.log('Session ban enforcement active');
        console.log(`Nitefall running at http://localhost:${PORT}`);
    });
}
start().catch(async err => {
    console.error('Database startup check failed:', err.code || 'database-error');
    await pool.end().catch(() => {});
    process.exitCode = 1;
});
