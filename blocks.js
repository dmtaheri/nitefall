'use strict';

// One private Node process owns the matchmaking queue. Hydrate its block index
// from PostgreSQL on startup; commit writes to PostgreSQL before confirming.
// An in-flight write also temporarily prevents matching the pair.
function createBlockStore(pool) {
    const saved = new Set(), pending = new Map();
    const valid = id => typeof id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const key = (a, b) => a.toLowerCase() + ':' + b.toLowerCase();
    const has = k => saved.has(k) || pending.has(k);
    let ready = false;
    return {
        async load() {
            const result = await pool.query(
                'SELECT blocker_session_id, blocked_session_id FROM nitefall.blocks'
            );
            saved.clear();
            for (const row of result.rows) {
                if (valid(row.blocker_session_id) && valid(row.blocked_session_id))
                    saved.add(key(row.blocker_session_id, row.blocked_session_id));
            }
            ready = true;
        },
        // The database deleted sessions that expired at least 30 days ago.
        // Their cascaded block entries can no longer match any live session.
        forgetExpiredSessions(ids) {
            if (!ids.length) return;
            const removed = new Set(ids.filter(valid).map(id => id.toLowerCase()));
            for (const k of saved) {
                const [a, b] = k.split(':');
                if (removed.has(a) || removed.has(b)) saved.delete(k);
            }
        },
        isBlocked(a, b) {
            if (!valid(a) || !valid(b)) return false;
            if (!ready) return true; // Never match if initial DB load has not finished.
            return has(key(a, b)) || has(key(b, a));
        },
        async block(a, b) {
            if (!ready || !valid(a) || !valid(b) || a.toLowerCase() === b.toLowerCase())
                throw new Error('Block store unavailable or invalid pair');
            const k = key(a, b);
            if (saved.has(k)) return;
            if (pending.has(k)) return pending.get(k);
            const job = Promise.resolve().then(async () => {
                await pool.query(
                    'INSERT INTO nitefall.blocks (blocker_session_id, blocked_session_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                    [a, b]
                );
                saved.add(k);
            }).finally(() => pending.delete(k));
            pending.set(k, job);
            return job;
        }
    };
}
module.exports = { createBlockStore };
