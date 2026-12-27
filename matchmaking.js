const {turnWindow}=require('./friday-schedule');
const {logEvent}=require('./event-log');
const { randomUUID } = require('node:crypto');

const waiting = new Map();
const partners = new Map();
// Directional skip preference: only Next or Report records a skipped partner.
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

function endBlockedPair(io, a, b, analytics, connections) {
    for (const [id, match] of partners) {
        const own = sessionId(io.of('/').sockets.get(id));
        const other = sessionId(io.of('/').sockets.get(match.peer));
        if (!((own === a && other === b) || (own === b && other === a))) continue;
        markReportTargetEnded(id, match.matchId);
        markReportTargetEnded(match.peer, match.matchId);
        analytics?.matchEnd(match.matchId);
        connections?.matchEnd(match.matchId);
        partners.delete(id);
        partners.delete(match.peer);
        // Do not tell either participant who requested a block.
        io.to(id).emit('match:ended', { matchId: match.matchId });
        io.to(match.peer).emit('match:ended', { matchId: match.matchId });
    }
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

function registerMatchmaking(io, socket, pool, blocks, bans, analytics, limits, locations, connections, schedule) {
    const sid=()=>sessionId(socket);
    function reject(respond,result){
        return respond({status:result.status,retryAfterMs:result.retryAfterMs});
    }
    function invalid(action,reason='invalid-input'){limits?.record(action,reason,sid())}
    function activeElsewhere(){
        if(!limits||!sid())return false;
        for(const id of waiting.keys())if(id!==socket.id&&sessionId(io.of('/').sockets.get(id))===sid())return true;
        for(const id of partners.keys())if(id!==socket.id&&sessionId(io.of('/').sockets.get(id))===sid())return true;
        return false;
    }
    function leave(data) {
        const reason = data?.reason;
        analytics?.searchEnd(socket.id,false);
        waiting.delete(socket.id);
        // Explicit Stop resets only this user's skip preference. A skipped
        // participant cannot force another user to clear their preference.
        if (reason === 'stop') lastPartner.delete(socket.id);
        const match = partners.get(socket.id);
        if (!match) return;
        if (reason === 'next' || reason === 'report') lastPartner.set(socket.id, match.peer);
        markReportTargetEnded(socket.id, match.matchId);
        markReportTargetEnded(match.peer, match.matchId);
        analytics?.matchEnd(match.matchId);
        connections?.matchEnd(match.matchId);
        partners.delete(socket.id);
        partners.delete(match.peer);
        io.to(match.peer).emit('match:ended', { matchId: match.matchId });
    }

    socket.on('queue:join', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        if(socket.data?.betaLocalDisabled||socket.data?.betaRelayRequired&&(!Number.isFinite(socket.data.turnUntil)||socket.data.turnUntil<=Date.now()+30000||
            !socket.data.betaTurnWindow||socket.data.betaTurnWindow!==turnWindow(schedule?.snapshot())))return respond({status:'unavailable'});
        if (bans && !bans.isReady()) return respond({ status: 'unavailable' });
        const restriction = bans?.cached(sessionId(socket));
        if (restriction) {
            respond({ status: 'banned', ...restriction });
            socket.emit('session:banned', restriction);
            socket.disconnect(true);
            return;
        }
        const budget=limits?.join(sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        // Every join, including private-test clients and forged request payloads,
        // is subject to the same server-owned Friday availability.
        const availability=schedule?.snapshot();
        if(availability){
            registerMatchmaking.drainClosedQueue(io,analytics,availability);
            if(!availability.matchingOpen)return respond({status:'schedule-closed',schedule:availability});
        }
        const resolved=locations?locations.resolve(socket,data):null;
        if(locations&&resolved.status!=='ready'){
            if(resolved.status==='invalid-location')invalid('join');
            return respond({status:resolved.status});
        }
        // Legacy unit-test/demo harness only; server.js always provides locations.
        if(!locations&&!validLocation(data)){invalid('join');return respond({status:'invalid-location'});}
        if(activeElsewhere())return reject(respond,limits.deny('join','duplicate-session',sid(),3000));

        const active = partners.get(socket.id);
        if (active) return respond({ status: 'already-matched' });

        const existing = waiting.get(socket.id);
        if (existing && existing.requestId === data.requestId) {
            return respond({ status: 'waiting' });
        }
        const user = resolved?.user || {
            lat: Math.round(data.lat * 20) / 20,
            lon: Math.round(data.lon * 20) / 20,
            radius: data.radius,
            requestId: data.requestId
        };
        const locationBudget=limits?.location(sid(),user);
        if(locationBudget&&!locationBudget.allowed)return reject(respond,locationBudget);
        if(availability)user.openUntil=availability.openUntil;
        waiting.delete(socket.id);
        if(locations)socket.data.locationSource=user.source;
        analytics?.searchStart(socket.id,user);
        for (const [id, other] of waiting) {
            if (!io.of('/').sockets.has(id)) {
                analytics?.searchEnd(id,false);
                waiting.delete(id);
                continue;
            }
            if (id === socket.id || lastPartner.get(id) === socket.id ||
                lastPartner.get(socket.id) === id) continue;
            const otherSocket = io.of('/').sockets.get(id);
            const ownSession = sessionId(socket);
            const otherSession = sessionId(otherSocket);
            if (ownSession && ownSession === otherSession) continue;
            if (bans?.cached(otherSession)) continue;
            if (blocks?.isBlocked(ownSession, otherSession)) continue;
            const distance = distanceMiles(user, other);
            if (distance > user.radius || distance > other.radius) continue;

            if(schedule){
                const latest=schedule.snapshot();
                if(!latest.matchingOpen){registerMatchmaking.drainClosedQueue(io,analytics,latest);analytics?.searchEnd(socket.id,false);return respond({status:'schedule-closed',schedule:latest})}
                if(other.openUntil<=latest.serverNow){
                    // Previously expired search (for instance after server sleep).
                    waiting.delete(id);analytics?.searchEnd(id,false);
                    io.to(id).emit('queue:schedule-closed',latest);continue;
                }
            }
            waiting.delete(id);
            const matchId = randomUUID();
            analytics?.matchStart(matchId,socket.id,id);
            connections?.matchStart(matchId,socket.id,id);
            partners.set(socket.id, { peer: id, matchId });
            partners.set(id, { peer: socket.id, matchId });
            lastPartner.delete(id);
            rememberReportTarget(socket, otherSocket, matchId);
            rememberReportTarget(otherSocket, socket, matchId);
            lastPartner.delete(socket.id);
            socket.emit('match:found', { matchId, requestId: user.requestId, initiator: true });
            io.to(id).emit('match:found', { matchId, requestId: other.requestId, initiator: false });
            console.log('Match created');
            return respond({ status: 'matched' });
        }
        if(schedule){
            const latest=schedule.snapshot();
            if(!latest.matchingOpen){registerMatchmaking.drainClosedQueue(io,analytics,latest);analytics?.searchEnd(socket.id,false);return respond({status:'schedule-closed',schedule:latest})}
            user.openUntil=latest.openUntil;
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
        const budget=limits?.take('chat',sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        const match = partners.get(socket.id);
        const peer = match && partners.get(match.peer);
        if (!match || !peer || peer.peer !== socket.id ||
            peer.matchId !== match.matchId ||
            data?.matchId !== match.matchId ||
            !io.of('/').sockets.has(match.peer)) {
            return respond({ status: 'not-matched' });
        }
        if (typeof data.text !== 'string' || data.text.length > 300 ||
            !data.text.trim()) {invalid('chat',typeof data.text==='string'&&data.text.length>300?'oversized':'invalid-input');return respond({ status: 'invalid-message' });}
        const now = Date.now();
        if (!limits && now - lastMessageAt < 250) {
            return respond({ status: 'rate-limited' });
        }
        lastMessageAt = now;
        const text = data.text.trim();
        io.to(match.peer).emit('chat:message', { matchId: match.matchId, text });
        respond({ status: 'sent' });
    });

    // Aggregate browser-reported outcomes only, tied to an active match.
    socket.on('rtc:status', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const budget=limits?.take('rtcStatus',sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        const match=partners.get(socket.id);
        if(!connections||!sid()||!match||data?.matchId!==match.matchId)
            return respond({status:'not-matched'});
        if(!['connected','interrupted','failed'].includes(data.event)||
           (data.event==='failed'&&!require('./connection-stats').failureReasons.has(data.reason))){
            invalid('rtcStatus');return respond({status:'invalid-status'});
        }
        return respond({status:connections.observe(match.matchId,socket.id,data.event,data.reason)?'recorded':'ignored'});
    });

    // WebRTC signaling: relay only to the current partner, never broadcast.
    let signalWindow = 0, signalCount = 0;
    socket.on('rtc:signal', (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const budget=limits?.take('signal',sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        const match = partners.get(socket.id);
        const peer = match && partners.get(match.peer);
        if (!match || !peer || peer.peer !== socket.id ||
            peer.matchId !== match.matchId || data?.matchId !== match.matchId ||
            !io.of('/').sockets.has(match.peer)) return respond({ status: 'not-matched' });
        const now = Date.now();
        if (now - signalWindow >= 10000) { signalWindow = now; signalCount = 0; }
        if (!limits && ++signalCount > 100) return respond({ status: 'rate-limited' });
        function badSignal(){
            const large=typeof data?.description?.sdp==='string'&&data.description.sdp.length>65536||
                typeof data?.candidate?.candidate==='string'&&data.candidate.candidate.length>4096;
            invalid('signal',large?'oversized':'invalid-input');
            return respond({status:'invalid-signal'});
        }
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
                return badSignal();
            if (c.sdpMLineIndex != null && (!Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 64))
                return badSignal();
            outgoing = { candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } };
        } else return badSignal();
        io.to(match.peer).emit('rtc:signal', { matchId: match.matchId, ...outgoing });
        respond({ status: 'relayed' });
    });

    // Both actions identify the target from the server's verified match history.
    // The browser never needs the other person's session identifier.
    let safetyWindow = 0, safetyCount = 0;
    function safetyTarget(data) {
        if (!data || typeof data.matchId !== 'string') return { status: 'invalid-report' };
        const target = reportTargets.get(socket.id)?.get(data.matchId);
        if (!target || target.until <= Date.now() || target.reporter !== sessionId(socket))
            return { status: 'match-expired' };
        if (target.reported === target.reporter) return { status: 'invalid-report' };
        if (target.pending) return { status: 'pending' };
        const now = Date.now();
        if (now - safetyWindow >= 60000) { safetyWindow = now; safetyCount = 0; }
        if (!limits && safetyCount >= 6) return { status: 'rate-limited' };
        safetyCount++;
        return { target };
    }
    function endTargetMatch(matchId) {
        if (partners.get(socket.id)?.matchId === matchId) {
            leave({ reason: 'report' });
            socket.emit('match:ended', { matchId, reason: 'report' });
        }
    }
    async function persistBlock(target,checked=false) {
        if(!checked){
            const budget=limits?.take('block',sid());
            if(budget&&!budget.allowed)return 'rate-limited';
        }
        if (!blocks) return 'unavailable';
        try {
            await blocks.block(target.reporter, target.reported);
            endBlockedPair(io, target.reporter, target.reported, analytics, connections);
            return 'blocked';
        } catch (err) {
            logEvent('block-write-failed',err);
            console.error('Block storage failed:', err.code || 'database-error');
            return 'unavailable';
        }
    }
    socket.on('block:submit', async (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const budget=limits?.take('block',sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        const result = safetyTarget(data);
        if (!result.target) {if(result.status==='invalid-report')invalid('block');return respond({ status: result.status });}
        const target = result.target;
        target.pending = true;
        try {
            endTargetMatch(data.matchId);
            return respond({ status: await persistBlock(target,true) });
        } finally { target.pending = false; }
    });
    socket.on('report:submit', async (data, reply) => {
        const respond = typeof reply === 'function' ? reply : () => {};
        const budget=limits?.take('report',sid());
        if(budget&&!budget.allowed)return reject(respond,budget);
        if (!data || typeof data.reason !== 'string' || !REPORT_REASONS.has(data.reason) ||
            (data.block !== undefined && typeof data.block !== 'boolean'))
            {invalid('report');return respond({ status: 'invalid-report' });}
        const result = safetyTarget(data);
        if (!result.target) {if(result.status==='invalid-report')invalid('report');return respond({ status: result.status });}
        const target = result.target;
        if (!pool) return respond({ status: 'unavailable' });
        target.pending = true;
        const reportId = randomUUID();
        let blockStatus = 'not-requested';
        try {
            endTargetMatch(data.matchId);
            // Independent persistence: a block can succeed even when reporting fails.
            // Report success must not be displayed as block success, or vice versa.
            if (data.block === true) blockStatus = await persistBlock(target);
            await pool.query(
                'INSERT INTO nitefall.reports (id, match_id, reporter_session_id, reported_session_id, reason) VALUES ($1, $2, $3, $4, $5)',
                [reportId, data.matchId, target.reporter, target.reported, data.reason]
            );
            respond({ status: 'reported', reportId, blockStatus });
        } catch (err) {
            if (err.code === '23505') respond({ status: 'already-reported', blockStatus });
            else {
                logEvent('report-write-failed',err);
                console.error('Report storage failed:', err.code || 'database-error');
                respond({ status: 'unavailable', blockStatus });
            }
        } finally { target.pending = false; }
    });

    socket.on('queue:leave', data=>{
        // Report/Stop/Next can always end sharing immediately. Count active
        // exits (including forged reason labels), not repeated idle leaves.
        if(partners.has(socket.id))limits?.exit(sid());
        leave(data);
    });
    socket.on('disconnect', () => {
        if(partners.has(socket.id))limits?.exit(sid());
        leave();
        reportTargets.delete(socket.id);
        lastPartner.delete(socket.id);
        for (const [id, peer] of lastPartner) {
            if (peer === socket.id) lastPartner.delete(id);
        }
    });
}

// End searches at closing (or after a missed boundary) without ending active calls.
registerMatchmaking.drainClosedQueue=function(io,analytics,state){
    for(const [id,user] of waiting){
        if(!state.matchingOpen||(Number.isFinite(user.openUntil)&&user.openUntil<=state.serverNow)){
            waiting.delete(id);analytics?.searchEnd(id,false);
            io.to(id).emit('queue:schedule-closed',state);
        }else user.openUntil=state.openUntil;
    }
};

// Administrator-only aggregate snapshot; no message or media content.
registerMatchmaking.getStats = function(io) {
    const clients = io.of('/').sockets;
    return {
        connectedBrowsers: clients.size,
        sessionIds: [...new Set([...clients.values()].map(sessionId).filter(Boolean))],
        locationSources:Object.fromEntries([...clients.values()].filter(s=>(waiting.has(s.id)||partners.has(s.id))&&['ip','gps','manual'].includes(s.data?.locationSource)).map(s=>[sessionId(s),s.data.locationSource])),
        waiting: [...waiting.keys()].filter(id => clients.has(id)).length,
        conversations: [...partners.entries()].filter(([id,match]) => clients.has(id) && clients.has(match.peer) && id < match.peer).length
    };
};
// Aggregate diagnostics for the isolated load-test child; not exposed publicly.
registerMatchmaking.getInternalCounts = () => ({
    waiting: waiting.size, partners: partners.size,
    reportTargets: reportTargets.size, skipped: lastPartner.size
});
module.exports = registerMatchmaking;
