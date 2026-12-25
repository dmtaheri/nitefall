'use strict';
// Read-only audit of the dependency lockfile. No npm fix/install/update commands.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const root=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'Nitefall','DependencyAudit');
const severities=['info','low','moderate','high','critical'];
const maxRows=100,maxFile=262144,staleMs=36*3600000,timeoutMs=120000;
const errors=new Set(['missing-lockfile','npm-unavailable','npm-timeout','npm-failed','invalid-report','lockfile-changed','scan-failed']);
function problem(code){return Object.assign(Error(code),{code})}
function record(value){return !!value&&typeof value==='object'&&!Array.isArray(value)}
function name(value){return typeof value==='string'&&value.length<=214&&/^(?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+$/.test(value)?value:null}
function range(value){return typeof value==='string'&&value.length<=160&&/^[0-9a-zA-Z.*^~<>=|+ -]+$/.test(value)?value:null}
function version(value){return typeof value==='string'&&value.length<=80&&/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/.test(value)?value:null}
function fix(raw){
    if(raw===false)return {status:'none'};
    if(raw===true)return {status:'available'};
    if(record(raw)&&name(raw.name)&&version(raw.version)&&typeof raw.isSemVerMajor==='boolean')
        return {status:'version',name:raw.name,version:raw.version,major:raw.isSemVerMajor};
    return {status:'review'};
}
function normalizedFix(raw){
    if(!record(raw))return {status:'review'};
    if(raw.status==='version')return fix({name:raw.name,version:raw.version,isSemVerMajor:raw.major});
    return {status:['none','available','review'].includes(raw.status)?raw.status:'review'};
}
function counts(raw){
    if(!record(raw))return null;
    const safe={};
    for(const level of severities){
        if(!Number.isSafeInteger(raw[level])||raw[level]<0||raw[level]>100000)return null;
        safe[level]=raw[level];
    }
    safe.total=severities.reduce((sum,level)=>sum+safe[level],0);
    return safe.total===raw.total?safe:null;
}
function parseAudit(raw){
    if(!record(raw)||raw.auditReportVersion!==2||raw.error||!record(raw.vulnerabilities))throw problem('invalid-report');
    const reported=counts(raw.metadata?.vulnerabilities);
    if(!reported)throw problem('invalid-report');
    const entries=Object.entries(raw.vulnerabilities);
    if(entries.length!==reported.total||entries.length>100000)throw problem('invalid-report');
    const actual={info:0,low:0,moderate:0,high:0,critical:0};
    const rows=entries.map(([key,v])=>{
        if(!name(key)||!record(v)||v.name!==key||!severities.includes(v.severity)||typeof v.isDirect!=='boolean')throw problem('invalid-report');
        actual[v.severity]++;
        return {name:key,severity:v.severity,direct:v.isDirect,range:range(v.range),fix:fix(v.fixAvailable)};
    });
    if(severities.some(s=>actual[s]!==reported[s]))throw problem('invalid-report');
    rows.sort((a,b)=>severities.indexOf(b.severity)-severities.indexOf(a.severity)||a.name.localeCompare(b.name));
    return {counts:reported,packages:rows.slice(0,maxRows),truncated:rows.length>maxRows};
}
function time(value,now){const t=typeof value==='string'?Date.parse(value):NaN;return Number.isFinite(t)&&t<=now+60000?new Date(t).toISOString():null}
function safeState(value,now){
    if(!record(value)||value.version!==1||!record(value.attempt)||!['running','success','failed'].includes(value.attempt.status))return null;
    const startedAt=time(value.attempt.startedAt,now),finishedAt=time(value.attempt.finishedAt,now);
    if(!startedAt||(value.attempt.status!=='running'&&!finishedAt))return null;
    const attempt={status:value.attempt.status,startedAt,finishedAt,error:errors.has(value.attempt.error)?value.attempt.error:null};
    let latest=null;
    if(value.latest!==null&&value.latest!==undefined){
        const v=value.latest,completedAt=time(v?.completedAt,now),c=counts(v?.counts);
        if(!record(v)||!completedAt||!c||typeof v.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(v.fingerprint)||
            !Array.isArray(v.packages)||v.packages.length!==Math.min(c.total,maxRows))return null;
        const seen=new Set(),rows=[];
        for(const row of v.packages){
            if(!record(row)||!name(row.name)||seen.has(row.name)||!severities.includes(row.severity)||typeof row.direct!=='boolean')return null;
            seen.add(row.name);rows.push({name:row.name,severity:row.severity,direct:row.direct,range:range(row.range),fix:normalizedFix(row.fix)});
        }
        if(severities.some(s=>rows.filter(r=>r.severity===s).length>c[s])||(rows.length===c.total&&severities.some(s=>rows.filter(r=>r.severity===s).length!==c[s])))return null;
        latest={completedAt,fingerprint:v.fingerprint,counts:c,packages:rows,truncated:c.total>maxRows};
    }
    if(attempt.status==='success'&&(!latest||latest.completedAt!==finishedAt))return null;
    return {version:1,attempt,latest};
}
function readState(dir=root,now=Date.now()){
    try{
        const file=path.join(dir,'status.json'),stat=fs.lstatSync(file);
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxFile)throw Error();
        return {state:safeState(JSON.parse(fs.readFileSync(file,'utf8')),now),missing:false};
    }catch(e){return {state:null,missing:e.code==='ENOENT'}}
}
function fingerprint(project){
    const hash=createHash('sha256');
    // npm-shrinkwrap takes precedence over package-lock.json. Include manifest.
    const lock=fs.existsSync(path.join(project,'npm-shrinkwrap.json'))?'npm-shrinkwrap.json':'package-lock.json';
    for(const file of ['package.json',lock]){
        const full=path.join(project,file);
        let stat;try{stat=fs.lstatSync(full)}catch{throw problem('missing-lockfile')}
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024)throw problem('missing-lockfile');
        hash.update(file+'\0');hash.update(fs.readFileSync(full));hash.update('\0');
    }
    return hash.digest('hex');
}
function readAuditStatus({dir=root,project=__dirname,now=Date.now()}={}){
    const {state,missing}=readState(dir,now);
    if(!state)return {status:missing?'not-scanned':'unavailable',latest:null,attempt:null};
    const {attempt,latest}=state;
    const age=latest?now-Date.parse(latest.completedAt):Infinity;
    let changed=false;if(latest){try{changed=fingerprint(project)!==latest.fingerprint}catch{changed=true}}
    let status=attempt.status==='running'?(now-Date.parse(attempt.startedAt)>180000?'interrupted':'running'):attempt.status==='failed'?'failed':changed?'changed':age>staleMs?'stale':latest.counts.total?'findings':'clear';
    // Keep last good result with an explicit stale/changed warning even after a failed scan.
    let safe=null;if(latest){const {fingerprint,...remaining}=latest;safe=remaining}
    return {status,attempt,latest:safe,stale:!!latest&&(age>staleMs||changed),lockfileChanged:changed};
}
function writeState(dir,state){
    fs.mkdirSync(dir,{recursive:true});
    if(fs.lstatSync(dir).isSymbolicLink())throw problem('scan-failed');
    const temp=path.join(dir,'status-'+process.pid+'.tmp');
    fs.writeFileSync(temp,JSON.stringify(state),{mode:0o600});
    fs.renameSync(temp,path.join(dir,'status.json'));
}
function runNpm(npmCli,project){
    return new Promise((resolve,reject)=>{
        const args=[npmCli,'audit','--json','--package-lock-only','--ignore-scripts','--audit-level=info','--include=dev','--include=optional','--include=peer','--fetch-retries=1','--fetch-timeout=30000','--no-update-notifier'];
        execFile(process.execPath,args,{cwd:project,windowsHide:true,timeout:timeoutMs,maxBuffer:4*1024*1024,encoding:'utf8'},(err,out)=>{
            if(err&&(err.killed||err.signal))return reject(problem('npm-timeout'));
            // npm audit exits 1 for findings. Only accept a structurally valid audit report.
            if(err&&err.code!==1)return reject(problem('npm-failed'));
            let raw;try{raw=JSON.parse(out)}catch{return reject(problem('invalid-report'))}
            if(raw?.error)return reject(problem('npm-failed'));
            try{
                const report=parseAudit(raw);
                if(err&&!report.counts.total||!err&&report.counts.total)throw problem('invalid-report');
                resolve(report);
            }catch(e){reject(e)}
        });
    });
}
async function scan({dir=root,project=__dirname,npmCli,now=Date.now,run=runNpm}={}){
    const prior=readState(dir,now()).state;
    const startedAt=new Date(now()).toISOString();
    let state={version:1,attempt:{status:'running',startedAt,finishedAt:null,error:null},latest:prior?.latest||null};
    writeState(dir,state);
    try{
        if(typeof npmCli!=='string'||!fs.existsSync(npmCli))throw problem('npm-unavailable');
        const before=fingerprint(project);
        const result=await run(npmCli,project);
        if(fingerprint(project)!==before)throw problem('lockfile-changed');
        const finishedAt=new Date(now()).toISOString();
        state={version:1,attempt:{status:'success',startedAt,finishedAt,error:null},latest:{...result,completedAt:finishedAt,fingerprint:before}};
        if(!safeState(state,now()))throw problem('invalid-report');
        writeState(dir,state);
        return true;
    }catch(err){
        state={version:1,attempt:{status:'failed',startedAt,finishedAt:new Date(now()).toISOString(),error:errors.has(err?.code)?err.code:'scan-failed'},latest:prior?.latest||null};
        writeState(dir,state);
        return false;
    }
}
module.exports={parseAudit,readAuditStatus,scan,runNpm};
