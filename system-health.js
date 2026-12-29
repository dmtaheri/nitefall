'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {profileFor,runtimeDirectory}=require('./runtime-config');
const {dashboardState}=require('./watchdog');
const DUMP=/^nitefall-\d{8}-\d{9}Z\.dump$/;
const SAMPLE_MS=30000;
async function tailText(file,max=131072){
    const stat=await fs.promises.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink())throw Error('Invalid status file');
    const h=await fs.promises.open(file,'r');
    try{const n=Math.min(max,stat.size),buf=Buffer.alloc(n);const r=await h.read(buf,0,n,stat.size-n);let str=buf.subarray(0,r.bytesRead).toString('utf8');if(stat.size>n)str=str.slice(str.indexOf('\n')+1);return str}
    finally{await h.close()}
}
async function readBackups(root,now=Date.now()){
    const base={status:'unknown',archives:0,bytes:0,latestSuccess:null,latestFailure:null,latestAttempt:null,latestFilePresent:false,retentionEnabled:false,inventoryLimited:false};
    try{
        const rootInfo=await fs.promises.lstat(root);
        if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())return {...base,status:'unavailable'};
        const dir=path.join(root,'Archives'),dirInfo=await fs.promises.lstat(dir);
        if(!dirInfo.isDirectory()||dirInfo.isSymbolicLink())return {...base,status:'unavailable'};
        const names=await fs.promises.readdir(dir);
        const all=names.filter(n=>DUMP.test(n)).sort().reverse();
        const pairs=new Map();
        for(const name of all.slice(0,1000)){
            try{
                const dump=await fs.promises.lstat(path.join(dir,name)),sha=await fs.promises.lstat(path.join(dir,name+'.sha256'));
                if(!dump.isFile()||dump.isSymbolicLink()||!sha.isFile()||sha.isSymbolicLink()||dump.size<=0||sha.size>512||sha.size<=0)continue;
                const content=(await fs.promises.readFile(path.join(dir,name+'.sha256'),'ascii')).trim();
                if(!/^[0-9a-fA-F]{64}  /.test(content)||content.slice(66)!==name)continue;
                pairs.set(name,dump.size);base.bytes+=dump.size+sha.size;base.archives++;
            }catch(e){if(e.code!=='ENOENT')throw e}
        }
        base.inventoryLimited=all.length>1000;
        try{const flag=await fs.promises.lstat(path.join(root,'retention-14-days.enabled'));base.retentionEnabled=flag.isFile()&&!flag.isSymbolicLink()}catch(e){if(e.code!=='ENOENT')throw e}
        let txt='';
        try{txt=await tailText(path.join(root,'backup.log'))}catch(e){if(e.code!=='ENOENT')throw e}
        // Read only timestamped, fixed summary records; never forward raw log lines.
        let lastKind=null;
        for(const raw of txt.split(/\r?\n/)){
            const m=/^\uFEFF?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (START nitefall backup|FAIL(?: |$)|SUCCESS (nitefall-\d{8}-\d{9}Z\.dump) bytes=(\d+)$)/.exec(raw);
            if(!m)continue;
            const time=Date.parse(m[1]);if(!Number.isFinite(time)||time>now+60000)continue;
            const iso=new Date(time).toISOString();
            if(m[2].startsWith('START')){lastKind='start';base.latestAttempt=iso}
            else if(m[2].startsWith('FAIL')){lastKind='fail';base.latestFailure=iso}
            else {
                lastKind='success';base.latestSuccess=iso;
                base.latestFilePresent=pairs.get(m[3])===Number(m[4]);
            }
        }
        base.status=lastKind==='fail'?'failed':lastKind==='start'?'started':!base.latestSuccess?'unknown':!base.latestFilePresent?'missing':now-Date.parse(base.latestSuccess)>26*3600000?'stale':'ready';
        return base;
    }catch(e){return {...base,status:e.code==='ENOENT'?'not-configured':'unavailable',archives:null,bytes:null}}
}
function cpuTotals(){
    const list=os.cpus();let idle=0,total=0;
    for(const item of list){idle+=item.times.idle;total+=Object.values(item.times).reduce((a,b)=>a+b,0)}
    return {idle,total};
}
function cpuPercent(a,b){const total=b.total-a.total,idle=b.idle-a.idle;return total>0&&idle>=0&&idle<=total?Math.round((total-idle)*1000/total)/10:null}
function createSystemHealth({pool,stats,bansReady,logger,now=Date.now,mono=()=>performance.now(),
    backupRoot=runtimeDirectory('DatabaseBackup'),readBackup=readBackups,intervalMs=SAMPLE_MS}){
    let timer=null,inFlight=null,previousCPU=cpuTotals(),lastDb=null,cache=null,stopped=false;
    const startedAt=new Date(now()).toISOString();
    async function take(){
        if(stopped)return cache;
        if(inFlight)return inFlight;
        inFlight=(async()=>{
            const sampledAt=new Date(now()).toISOString();
            const cpus=cpuTotals(),cpu=cpuPercent(previousCPU,cpus);previousCPU=cpus;
            const total=os.totalmem(),used=Math.max(0,total-os.freemem());
            const mem=process.memoryUsage();
            const system={cpuPercent:cpu,ramUsedBytes:used,ramTotalBytes:total,nodeRssBytes:mem.rss,nodeHeapBytes:mem.heapUsed,uptimeSeconds:Math.floor(process.uptime())};
            const t=mono();
            let database;
            try{
                const result=await pool.query('SELECT pg_database_size(current_database())::text AS size_bytes');
                const rawSize=result.rows[0]?.size_bytes;
                const size=Number(rawSize);
                if(rawSize==null||!Number.isSafeInteger(size)||size<0)throw Error('Invalid size');
                database={status:'online',latencyMs:Math.round(Math.max(0,mono()-t)*10)/10,sizeBytes:size};
                if(lastDb==='unavailable')logger.record('db-probe-recovered');
            }catch(err){
                database={status:'unavailable',latencyMs:null,sizeBytes:null};
                if(lastDb!=='unavailable')logger.record('db-probe-failed',err);
            }
            lastDb=database.status;
            const [backup,logs]=await Promise.all([readBackup(backupRoot,now()),logger.snapshot()]);
            cache={sampledAt,system,database,backup,logs};
            return cache;
        })().catch(err=>{logger.record('monitor-sample-failed',err);return cache}).finally(()=>{inFlight=null});
        return inFlight;
    }
    function snapshot(){
        const live=stats();
        const watchdog=profileFor().name==='beta'?{watchdog:dashboardState(runtimeDirectory('Watchdog'))}:{
            watchdog:profileFor().name==='production'?dashboardState(runtimeDirectory('Watchdog')):dashboardState()
        };
        return {startedAt,timestamp:new Date(now()).toISOString(),sampleIntervalSeconds:intervalMs/1000,
            sampledAt:cache?.sampledAt||null,system:cache?.system||null,database:cache?.database||{status:'checking'},
            backup:cache?.backup||{status:'checking'},logs:cache?.logs||{status:'checking',recent:[]},
            live:{connectedBrowsers:live.connectedBrowsers,onlineSessions:new Set(live.sessionIds||[]).size,waiting:live.waiting,conversations:live.conversations},
            ...watchdog,restrictionReady:!!bansReady()};
    }
    return {snapshot,take,start(){if(timer!==null)return;stopped=false;timer=setInterval(take,intervalMs);timer.unref?.();return take()},stop(){stopped=true;if(timer!==null)clearInterval(timer);timer=null}};
}
module.exports={createSystemHealth,readBackups,cpuPercent};
