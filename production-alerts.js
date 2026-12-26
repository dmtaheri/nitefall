'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const MIN=60000,HOUR=60*MIN,DAY=24*HOUR;
const labels=Object.freeze({
 outage:'Production application unavailable',database:'Database or restriction store unavailable',watchdog:'Watchdog heartbeat missing or stale',
 backup:'Production backup failed or overdue',restore:'Production restore test failed or overdue',audit:'Production dependency scan failed or overdue',
 critical:'Critical production dependency vulnerabilities',cpu:'High host CPU usage',ram:'High host RAM usage',disk:'High production drive usage',
 'restart-limit':'Watchdog restart limit reached','launch-failed':'Watchdog launch failed','server-unresponsive':'Watchdog detected unresponsiveness',
 'server-exited':'Production process exited unexpectedly','server-ready':'Watchdog recovered production','stale-lock-recovered':'Watchdog recovered stale locks',
 'test-crash':'Watchdog crash test','candidate-failed':'Deployment candidate failed','deployment-preflight-failed':'Deployment preflight failed',
 'rollback-failed':'Production rollback failed','rollback-healthy':'Production rollback healthy (may be a test)','startup-aborted':'Production startup aborted',
 'simulated-failure':'Simulated deployment failure','application-unhealthy':'Production application unhealthy','application-exited-after-readiness':'Application exited after readiness',
 'recovered-interrupted-state':'Interrupted deployment recovered','manual-test':'Discord notification test'
});
const conditions=['outage','database','watchdog','backup','restore','audit','critical','cpu','ram','disk'];
const watchEvents=['restart-limit','launch-failed','server-unresponsive','server-exited','server-ready','stale-lock-recovered','test-crash'];
const releaseEvents=['candidate-failed','deployment-preflight-failed','rollback-failed','rollback-healthy','startup-aborted','simulated-failure','application-unhealthy','application-exited-after-readiness','recovered-interrupted-state'];
const levels=['critical','warning','info','recovery'], deliveries=['pending','delivered','retrying','failed'];
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const id=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const iso=t=>new Date(t).toISOString();
const timestamp=(v,now=Date.now())=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(v)&&Number.isFinite(Date.parse(v))&&Date.parse(v)<=now+MIN?Date.parse(v):null;
function safeDir(dir){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe directory');}
function readBytes(file,max,tail=false){
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||(!tail&&s.size>max))throw Error('Unsafe file');
 const fd=fs.openSync(file,'r');try{
  const a=fs.fstatSync(fd);if(!a.isFile()||a.ino!==s.ino||a.dev!==s.dev||(!tail&&a.size>max))throw Error('Unsafe file');
  const b=Buffer.alloc(Math.min(a.size,max));const start=tail?Math.max(0,a.size-max):0;
  const n=fs.readSync(fd,b,0,b.length,start);if(!tail&&fs.fstatSync(fd).size>max)throw Error('Oversize file');
  return b.subarray(0,n).toString('utf8').replace(/^\uFEFF/,'');
 }finally{fs.closeSync(fd)}
}
function json(file,max=65536){return JSON.parse(readBytes(file,max))}
function optional(file,max){try{return json(file,max)}catch{return null}}
function atomic(file,data){const tmp=file+'.'+crypto.randomUUID()+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}}
function readSource(prod,folder,file,max){try{safeDir(prod);safeDir(path.join(prod,folder));return json(path.join(prod,folder,file),max)}catch{return null}}
function fresh(v,now,age){const t=timestamp(v,now);return t!==null&&now-t<=age}
function validRelease(state){return state?.version===1&&sha(state.active?.sha)&&['release','baseline'].includes(state.active.kind)?state.active:null}
function collectBackup(prod,now){
 let last=null,success=null,lastTime=null;
 try{const dir=path.join(prod,'DatabaseBackup');safeDir(dir);const lines=readBytes(path.join(dir,'backup.log'),128*1024,true).split(/\r?\n/);
  for(const l of lines){const m=/^(\S+) (START nitefall backup|FAIL(?: |$)|SUCCESS (nitefall-\d{8}-\d{9}Z\.dump) bytes=(\d+)$)/.exec(l);if(!m||timestamp(m[1],now)===null)continue;
   lastTime=m[1];last=m[2].startsWith('FAIL')?'failed':m[2].startsWith('START')?'running':'success';
   if(last==='success')success={time:m[1],name:m[3],bytes:Number(m[4])};
  }
  if(last==='failed'||last==='running'&&!fresh(lastTime,now,2*HOUR))return true;
  if(!success)return last==='running'?null:true;
  const archives=path.join(dir,'Archives');safeDir(archives);
  const dump=fs.lstatSync(path.join(archives,success.name)),checksum=fs.lstatSync(path.join(archives,success.name+'.sha256'));
  return !dump.isFile()||dump.isSymbolicLink()||dump.size!==success.bytes||!checksum.isFile()||checksum.isSymbolicLink()||!fresh(success.time,now,30*HOUR);
 }catch{return true}
}
function collectRestore(prod,now){
 const r=readSource(prod,'DatabaseBackup','restore-status.json');
 if(!r||r.version!==1)return true;
 if(r.status==='failed')return true;
 if(r.status==='running')return fresh(r.startedAt,now,2*HOUR)?null:true;
 return !r.lastSuccess||!fresh(r.lastSuccess.verifiedAt,now,8*DAY);
}
function collectAudit(prod,active,now){
 const a=readSource(prod,'Alerts','audit.json');
 if(!active||!a||a.version!==1||a.sha!==active.sha)return {audit:null,critical:null};
 if(a.status!=='success'||!fresh(a.time,now,30*HOUR)||!Number.isInteger(a.critical)||a.critical<0||a.critical>100000)return {audit:true,critical:null};
 return {audit:false,critical:a.critical>0};
}
function cpu(){return os.cpus().reduce((s,c)=>({idle:s.idle+c.times.idle,total:s.total+Object.values(c.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0})}
function pct(a,b){return Number.isFinite(a)&&Number.isFinite(b)&&b>0?Math.round(a/b*100):null}
async function probe(fetcher=fetch){
 try{const r=await fetcher('http://127.0.0.1:3100/api/health',{redirect:'error',signal:AbortSignal.timeout(5000)});
  if(![200,503].includes(r.status))return {outage:true,database:null};
  const reader=r.body.getReader();let bytes=0,parts=[];try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>4096)throw Error();parts.push(Buffer.from(value))}}finally{await reader.cancel().catch(()=>{})}
  const h=JSON.parse(Buffer.concat(parts));if(h.service!=='Nitefall'||h.environment!=='production'||!['online','unavailable'].includes(h.database))return {outage:true,database:null};
  return {outage:false,database:h.database==='unavailable'};
 }catch{return {outage:true,database:null}}
}
async function collect(prod,previous,now){
 const watch=readSource(prod,'Watchdog','status.json',32768),deployment=readSource(prod,'Deployment','state.json'),active=validRelease(deployment);
 let paused=false;try{safeDir(path.join(prod,'Watchdog'));const s=fs.lstatSync(path.join(prod,'Watchdog','paused'));paused=s.isFile()&&!s.isSymbolicLink()}catch{}
 const health=paused?{outage:null,database:null}:await probe();
 const totals=cpu(),old=previous.cpu;
 const cpuPct=old&&now-previous.updatedAt<=5*MIN?pct((totals.total-old.total)-(totals.idle-old.idle),totals.total-old.total):null;
 const ramPct=pct(os.totalmem()-os.freemem(),os.totalmem());
 let diskPct=null;try{const s=fs.statfsSync(prod);diskPct=pct(s.blocks-s.bavail,s.blocks)}catch{}
 const audit=collectAudit(prod,active,now);
 if(audit.audit===null){const recent=Array.isArray(deployment?.history)?deployment.history.slice().reverse().find(e=>e.sha===active?.sha&&e.event==='release-healthy'):null; if(!recent||!fresh(recent.time,now,3*HOUR))audit.audit=true;}
 return {paused,cpu:totals,usage:{cpu:cpuPct,ram:ramPct,disk:diskPct},checks:{...health,watchdog:paused?null:!watch||!fresh(watch.updatedAt,now,2*MIN),backup:paused?null:collectBackup(prod,now),restore:collectRestore(prod,now),...audit,cpu:cpuPct===null?null:cpuPct>=90,ram:ramPct===null?null:ramPct>=90,disk:diskPct===null?null:diskPct>=90},watch:watch?.events,release:deployment?.history};
}
function blank(now){return {version:1,updatedAt:now,initialized:false,paused:false,cpu:null,usage:{cpu:null,ram:null,disk:null},conditions:{},seen:[],history:[],nextSend:0,configured:false}}
function safeRow(r,now){return r&&id(r.id)&&Object.hasOwn(labels,r.key)&&levels.includes(r.level)&&deliveries.includes(r.delivery)&&timestamp(r.time,now)!==null&&Number.isInteger(r.attempts)&&r.attempts>=0&&r.attempts<=12&&Number.isSafeInteger(r.retryAt)&&r.retryAt>=0&&[null,'network','http-429','http-4xx','http-5xx','not-configured','uncertain'].includes(r.error)}
function loadState(file,now){let s;try{s=json(file,262144)}catch(e){if(e.code==='ENOENT')return blank(now);throw Error('Invalid alert state')}
 if(s?.version!==1||!Number.isSafeInteger(s.updatedAt)||s.updatedAt>now+MIN||typeof s.initialized!=='boolean'||!Array.isArray(s.seen)||s.seen.length>150||!s.seen.every(id)||!Array.isArray(s.history)||s.history.length>100||!s.history.every(r=>safeRow(r,now))||!s.conditions||!Number.isSafeInteger(s.nextSend))throw Error('Invalid alert state');
 for(const k of Object.keys(s.conditions)){const c=s.conditions[k];if(!conditions.includes(k)||!c||typeof c.active!=='boolean'||!Number.isInteger(c.bad)||!Number.isInteger(c.good)||c.bad<0||c.bad>3||c.good<0||c.good>3)throw Error('Invalid alert condition')}
 return s;
}
function add(s,key,level,now){const row={id:crypto.randomUUID().replaceAll('-',''),key,level,time:iso(now),delivery:'pending',attempts:0,retryAt:now,error:null};s.history.push(row);s.history=s.history.slice(-100)}
function update(s,sample,now){
 const gap=now-s.updatedAt>5*MIN;
 for(const k of conditions){
  const c=s.conditions[k]||{active:false,bad:0,good:0};if(gap){c.bad=0;c.good=0}
  const value=sample.checks[k],maintenance=sample.paused&&['outage','database','watchdog','backup'].includes(k);
  if(maintenance){c.bad=0;c.good=0;c.active=false}
  else if(value===null||value===undefined){c.bad=0;c.good=0}
  else if(value){c.bad=Math.min(3,c.bad+1);c.good=0;const threshold=['cpu','ram','disk'].includes(k)?3:2;
   if(!c.active&&c.bad>=threshold){c.active=true;add(s,k,['outage','database','watchdog','critical'].includes(k)?'critical':'warning',now)}}
  else{c.good=Math.min(3,c.good+1);c.bad=0;if(c.active&&c.good>=2){c.active=false;add(s,k,'recovery',now)}}
  s.conditions[k]=c;
 }
 const seen=new Set(s.seen),newKeys=[];
 for(const [list,group] of [[sample.watch,'watch'],[sample.release,'release']]){
  let unexpected=false,intentional=false;
  for(const e of Array.isArray(list)?list.slice(-50):[]){
   if(!e||timestamp(e.time,now)===null||typeof e.event!=='string')continue;
   const name=e.event;
   // Track maintenance separately from an unexpected exit or failed health probe.
   if(group==='watch'&&['paused','watchdog-started'].includes(name)){unexpected=false;intentional=false}
   if(group==='watch'&&name==='restart-requested')intentional=true;
   if(group==='watch'&&['server-unresponsive','launch-failed','restart-limit','test-crash'].includes(name))unexpected=true;
   if(group==='watch'&&name==='server-exited'&&!intentional)unexpected=true;
   if(!(group==='watch'?watchEvents:releaseEvents).includes(name))continue;
   const key=crypto.createHash('sha256').update(group+'|'+e.time+'|'+name+'|'+(sha(e.sha)?e.sha:'')).digest('hex').slice(0,32);
   newKeys.push(key);
   const eligible=group==='release'||!sample.paused&&(name!=='server-exited'&&name!=='server-ready'||unexpected);
   if(s.initialized&&!seen.has(key)&&now-Date.parse(e.time)<DAY&&eligible){
    add(s,name,['restart-limit','launch-failed','rollback-failed','application-unhealthy'].includes(name)?'critical':['server-ready','rollback-healthy'].includes(name)?'recovery':['test-crash','simulated-failure','stale-lock-recovered','recovered-interrupted-state'].includes(name)?'info':'warning',now);
   }
   seen.add(key);if(group==='watch'&&name==='server-ready'){unexpected=false;intentional=false}
  }
 }
 s.seen=[...new Set([...s.seen,...newKeys])].slice(-150);s.initialized=true;s.updatedAt=now;s.paused=sample.paused;s.cpu=sample.cpu;s.usage=sample.usage;
 return s;
}
function webhookUrl(value){
 if(typeof value!=='string'||value.length>300||!/^https:\/\/discord\.com\/api(?:\/v10)?\/webhooks\/\d{17,22}\/[A-Za-z0-9_-]{20,180}$/.test(value))return null;
 return value+'?wait=true';
}
async function send(url,row,fetcher=fetch){
 try{const res=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},body:JSON.stringify({content:'**Nitefall production · '+row.level.toUpperCase()+'**\n'+labels[row.key]+(row.level==='recovery'&&conditions.includes(row.key)?' — recovered':'')+'\n'+row.time+' UTC · Ref '+row.id.slice(0,8),allowed_mentions:{parse:[]}})});
  if(res.body)await res.body.cancel().catch(()=>{});
  if(res.status===200)return {ok:true};
  if(res.status===429){const seconds=Number(res.headers.get('Retry-After'));return {error:'http-429',wait:Number.isFinite(seconds)&&seconds>0?Math.max(MIN,Math.min(DAY,Math.ceil(seconds*1000))):MIN}}
  return {error:res.status>=500?'http-5xx':'http-4xx'};
 }catch{return {error:'network'}}
}
async function deliver(s,url,now,persist,sender=send){
 s.configured=!!url;
 if(!url){for(const r of s.history)if(r.delivery==='pending'||r.delivery==='retrying')r.error='not-configured';persist(s);return}
 if(now<s.nextSend){persist(s);return}
 for(const r of s.history.filter(r=>['pending','retrying'].includes(r.delivery)&&r.retryAt<=now).slice(0,3)){
  if(now-Date.parse(r.time)>2*DAY||r.attempts>=12){r.delivery='failed';continue}
  // Persist attempt before sending. A crash after Discord accepts may cause a duplicate; reference stays identical.
  r.attempts++;r.delivery='retrying';r.error='uncertain';r.retryAt=now+MIN;persist(s);
  const result=await sender(url,r);
  if(result.ok){r.delivery='delivered';r.error=null;r.retryAt=0}
  else{r.error=result.error;r.delivery=r.attempts>=12?'failed':'retrying';r.retryAt=now+Math.min(HOUR,MIN*2**Math.min(r.attempts-1,6));if(result.wait){s.nextSend=now+result.wait;r.retryAt=Math.max(r.retryAt,s.nextSend)}}
  persist(s);if(!result.ok)break;
 }
 persist(s);
}
function dashboard({environment=process.env.NITEFALL_ENV||'development',prod,now=Date.now()}={}){
 const out={status:'not-applicable',timestamp:iso(now),configured:false,paused:false,heartbeat:null,usage:{},active:[],history:[]};
 if(environment!=='production')return out;
 const root=prod||path.join(process.env.LOCALAPPDATA||'', 'Nitefall-Production'),dir=path.join(root,'Alerts');
 try{safeDir(root);safeDir(dir);const file=path.join(dir,'status.json');if(!fs.existsSync(file))return {...out,status:'not-configured'};
  const s=loadState(file,now);return {...out,status:now-s.updatedAt>3*MIN?'stale':'ready',heartbeat:iso(s.updatedAt),configured:s.configured===true,paused:s.paused===true,
   usage:Object.fromEntries(['cpu','ram','disk'].map(k=>[k,Number.isFinite(s.usage?.[k])&&s.usage[k]>=0&&s.usage[k]<=100?s.usage[k]:null])),
   active:conditions.filter(k=>s.conditions[k]?.active).map(k=>({key:k,label:labels[k]})),
   history:s.history.slice().reverse().map(r=>({id:r.id.slice(0,8),type:labels[r.key],level:r.level,time:r.time,delivery:r.delivery,attempts:r.attempts,error:r.error}))};
 }catch(e){return {...out,status:e.code==='ENOENT'?'not-configured':'unavailable'}}
}
module.exports={labels,blank,loadState,update,collect,collectBackup,collectRestore,collectAudit,probe,deliver,send,webhookUrl,atomic,json,safeDir,validRelease,dashboard,add};
