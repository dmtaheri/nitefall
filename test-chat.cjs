const assert=require('node:assert/strict');
const register=require('./matchmaking');
const sockets=new Map();
const io={of(){return {sockets}},to(id){return {emit:(e,p)=>sockets.get(id)?.emit(e,p)}}};
function client(id){
 const handlers={},received=[];
 const s={id,on(e,cb){handlers[e]=cb},emit(e,p){received.push([e,p])}};
 sockets.set(id,s);register(io,s);
 return {received,join(lat,lon,radius,requestId){let response;handlers['queue:join']({lat,lon,radius,requestId,adultConfirmed:true},r=>response=r);return response.status},
 send(matchId,text){let r;handlers['chat:send']({matchId,text},x=>r=x);return r.status},leave(reason='stop'){handlers['queue:leave']({reason})},disconnect(){sockets.delete(id);handlers.disconnect()}};
}
const a=client('a'),b=client('b'),c=client('c');
assert.equal(a.join(39,-77.1,25,1),'waiting');
assert.equal(b.join(38.8,-77.05,5,1),'waiting');
b.leave();
assert.equal(b.join(38.8,-77.05,25,2),'matched');
assert.equal(a.received[0][1].matchId,b.received[0][1].matchId);
assert.equal(a.received[0][1].requestId,1);
const id=a.received[0][1].matchId;
assert.equal(c.send(id,'intrusion'),'not-matched');
assert.equal(a.send('wrong','hi'),'not-matched');
assert.equal(a.send(id,'x'.repeat(301)),'invalid-message');
assert.equal(a.send(id,'hello'),'sent');
assert.deepEqual(b.received.at(-1),['chat:message',{matchId:id,text:'hello'}]);
assert.equal(a.send(id,'spam'),'rate-limited');
a.leave('next');assert.equal(b.received.at(-1)[0],'match:ended');
assert.equal(a.send(id,'after leave'),'not-matched');
assert.equal(a.join(39,-77.1,25,2),'waiting');
assert.equal(b.join(38.8,-77.05,25,3),'waiting');
assert.equal(c.join(39,-77.1,25,1),'matched');
c.disconnect();assert.equal(a.received.at(-1)[0],'match:ended');
a.leave();b.leave();
console.log('PASS: symmetric radius, matching ID, leave, skip immediate previous partner and disconnect, private message relay and validation');
