'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const register = require('../matchmaking');
const sockets = new Map();
const blockedPairs = new Set(), bannedSessions = new Set();
const pair = (a,b) => [a,b].sort().join(':');
const blocks = {isBlocked(a,b){return blockedPairs.has(pair(a,b))}};
const bans = {isReady(){return true},cached(id){return bannedSessions.has(id)?{expiresAt:null}:null}};
const io = {of(){return {sockets}},to(id){return {emit:(...args)=>sockets.get(id)?.emit(...args)}}};
function client(sessionId=randomUUID()){
    const events=[],handlers={};
    const socket={id:randomUUID(),data:{sessionId},on(n,f){handlers[n]=f},emit(n,d){events.push([n,d])},disconnect(){sockets.delete(this.id);handlers.disconnect?.()}};
    sockets.set(socket.id,socket);register(io,socket,null,blocks,bans);
    let requestId=0;
    return {sessionId,events,socket,
        join(radius=25,lat=39){let r;handlers['queue:join']({lat,lon:-77.1,radius,requestId:++requestId,adultConfirmed:true},v=>r=v);return r.status},
        leave(reason='leave'){handlers['queue:leave']({reason})},
        disconnect(){socket.disconnect()},
        chat(matchId){let r;handlers['chat:send']({matchId,text:'hello'},v=>r=v);return r.status}};
}
const a=client(), b=client();
assert.equal(a.join(),'waiting');assert.equal(b.join(),'matched');
const oldMatch=a.events.at(-1)[1].matchId;
a.leave('stop');assert.equal(b.events.at(-1)[0],'match:ended');
assert.equal(b.join(),'waiting');assert.equal(a.join(),'matched','Stop then Start can reconnect');
const newMatch=a.events.at(-1)[1].matchId;assert.notEqual(oldMatch,newMatch);
assert.equal(a.chat(oldMatch),'not-matched');
b.leave('next');assert.equal(a.join(),'waiting');assert.equal(b.join(),'waiting','Next does not immediately reconnect');
a.leave('stop');assert.equal(a.join(),'waiting','skipped person cannot clear other participant preference');
b.leave('stop');assert.equal(b.join(),'matched','skipper explicitly restarts search');
a.leave('report');assert.equal(b.join(),'waiting');assert.equal(a.join(),'waiting','Report retains skip preference');
a.leave('stop');assert.equal(a.join(),'matched');
a.disconnect();assert.equal(b.events.at(-1)[0],'match:ended');
assert.equal(b.join(),'waiting');
const refreshed=client(a.sessionId);
assert.equal(refreshed.join(),'matched','refreshed browser can match waiting partner');
refreshed.leave('stop');b.leave('stop');
blockedPairs.add(pair(a.sessionId,b.sessionId));
assert.equal(b.join(),'waiting');assert.equal(refreshed.join(),'waiting','persistent block survives a restart of search');
refreshed.disconnect();
const another=client(a.sessionId);
assert.equal(another.join(),'waiting','persistent block survives refreshing');
another.disconnect();b.disconnect();
const x=client(), y=client(x.sessionId);
assert.equal(x.join(),'waiting');assert.equal(y.join(),'waiting','same anonymous session cannot match itself');
y.disconnect();x.disconnect();
const z=client();bannedSessions.add(z.sessionId);
assert.equal(z.join(),'banned','ban still enforced');
console.log('PASS: Stop/Start rematch, explicit Next/report skip, refresh rematch, stale match isolation, block and ban enforcement, same-session exclusion.');
