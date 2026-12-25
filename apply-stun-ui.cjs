'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'public','js','app.js');
const original=fs.readFileSync(file,'utf8');
let updated=original;
function edit(before,after){
 if(updated.includes(after))return;
 if(updated.split(before).length!==2)throw Error('Expected one matching app.js section: '+before.slice(0,100));
 updated=updated.replace(before,after);
}
try{
 const config="const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });";
 if(!updated.includes(config)){
  const regex=/const pc\s*=\s*new RTCPeerConnection\(\s*\{\s*iceServers\s*:\s*\[\s*(?:\{\s*urls\s*:\s*['"]stun:stun\.l\.google\.com:19302['"]\s*\}\s*)?\]\s*\}\s*\)\s*;/g;
  if([...updated.matchAll(regex)].length!==1)throw Error('Unexpected WebRTC ICE configuration; no changes written.');
  updated=updated.replace(regex,config);
 }
 edit('// Private localhost WebRTC test. No public STUN or TURN servers are used.','// Private WebRTC test using free Cloudflare STUN. TURN is not configured.');
 edit('function rtcFailure(p,message){\n if(!activePeer(p))return;',`function reportRtcStatus(matchId,event,reason){
 // Never transmit ICE candidates, SDP, IP addresses or arbitrary errors as metrics.
 if(!liveSocket?.connected||!current?.live||current.id!==matchId)return;
 try{liveSocket.emit('rtc:status',{matchId,event,...(reason?{reason}:{})})}catch{}
}
function rtcFailure(p,message,reason='setup'){
 if(!activePeer(p))return;
 reportRtcStatus(p.matchId,'failed',reason);`);
 edit("rtcFailure(p,'Video setup failed. Start again when ready.')","rtcFailure(p,'Video setup failed. Start again when ready.','signaling')");
 edit("rtcFailure(p,'Video connection failed. Start again when ready.'))","rtcFailure(p,'Video connection failed. Start again when ready.','ice-failed'))");
 // Device replacement errors occur after the initial setup as well.
 const device="rtcFailure(p,'A device changed and the video connection could not continue.')";
 const deviceAfter="rtcFailure(p,'A device changed and the video connection could not continue.','device')";
 if(updated.includes(device))updated=updated.split(device).join(deviceAfter);
 else if(!updated.includes(deviceAfter))throw Error('Device change handler mismatch.');
 edit("  closeDialog();stopCamera();stopMic();go('lobby');notify('WebRTC or camera and microphone access is unavailable.');return", "  reportRtcStatus(data.matchId,'failed','setup');\n  closeDialog();stopCamera();stopMic();go('lobby');notify('WebRTC or camera and microphone access is unavailable.');return");
 edit("if(state==='connected'){p.state='connected';clearTimeout(p.timer);clearTimeout(p.disconnectTimer);render()}", "if(state==='connected'){if(p.state!=='connected')reportRtcStatus(p.matchId,'connected');p.state='connected';clearTimeout(p.timer);clearTimeout(p.disconnectTimer);render()}");
 edit("else if(state==='disconnected'){p.state='reconnecting';clearTimeout(p.disconnectTimer);p.disconnectTimer=setTimeout(()=>rtcFailure(p,'Video connection was lost.'),8000);render()}", "else if(state==='disconnected'){if(p.state==='connected')reportRtcStatus(p.matchId,'interrupted');p.state='reconnecting';clearTimeout(p.disconnectTimer);p.disconnectTimer=setTimeout(()=>rtcFailure(p,'Video connection was lost.','transport-lost'),8000);render()}");
 edit("else if(state==='failed'||state==='closed')rtcFailure(p,'Video connection failed. Start again when ready.')","else if(state==='failed'||state==='closed')rtcFailure(p,'Video connection failed. Start again when ready.','ice-failed')");
 edit("rtcFailure(p,'Video did not connect. Start again when ready.')","rtcFailure(p,'Video did not connect. Start again when ready.','timeout')");
 edit("else{stopCamera();stopMic();go('lobby');notify('Unable to start WebRTC.')}","else{reportRtcStatus(data.matchId,'failed','setup');stopCamera();stopMic();go('lobby');notify('Unable to start WebRTC.')}");
 edit('The server relays signaling but does not record the call. A partner could record or copy what you share.','Free Cloudflare STUN helps discover a public network address for direct connections. Cloudflare receives connection information, and your chat partner could learn your public IP address. No TURN relay is configured. The server relays signaling but does not record the call. A partner could record or copy what you share.');
 edit('Stop ends sharing. Only previewing your camera does not transmit it.','Stop ends sharing. Only previewing your camera does not transmit it. Cloudflare STUN assists the connection; direct calls may reveal your public IP address to your partner.');
 edit('IP lookup providers receive the lookup IP. Your browser manages device access','IP lookup providers receive the lookup IP. Free Cloudflare STUN receives network connection information to assist direct video calls; TURN is not configured. Your browser manages device access');
 edit('Providers receive IP addresses and have their own terms. Hosting is not selected.','Providers receive IP addresses and have their own terms. Cloudflare STUN assists private live video connections. Hosting is not selected.');
 edit('Here is what actually happens to your data.','Here is what actually happens to your data. Private live testing collects aggregate browser-reported connection outcomes and setup times in server memory until restart, without storing IP addresses, media or ICE candidates for diagnostics.');
 new vm.Script(updated);
 if(updated!==original)fs.writeFileSync(file,updated);
 console.log('STUN-only and connection diagnostics UI ready (safe to rerun).');
}catch(e){console.error(e.message);process.exitCode=1}
