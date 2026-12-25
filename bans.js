'use strict';

// Only database administrators may create or lift restrictions.
const ACTIVE = 'lifted_at IS NULL AND (expires_at IS NULL OR expires_at > now())';
function details(row) {
    return { expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString() };
}
function createBanStore(pool) {
    let cache = new Map(), ready = false;
    return {
        async find(sessionId) {
            const result = await pool.query(
                'SELECT expires_at FROM nitefall.bans WHERE session_id = $1 AND ' + ACTIVE,
                [sessionId]
            );
            return result.rows.length ? details(result.rows[0]) : null;
        },
        async refresh() {
            try {
                const result = await pool.query('SELECT session_id, expires_at FROM nitefall.bans WHERE ' + ACTIVE);
                cache = new Map(result.rows.map(row => [row.session_id, details(row)]));
                ready = true;
            } catch (error) {
                ready = false;
                throw error;
            }
        },
        isReady() { return ready; },
        cached(sessionId) {
            const item = cache.get(sessionId);
            return item && (item.expiresAt === null || Date.parse(item.expiresAt) > Date.now()) ? item : null;
        }
    };
}
function disconnectBanned(socket, restriction) {
    socket.emit('session:banned', restriction);
    socket.disconnect(true);
}
function enforceBans(io, bans) {
    for (const socket of io.of('/').sockets.values()) {
        const restriction = bans.cached(socket.data.sessionId);
        if (restriction) disconnectBanned(socket, restriction);
    }
}
module.exports = { createBanStore, enforceBans, disconnectBanned };
