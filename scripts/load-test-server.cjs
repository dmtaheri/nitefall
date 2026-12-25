'use strict';
// This file is only forked by the local runner. No production DB, sessions,
// analytics writes, ngrok or public URL. Fresh matcher state per stage.
const http=require('node:http');
const {timingSafeEqual}=require('node:crypto');
const {monitorEventLoopDelay,performance}=require('node:perf_hooks');
const {Server}=require('socket.io');
const register=require('../matchmaking');
const {createRateLimits}=require('../rate-limits');
const {createLocationService}=require('../location-validation');
const {createFridaySchedule}=require('../friday-schedule');
const {createConnectionStats}=require('../connection-stats');
const {attachPacketSecurity,duplicateSensitiveHeaders}=require('../security');
if(!process.send||!/^[a-f0-9]{64}$/.test(process.env.NITEFALL_TEST_KEY||''))process.exit(2);
const key=process.env.NITEFALL_TEST_KEY,limits=createRateLimits(),schedule=createFridaySchedule();
schedule.setOverride(true); // only the child's in-memory schedule
const locations=createLocationService({limits,fetcher:async()=>{throw Error('External lookups disabled')}});
const connections=createConnectionStats();
const srv=http.createServer((req,res)=>{res.writeHead(404);res.end()});
let port=0,activeIds=new Map();
const behavior=process.env.NITEFALL_TEST_PROFILE;
function localRequest(req){return req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+port&&!duplicateSensitiveHeaders(req)&&!req.headers['x-forwarded-for']&&!req.headers.forwarded}
const io=new Server(srv,{transports:['websocket'],maxHttpBufferSize:131072,perMessageDeflate:false,serveClient:false,allowRequest(req,cb){
 const ok=localRequest(req)&&io.engine.clientsCount<200&&limits.take('handshake').allowed;cb(null,ok)
}});
io.engine.use((req,res,next)=>localRequest(req)?next():next(Error('Local test only')));
io.use((socket,next)=>{
 const auth=socket.handshake.auth,provided=auth?.key,id=auth?.id;
 if(typeof provided!=='string'||!/^[a-f0-9]{64}$/.test(provided)||!timingSafeEqual(Buffer.from(key),Buffer.from(provided))||
    typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id)||(activeIds.get(id)||0)>=(behavior==='duplicate-tabs'?2:1)||io.of('/').sockets.size>=100||!limits.take('auth').allowed)return next(Error('Test authentication rejected'));
 activeIds.set(id,(activeIds.get(id)||0)+1);socket.data.sessionId=id;socket.data.sessionExpiresAt=Date.now()+(behavior==='endurance'?2400000:300000);next();
});
let peakOnline=0,peakCalls=0,peakRssMiB=process.memoryUsage().rss/1048576;
const rssStartMiB=peakRssMiB;
const start=performance.now(),cpu=process.cpuUsage(),loop=monitorEventLoopDelay({resolution:10});loop.enable();
function sample(){const s=register.getStats(io);peakOnline=Math.max(peakOnline,s.connectedBrowsers);peakCalls=Math.max(peakCalls,s.conversations);peakRssMiB=Math.max(peakRssMiB,process.memoryUsage().rss/1048576)}
io.on('connection',socket=>{
 attachPacketSecurity(socket,limits);locations.attach(socket);
 register(io,socket,null,{isBlocked:()=>false},{isReady:()=>true,cached:()=>null},null,limits,locations,connections,schedule);
 socket.on('disconnect',()=>{const id=socket.data.sessionId,n=activeIds.get(id)||0;if(n<=1)activeIds.delete(id);else activeIds.set(id,n-1)});
 sample();
});
const timer=setInterval(sample,100);
function close(){clearInterval(timer);loop.disable();io.close(()=>process.exit(0));setTimeout(()=>process.exit(0),1000).unref()}
process.on('disconnect',close);
process.on('message',m=>{
 if(m?.type==='snapshot'){sample();const use=process.cpuUsage(cpu);process.send({type:'snapshot',metrics:{peakOnline,peakCalls,peakRssMiB,rssStartMiB,rssEndMiB:process.memoryUsage().rss/1048576,cleanupRemaining:io.of('/').sockets.size+Object.values(register.getInternalCounts()).reduce((a,b)=>a+b,0),cpuPercent:(use.user+use.system)/1000/Math.max(1,performance.now()-start)*100,loopP95Ms:loop.percentile(95)/1e6,rateLimited:limits.snapshot().limited}})}
 if(m?.type==='drop'&&behavior==='disconnect'){
  const ids=Array.isArray(m.ids)?m.ids.slice(0,10):[];let count=0;
  for(const socket of io.of('/').sockets.values())if(ids.includes(socket.data.sessionId)){count++;socket.conn.close()}
  process.send({type:'dropped',count});
 }
 if(m?.type==='stop')close();
});
srv.listen(0,'127.0.0.1',()=>{port=srv.address().port;process.send({type:'ready',port})});
setTimeout(close,behavior==='endurance'?2400000:120000).unref();
