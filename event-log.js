'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {runtimeDirectory}=require('./runtime-config');
const DAY=86400000;
const MAX_BYTES=1024*1024;
const RETENTION=14;
const events=Object.freeze({
    'server-started':'info','server-stopped':'info','admin-started':'info',
    'db-probe-recovered':'info','cleanup-success':'info',
    'beta-test-started':'info','beta-test-stopped':'info','beta-test-expired':'info',
    'db-connection-error':'error','analytics-connection-error':'error',
    'analytics-write-failed':'error','session-operation-failed':'error','session-auth-failed':'error',
    'block-write-failed':'error','report-write-failed':'error','public-http-error':'error',
    'admin-db-error':'error','admin-operation-failed':'error','admin-start-failed':'error',
    'admin-listener-error':'error','restriction-enforcement-failed':'error','startup-failed':'error',
    'public-listener-error':'error','db-probe-failed':'error','monitor-sample-failed':'error',
    'cleanup-deferred':'warn','uncaught-exception':'error'
});
const safeCodes=new Set(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EPIPE','EHOSTUNREACH','ENETUNREACH','EADDRINUSE','EACCES','EPERM','ENOENT','ENOSPC','EMFILE','ERR_SOCKET_CLOSED','ERR_HTTP_HEADERS_SENT','ERR_STREAM_DESTROYED','REPORTS_SCHEMA_REQUIRED','BLOCKS_SCHEMA_REQUIRED','CLEANUP_SCHEMA_REQUIRED','CLEANUP_RESULT','ADMIN_PASSWORD_REQUIRED','database-error','internal-error','listener-error','configuration-error','unknown']);
function safeCode(error){
    const code=typeof error==='string'?error:error?.code;
    // SQLSTATEs are fixed five-character protocol codes, not messages.
    return typeof code==='string'&&(safeCodes.has(code)||/^[0-9A-Z]{5}$/.test(code)&&/^[0-9]/.test(code))?code:'unknown';
}
function count(value){return Number.isSafeInteger(value)&&value>=0?value:null}
function localDataRoot(){return process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share')}
function defaultLogDir(){return runtimeDirectory('ServerLogs')}
function day(t){return new Date(t).toISOString().slice(0,10)}
function fileName(t){return 'nitefall-'+day(t)+'.log'}
const namePattern=/^nitefall-(\d{4}-\d{2}-\d{2})\.log$/;
function validDay(s){const time=Date.parse(s+'T00:00:00.000Z');return Number.isFinite(time)&&day(time)===s}
function sanitize(row){
    if(!row||!Object.hasOwn(events,row.event)||row.level!==events[row.event]||typeof row.time!=='string')return null;
    const t=Date.parse(row.time);
    if(!Number.isFinite(t)||new Date(t).toISOString()!==row.time)return null;
    const out={time:row.time,level:row.level,event:row.event};
    if(row.level!=='info')out.code=safeCode(row.code);
    if(row.event==='cleanup-success'){
        if(count(row.sessions)===null||count(row.blocks)===null)return null;
        out.sessions=row.sessions;out.blocks=row.blocks;
    }
    if(row.event==='beta-test-started'){
        if(![15,30,60].includes(row.minutes))return null;
        out.minutes=row.minutes;
    }
    return out;
}
function createEventLog({directory=defaultLogDir(),now=Date.now,maxBytes=MAX_BYTES,retentionDays=RETENTION}={}){
    let suppressed=0,degraded=false,lastPrune='',lastWarning=0;
    const last=new Map();
    function warn(){degraded=true;const t=now();if(!lastWarning||t-lastWarning>=60000){lastWarning=t;console.error('Nitefall event log storage unavailable; continuing without persistent logging.');}}
    function ensure(){
        fs.mkdirSync(directory,{recursive:true,mode:0o700});
        const loc=fs.lstatSync(directory);
        if(!loc.isDirectory()||loc.isSymbolicLink())throw Error('Invalid log storage');
    }
    function prune(){
        ensure();
        const cutoff=day(Date.parse(day(now())+'T00:00:00Z')-(retentionDays-1)*DAY);
        for(const name of fs.readdirSync(directory)){
            const m=namePattern.exec(name);
            if(!m||!validDay(m[1])||m[1]>=cutoff)continue;
            const full=path.join(directory,name),st=fs.lstatSync(full);
            if(st.isFile()&&!st.isSymbolicLink())fs.unlinkSync(full);
        }
        lastPrune=day(now());
    }
    function record(event,error,counts){
        if(!Object.hasOwn(events,event))return false;
        const t=now(),level=events[event];
        // Suppress repetitive errors per event, not per client. No identifiers.
        if(level!=='info'&&last.has(event)&&t-last.get(event)<10000){suppressed++;return false}
        if(level!=='info')last.set(event,t);
        const row=sanitize({time:new Date(t).toISOString(),level,event,code:safeCode(error),sessions:counts?.sessions,blocks:counts?.blocks,minutes:counts?.minutes});
        if(!row)return false;
        const line=JSON.stringify(row)+'\n';
        try{
            if(lastPrune!==day(t))prune();
            else ensure();
            const full=path.join(directory,fileName(t));
            let size=0;
            try{const st=fs.lstatSync(full);if(!st.isFile()||st.isSymbolicLink())throw Error('Invalid log file');size=st.size}catch(e){if(e.code!=='ENOENT')throw e}
            if(size+Buffer.byteLength(line)>maxBytes){suppressed++;return false}
            fs.appendFileSync(full,line,{encoding:'utf8',mode:0o600});
            degraded=false;return true;
        }catch{warn();return false}
    }
    async function snapshot(){
        try{
            if(lastPrune!==day(now()))prune();
            const cutoff=day(Date.parse(day(now())+'T00:00:00Z')-(retentionDays-1)*DAY);
            const names=(await fs.promises.readdir(directory)).filter(n=>{
                const m=namePattern.exec(n);return m&&validDay(m[1])&&m[1]>=cutoff&&m[1]<=day(now());
            }).sort().reverse().slice(0,retentionDays);
            let bytes=0,files=0,errors=0,warnings=0,latestCleanup=null,lastError=null;const recent=[],betaActivity=[];
            for(const name of names){
                const file=path.join(directory,name),st=await fs.promises.lstat(file);
                if(!st.isFile()||st.isSymbolicLink())continue;
                bytes+=st.size;files++;
                // Bound each read, even if a file was manually altered.
                const handle=await fs.promises.open(file,'r');
                let text;
                try{const buf=Buffer.alloc(Math.min(st.size,maxBytes));const result=await handle.read(buf,0,buf.length,0);text=buf.subarray(0,result.bytesRead).toString('utf8')}
                finally{await handle.close()}
                for(const line of text.split('\n').reverse()){
                    let row;try{row=sanitize(JSON.parse(line))}catch{continue}
                    if(!row||row.time.slice(0,10)!==name.slice(9,19))continue;
                    if(row.level==='error'){errors++;if(!lastError)lastError=row.time}
                    if(row.level==='warn')warnings++;
                    if(!latestCleanup&&['cleanup-success','cleanup-deferred'].includes(row.event))latestCleanup=row;
                    if(recent.length<50)recent.push(row);
                    if(row.event.startsWith('beta-test-')&&betaActivity.length<50)betaActivity.push(row);
                }
            }
            return {status:degraded?'degraded':'ready',files,bytes,errors,warnings,suppressed,retentionDays,latestCleanup,lastError,recent,betaActivity};
        }catch{warn();return {status:'unavailable',files:null,bytes:null,errors:null,warnings:null,suppressed,retentionDays,latestCleanup:null,lastError:null,recent:[],betaActivity:[]}}
    }
    return {record,snapshot};
}
let active=null;
function configureEventLog(options){active=createEventLog(options);return active}
function logEvent(event,error,counts){return active?.record(event,error,counts)??false}
module.exports={createEventLog,configureEventLog,logEvent,safeCode,localDataRoot};
