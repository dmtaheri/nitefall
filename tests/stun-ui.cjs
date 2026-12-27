'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const app=fs.readFileSync(require('node:path').join(__dirname,'../public/js/app.js'),'utf8');
const start=app.indexOf('// Private WebRTC test using free Cloudflare STUN.');
const end=app.indexOf('// Live safety actions',start);
assert.ok(start>=0&&end>start);
const events=[],timers=new Map();let serial=0;
const track=kind=>({kind,readyState:'live',stop(){}});
class Stream{constructor(t=[]){this.t=t}getTracks(){return this.t}getAudioTracks(){return this.t.filter(t=>t.kind==='audio')}getVideoTracks(){return this.t.filter(t=>t.kind==='video')}}
class Peer{constructor(config){this.config=config;this.connectionState='new'}addTrack(){return {replaceTrack:async()=>{}}}close(){}}
let remoteVideo=null;
const context={console,partnerVolume:80,MediaStream:Stream,RTCPeerConnection:Peer,current:{live:true,id:'match'},page:'date',
 liveSocket:{connected:true,emit:(...a)=>events.push(a)},cameraStream:new Stream([track('video')]),micStream:new Stream([track('audio')]),
 mediaReady:()=>true,$:id=>id==='#remote-video'?remoteVideo:null,render(){context.attachRemoteMedia()},closeDialog(){},stopCamera(){},stopMic(){},notify(){},
 setTimeout(fn){timers.set(++serial,fn);return serial},clearTimeout(i){timers.delete(i)}};
context.go=()=>{vm.runInContext("closeLivePeer();page='lobby'",context)};
vm.createContext(context);vm.runInContext(app.slice(start,end),context);
const run=s=>vm.runInContext(s,context);
run("liveMediaConsent=true;startLivePeer({matchId:'match',initiator:false})");
assert.equal(run('livePeer.pc.config.iceServers[0].urls'),'stun:stun.cloudflare.com:3478');
assert.equal(run('livePeer.pc.config.iceServers.length'),1);
assert.equal(run('livePeer.muted'),false,'New call defaults to partner sound on');
remoteVideo={isConnected:true,play:()=>Promise.resolve()};
run('attachRemoteMedia()');assert.equal(remoteVideo.muted,false);assert.equal(remoteVideo.volume,0.8);
run('toggleRemoteSound()');assert.equal(remoteVideo.muted,false,'Audio recovery cannot mute an already audible call');
run('attachRemoteMedia()');assert.equal(remoteVideo.muted,false,'Audio remains on during reattach');
remoteVideo=null;
run("livePeer.pc.connectionState='connected';livePeer.pc.onconnectionstatechange();livePeer.pc.onconnectionstatechange()");
assert.equal(events.length,1);assert.equal(events[0][1].event,'connected');
run("livePeer.pc.connectionState='disconnected';livePeer.pc.onconnectionstatechange()");
assert.equal(events.at(-1)[1].event,'interrupted');
run("livePeer.pc.connectionState='connected';livePeer.pc.onconnectionstatechange()");
assert.equal(events.at(-1)[1].event,'connected');
run("livePeer.pc.connectionState='failed';livePeer.pc.onconnectionstatechange()");
assert.equal(events.at(-1)[1].reason,'ice-failed');
assert.equal(run('page'),'lobby');
run("page='date';startLivePeer({matchId:'match',initiator:false})");
timers.get(run('livePeer.timer'))();
assert.equal(events.at(-1)[1].reason,'timeout');
assert.equal(run('page'),'lobby');
assert.ok(events.every(e=>e[0]==='rtc:status'&&Object.keys(e[1]).every(k=>['event','reason','matchId'].includes(k))));
(async()=>{
 run("page='date';startLivePeer({matchId:'match',initiator:false})");
 assert.equal(run('livePeer.muted'),false,'Next/new match resets sound default');
 let attempts=0;remoteVideo={isConnected:true,play(){attempts++;return this.muted?Promise.resolve():Promise.reject(Object.assign(new Error('Blocked'),{name:'NotAllowedError'}))}};
 run('attachRemoteMedia()');await Promise.resolve();await Promise.resolve();
 assert.equal(run('livePeer.muted'),true,'Autoplay denial offers manual unmute');assert.equal(remoteVideo.muted,true);assert.equal(attempts,2);
 remoteVideo.play=()=>Promise.resolve();run('toggleRemoteSound()');assert.equal(remoteVideo.muted,false);
 remoteVideo=null;run('closeLivePeer()');
 console.log('PASS: Cloudflare STUN, sound on by default, audio recovery only, autoplay fallback, rematch, telemetry and cleanup.');
})().catch(error=>{console.error(error);process.exitCode=1});
