'use strict';
// Targeted edits preserve the latest onboarding, legal text, and local fixes.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const base=path.join(__dirname,'public','js');
const app=path.join(base,'app.js'),client=path.join(base,'socket-client.js');
const fixes=[
 [app,"reconnecting:['Reconnecting','Connection interrupted','Waiting for your network to return.']",
 "reconnecting:['Reconnecting','Connection interrupted','Waiting for your network to return.'],cooldown:['Searching','One sec…','Taking a short pause. Searching resumes automatically.']"],
 [app,"  if(response?.status==='banned'){showLiveBan(response);return}\n  if(response?.status==='waiting')",
 `  if(response?.status==='banned'){showLiveBan(response);return}
  if(response?.status==='rate-limited'){
   leaveLiveQueue();connectionPhase='cooldown';render();
   const retry=Math.max(500,Math.min(60000,Number(response.retryAfterMs)||1000));
   scheduleMatch(()=>{if(page==='queue'&&dialogContext!=='location'&&mediaReady())liveQueueJoin()},retry+150);
   return
  }
  if(response?.status==='session-busy'){
   leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('You already have a search or chat open in another tab. Stop it there first.');return
  }
  if(response?.status==='waiting')`],
 [app,"These server-side measurements are separate from optional local demo metrics; clearing local metrics does not delete server records.",
 "These server-side measurements are separate from optional local demo metrics; clearing local metrics does not delete server records. Rate limits use anonymous session IDs and server-wide counters. The private dashboard retains recent rejected action types, reasons, timestamps and known anonymous session IDs in server memory for up to 60 minute buckets; counters reset when the server restarts. No message content, IP addresses or fingerprints are recorded in these security counters."],
 [client,"let attemptedSessionRecovery = false;",
 `let attemptedSessionRecovery = false;
let rateRetryTimer = null;
function retrySession(delay,bootstrap){
    if(rateRetryTimer!==null)return;
    const wait=Math.max(1000,Math.min(60000,Number(delay)||2000));
    rateRetryTimer=setTimeout(()=>{
        rateRetryTimer=null;
        if(socket.connected)return;
        if(bootstrap)connectWithSession();else socket.connect();
    },wait+250);
}`],
 [client,"        if (!response.ok) throw new Error('Session HTTP ' + response.status);",
 `        if(response.status===429){
            retrySession(result.retryAfterMs||Number(response.headers.get('Retry-After'))*1000,true);
            return;
        }
        if (!response.ok) throw new Error('Session HTTP ' + response.status);`],
 [client,"    // Middleware may refuse an expired or missing cookie. Try bootstrap once.",
 `    if(error.message==='SESSION_RATE_LIMITED'){
        retrySession(error.data?.retryAfterMs,false);
        return;
    }
    // Middleware may refuse an expired or missing cookie. Try bootstrap once.`]
];
const originals=new Map([app,client].map(file=>[file,fs.readFileSync(file,'utf8')]));
const updated=new Map(originals);
for(const [file,before,after] of fixes){
 const src=updated.get(file);
 if(src.includes(after))continue;
 if(src.split(before).length!==2){console.error('Expected code not found exactly once in '+path.basename(file)+'. No files changed.');process.exit(1)}
 updated.set(file,src.replace(before,after));
}
for(const [file,src] of updated)new vm.Script(src,{filename:file});
for(const [file,src] of updated)if(src!==originals.get(file))fs.writeFileSync(file,src);
console.log('Rate-limit UI and hidden privacy disclosure installed. Existing onboarding and layout preserved.');
