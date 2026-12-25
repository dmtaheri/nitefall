'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'Nitefall','LoadTests');
const sizes=[10,25,50,100];
const behaviorProfiles=['rapid-skip','friday-rush','start-stop','refresh','disconnect','duplicate-tabs','idle-queue','click-limits','endurance'];
const profiles=['load','stress',...behaviorProfiles];
const keys=['durationMs','connectAttempts','connected','reconnectAttempts','reconnected','peakOnline','peakCalls','joinAttempts','joinAccepted','joinRejected','matchedSearches','unmatchedSearches','initialMatched','chatAttempts','chatAcked','chatReceived','signalAttempts','signalRelayed','nextActions','rateLimited','expectedRateLimited','timeouts','errors','connectP95Ms','joinP95Ms','matchP95Ms','chatP95Ms','cpuPercent','peakRssMiB','loopP95Ms','dbP95Ms','dbSamples','dbFailures'];
const nullable=new Set(['connectP95Ms','joinP95Ms','matchP95Ms','chatP95Ms','cpuPercent','peakRssMiB','loopP95Ms','dbP95Ms']);
const integer=new Set(['connectAttempts','connected','reconnectAttempts','reconnected','peakOnline','peakCalls','joinAttempts','joinAccepted','joinRejected','matchedSearches','unmatchedSearches','initialMatched','chatAttempts','chatAcked','chatReceived','signalAttempts','signalRelayed','nextActions','rateLimited','expectedRateLimited','timeouts','errors','dbSamples','dbFailures']);
const extra=['stopActions','peerEnds','refreshes','forcedDisconnects','duplicateAttempts','duplicateRejected','idleVerified','idleWaitMs','startLimitHits','nextLimitVerified','raceRejections','cleanupRemaining','rssStartMiB','rssEndMiB'];
keys.push(...extra);
for(const k of extra){if(['cleanupRemaining','rssStartMiB','rssEndMiB'].includes(k))nullable.add(k);else integer.add(k)}
const stageErrors=new Set(['startup','timeout','test-error','cancelled']);
function safeTime(value,now){const t=typeof value==='string'?Date.parse(value):NaN;return Number.isFinite(t)&&t<=now+60000?new Date(t).toISOString():null}
function safeStage(row){
 if(!row||!sizes.includes(row.users)||!profiles.includes(row.profile)||!['completed','failed'].includes(row.status))return null;
 const output={users:row.users,profile:row.profile,status:row.status,error:stageErrors.has(row.error)?row.error:null};
 for(const key of keys){const v=row[key]??(extra.includes(key)&&!nullable.has(key)?0:null);if(nullable.has(key)&&v==null){output[key]=null;continue}
  if(!Number.isFinite(v)||v<0||v>1e9||integer.has(key)&&!Number.isSafeInteger(v))return null;output[key]=Math.round(v*100)/100}
 if(output.connected>output.users||output.initialMatched>output.users||output.peakOnline>output.users||output.peakCalls>Math.floor(output.users/2)||output.joinAccepted+output.joinRejected>output.joinAttempts||output.chatAcked>output.chatAttempts||output.reconnected>output.reconnectAttempts||output.signalRelayed>output.signalAttempts)return null;
 return output;
}
function safeRun(row,now){
 if(!row||!['running','completed','partial','cancelled','failed'].includes(row.status)||!profiles.includes(row.profile)||!Array.isArray(row.requested)||!row.requested.length||row.requested.length>4||row.requested.some(x=>!sizes.includes(x))||new Set(row.requested).size!==row.requested.length||!Array.isArray(row.stages)||row.stages.length>row.requested.length)return null;
 const startedAt=safeTime(row.startedAt,now),updatedAt=safeTime(row.updatedAt,now);
 if(!startedAt||!updatedAt||Date.parse(updatedAt)<Date.parse(startedAt))return null;
 const stages=row.stages.map(safeStage);
 if(stages.some((s,i)=>!s||s.users!==row.requested[i]||s.profile!==row.profile))return null;
 if(row.status==='completed'&&(stages.length!==row.requested.length||stages.some(s=>s.status!=='completed')))return null;
 const progress={};
 for(const k of ['elapsedMs','joinAttempts','nextActions','errors','timeouts'])if(Number.isFinite(row.progress?.[k])&&row.progress[k]>=0&&row.progress[k]<=1e9)progress[k]=Math.round(row.progress[k]);
 return {status:row.status,profile:row.profile,startedAt,updatedAt,requested:row.requested.slice(),stages,progress};
}
function readResults(dir=root,now=Date.now()){
 try{const file=path.join(dir,'results.json'),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>262144)throw Error();
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));if(raw.version!==1)throw Error();
  const latest=safeRun(raw.latest,now);if(!latest)throw Error();
  const history=Array.isArray(raw.history)?raw.history.slice(0,20).map(s=>safeRun(s,now)).filter(Boolean):[];
  const byProfile={};
  for(const r of [...history].reverse().concat(latest))if(r.status!=='running')byProfile[r.profile]=r;
  for(const p of profiles){const r=safeRun(raw.byProfile?.[p],now);if(r&&r.profile===p&&r.status!=='running'&&(!byProfile[p]||r.updatedAt>byProfile[p].updatedAt))byProfile[p]=r}
  return {byProfile,status:latest.status==='running'&&now-Date.parse(latest.updatedAt)>300000?'interrupted':latest.status,latest,history};
 }catch(e){return {status:e.code==='ENOENT'?'not-run':'unavailable',latest:null,history:[]}}
}
function writeResults(dir,latest,history=[],priorProfiles={}){
 const clean=safeRun(latest,Date.now());if(!clean)throw Error('Invalid load test summary');
 fs.mkdirSync(dir,{recursive:true});if(fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid test directory');
 const byProfile={};
 for(const p of profiles){const r=safeRun(priorProfiles[p],Date.now());if(r&&r.profile===p&&r.status!=='running')byProfile[p]=r}
 if(clean.status!=='running')byProfile[clean.profile]=clean;
 const data={version:1,byProfile,latest:clean,history:history.slice(0,20).map(x=>safeRun(x,Date.now())).filter(Boolean)};
 const tmp=path.join(dir,'results-'+process.pid+'.tmp');fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600});fs.renameSync(tmp,path.join(dir,'results.json'));
}
function blankStage(users,profile){return {users,profile,status:'completed',error:null,...Object.fromEntries(keys.map(k=>[k,nullable.has(k)?null:0]))}}
function p95(values){if(!values.length)return null;const sorted=values.slice().sort((a,b)=>a-b);return Math.round(sorted[Math.ceil(sorted.length*.95)-1]*100)/100}
module.exports={root,sizes,behaviorProfiles,readResults,writeResults,blankStage,p95,safeStage};
