const { randomUUID } = require('node:crypto');

const waiting = new Map();
const partners = new Map();
const lastPartner = new Map();

// A report can target only a match this server actually created for this socket.
// Retain the last few ended matches briefly so reporting can end sharing first.
const reportTargets = new Map();
const REPORT_WINDOW_MS = 120000;
const REPORT_REASONS = new Set([
    'sexual_content', 'harassment', 'suspected_underage',
    'threats', 'hate_speech', 'spam', 'other'
]);
function sessionId(socket) {
    const id = socket?.data?.sessionId;
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
function rememberReportTarget(socket, other, matchId) {
    const reporter = sessionId(socket), reported = sessionId(other);
    if (!reporter || !reported || reporter === reported) return;
    let targets = reportTargets.get(socket.id);
    if (!targets) reportTargets.set(socket.id, targets = new Map());
    for (const [id, row] of targets) if (row.until <= Date.now()) targets.delete(id);
    targets.set(matchId, { reporter, reported, until: Infinity, pending: false });
    while (targets.size > 8) targets.delete(targets.keys().next().value);
}
function markReportTargetEnded(socketId, matchId) {
    const row = reportTargets.get(socketId)?.get(matchId);
    if (row && row.until === Infinity) row.until = Date.now() + REPORT_WINDOW_MS;
}

function distanceMiles(a, b) {
    const rad = Math.PI / 180;
    const x = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
        Math.cos(a.lat * rad) * Math.cos(b.lat * rad) *
        Math.sin((b.lon - a.lon) * rad / 2) ** 2;
    return 3958.8 * 2 * Math.asin(Math.sqrt(Math.min(1, x)));
}

// Private development only: bounds and adult self-attestation are not
// location verification or age assurance.
function validLocation(data) {
    return data && Number.isFinite(data.lat) && Number.isFinite(data.lon) &&
        data.lat >= 36.5 && data.lat <= 40 &&
        data.lon >= -84 && data.lon <= -75 &&
        Number.isInteger(data.radius) && data.radius >= 5 &&
        data.radius <= 50 && data.radius % 5 === 0 &&
        data.adultConfirmed === true &&
        Number.isSafeInteger(data.requestId) && data.requestId > 0;
}

function registerMatchmaking(io, socket, pool) {
    function leave() {
        waiting.delete(socket.id);
        const match = partners.get(socket.id);
        if (!match) return;
        markReportTargetEnded(socket.id, match.matchId);
        markReportTargetEnded(match.peer, match.matchId);
        partners.delete(socket.id);
        partners.delete(match.peer);
        io.to(match.peer).emit('match:ended', { matchId: match.matchId });
    }

    socket.on('queue:join', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        if (!validLocation(data)) return respond({ status: 'invalid-location' });

        const active = partners.get(socket.id);
        if (active) return respond({ status: 'already-matched' });

        const existing = waiting.get(socket.id);
        if (existing && existing.requestId === data.requestId) {
            return respond({ status: 'waiting' });
        }
        waiting.delete(socket.id);

        const user = {
            lat: Math.round(data.lat * 20) / 20,
            lon: Math.round(data.lon * 20) / 20,
            radius: data.radius,
            requestId: data.requestId
        };
        for (const [id, other] of waiting) {
            if (!io.of('/').sockets.has(id)) {
                waiting.delete(id);
                continue;
            }
            if (id === socket.id || lastPartner.get(id) === socket.id ||
                lastPartner.get(socket.id) === id) continue;
            const otherSocket = io.of('/').sockets.get(id);
            const ownSession = sessionId(socket);
            if (ownSession && ownSession === sessionId(otherSocket)) continue;
            const distance = distanceMiles(user, other);
            if (distance > user.radius || distance > other.radius) continue;

            waiting.delete(id);
            const matchId = randomUUID();
            partners.set(socket.id, { peer: id, matchId });
            partners.set(id, { peer: socket.id, matchId });
            lastPartner.set(id, socket.id);
            rememberReportTarget(socket, otherSocket, matchId);
            rememberReportTarget(otherSocket, socket, matchId);
            lastPartner.set(socket.id, id);
            socket.emit('match:found', { matchId, requestId: user.requestId, initiator: true });
            io.to(id).emit('match:found', { matchId, requestId: other.requestId, initiator: false });
            console.log('Match created');
            return respond({ status: 'matched' });
        }
        waiting.set(socket.id, user);
        console.log('Waiting users:', waiting.size);
        respond({ status: 'waiting' });
    });

    // Text is relayed only between the two currently matched sockets.
    // No message history is stored or printed by this local test server.
    let lastMessageAt = -Infinity;
    socket.on('chat:send', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const match = partners.get(socket.id);
        const peer = match && partners.get(match.peer);
        if (!match || !peer || peer.peer !== socket.id ||
            peer.matchId !== match.matchId ||
            data?.matchId !== match.matchId ||
            !io.of('/').sockets.has(match.peer)) {
            return respond({ status: 'not-matched' });
        }
        if (typeof data.text !== 'string' || data.text.length > 300 ||
            !data.text.trim()) return respond({ status: 'invalid-message' });
        const now = Date.now();
        if (now - lastMessageAt < 250) {
            return respond({ status: 'rate-limited' });
        }
        lastMessageAt = now;
        const text = data.text.trim();
        io.to(match.peer).emit('chat:message', { matchId: match.matchId, text });
        respond({ status: 'sent' });
    });

    // WebRTC signaling: relay only to the current partner, never broadcast.
    let signalWindow = 0, signalCount = 0;
    socket.on('rtc:signal', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const match = partners.get(socket.id);
        const peer = match && partners.get(match.peer);
        if (!match || !peer || peer.peer !== socket.id ||
            peer.matchId !== match.matchId || data?.matchId !== match.matchId ||
            !io.of('/').sockets.has(match.peer)) return respond({ status: 'not-matched' });
        const now = Date.now();
        if (now - signalWindow >= 10000) { signalWindow = now; signalCount = 0; }
        if (++signalCount > 100) return respond({ status: 'rate-limited' });
        let outgoing;
        if (data.description && !data.candidate &&
            ['offer','answer'].includes(data.description.type) &&
            typeof data.description.sdp === 'string' &&
            data.description.sdp.length <= 65536) {
            outgoing = { description: { type: data.description.type, sdp: data.description.sdp } };
        } else if (data.candidate && !data.description &&
            typeof data.candidate.candidate === 'string' &&
            data.candidate.candidate.length <= 4096) {
            const c = data.candidate;
            if (c.sdpMid != null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 128))
                return respond({ status: 'invalid-signal' });
            if (c.sdpMLineIndex != null && (!Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 64))
                return respond({ status: 'invalid-signal' });
            outgoing = { candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } };
        } else return respond({ status: 'invalid-signal' });
        io.to(match.peer).emit('rtc:signal', { matchId: match.matchId, ...outgoing });
        respond({ status: 'relayed' });
    });

    // The client supplies only the match reference and a fixed reason.
    // Never accept target IDs or evidence from the client.
    let reportWindow = 0, reportCount = 0;
    socket.on('report:submit', async (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        if (!data || typeof data.matchId !== 'string' ||
            typeof data.reason !== 'string' || !REPORT_REASONS.has(data.reason))
            return respond({ status: 'invalid-report' });
        const target = reportTargets.get(socket.id)?.get(data.matchId);
        if (!target || target.until <= Date.now() || target.reporter !== sessionId(socket))
            return respond({ status: 'match-expired' });
        if (target.reported === target.reporter) return respond({ status: 'invalid-report' });
        if (target.pending) return respond({ status: 'pending' });
        const now = Date.now();
        if (now - reportWindow >= 60000) { reportWindow = now; reportCount = 0; }
        if (reportCount >= 6) return respond({ status: 'rate-limited' });
        reportCount++;
        if (!pool) return respond({ status: 'unavailable' });
        target.pending = true;
        // Stop only the reported match; never a newer match.
        if (partners.get(socket.id)?.matchId === data.matchId) {
            leave();
            socket.emit('match:ended', { matchId: data.matchId, reason: 'report' });
        }
        const reportId = randomUUID();
        try {
            await pool.query(
                'INSERT INTO nitefall.reports (id, match_id, reporter_session_id, reported_session_id, reason) VALUES ($1, $2, $3, $4, $5)',
                [reportId, data.matchId, target.reporter, target.reported, data.reason]
            );
            respond({ status: 'reported', reportId });
        } catch (err) {
            // Unique (match_id, reporter_session_id): safe retry after a lost ack.
            if (err.code === '23505') respond({ status: 'already-reported' });
            else {
                console.error('Report storage failed:', err.code || 'database-error');
                respond({ status: 'unavailable' });
            }
        } finally {
            target.pending = false;
        }
    });

    socket.on('queue:leave', leave);
    socket.on('disconnect', () => {
        leave();
        reportTargets.delete(socket.id);
        lastPartner.delete(socket.id);
        for (const [id, peer] of lastPartner) {
            if (peer === socket.id) lastPartner.delete(id);
        }
    });
}

module.exports = registerMatchmaking;
