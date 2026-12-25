'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {createEventLog,safeCode}=require('../event-log');
const {createSystemHealth,readBackups,cpuPercent}=require('../system-health');
const {createAdminServer}=require('../admin-server');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-monitor-test-'));
const day=86400000;
let clock=Date.parse('2026-12-25T17:00:00Z');
const logdir=path.join(root,'logs');
const bdir=path.join(root,'backup'),archives=path.join(bdir,'Archives');
const stamp='nitefall-20261225-160000000Z.dump';
async function main(){
 try {
    fs.mkdirSync(logdir);fs.writeFileSync(path.join(logdir,'unrelated.log'),'keep');
    fs.writeFileSync(path.join(logdir,'nitefall-2026-12-01.log'),'expired');
    let logger=createEventLog({directory:logdir,now:()=>clock});
    assert.equal(logger.record('server-started'),true);
    assert.equal(fs.existsSync(path.join(logdir,'nitefall-2026-12-01.log')),false);
    assert.equal(fs.existsSync(path.join(logdir,'unrelated.log')),true);
    assert.equal(logger.record('db-connection-error',Object.assign(new Error('NEVER_PERSIST_PASSWORD'),{code:'ECONNREFUSED',secret:'NEVER_PERSIST_TOKEN'})),true);
    assert.equal(logger.record('db-connection-error','ECONNREFUSED'),false);
    assert.equal(logger.record('cleanup-success',null,{sessions:3,blocks:2,sessionId:'NEVER_PERSIST_ID'}),true);
    assert.equal(logger.record('unknown-user-event','secret'),false);
    assert.equal(safeCode({code:'my-private-secret'}),'unknown');
    let snapshot=await logger.snapshot();
    assert.equal(snapshot.errors,1);assert.equal(snapshot.suppressed,1);assert.equal(snapshot.latestCleanup.sessions,3);
    assert.ok(!JSON.stringify(snapshot).includes('NEVER_PERSIST'));
    const file=path.join(logdir,'nitefall-2026-12-25.log');
    assert.ok(!fs.readFileSync(file,'utf8').includes('NEVER_PERSIST'));
    // Inject an extra field into a local fixture; snapshot reconstructs safe fields.
    fs.appendFileSync(file,JSON.stringify({time:new Date(clock).toISOString(),event:'server-started',level:'info',raw:'NEVER_PERSIST'})+'\n');
    logger=createEventLog({directory:logdir,now:()=>clock});
    snapshot=await logger.snapshot();assert.equal(snapshot.errors,1);assert.equal(snapshot.latestCleanup.blocks,2);assert.ok(!JSON.stringify(snapshot).includes('NEVER_PERSIST'));
    const capped=createEventLog({directory:path.join(root,'capped'),now:()=>clock,maxBytes:160});
    assert.ok(capped.record('server-started'));for(let i=0;i<10;i++)capped.record('server-started');
    assert.ok((await capped.snapshot()).bytes<=160);
    // Restore-test backup summary fixture; actual dump content is fictional here.
    fs.mkdirSync(archives,{recursive:true});
    fs.writeFileSync(path.join(archives,stamp),'data');
    fs.writeFileSync(path.join(archives,stamp+'.sha256'),'a'.repeat(64)+'  '+stamp+'\r\n');
    fs.writeFileSync(path.join(archives,'nitefall-20261225-163000000Z.dump.partial'),'partial');
    fs.writeFileSync(path.join(bdir,'retention-14-days.enabled'),'');
    const bl=path.join(bdir,'backup.log');
    fs.writeFileSync(bl,'\uFEFF2026-12-25T15:59:00.1234567Z START nitefall backup\r\n2026-12-25T16:00:00.1234567Z SUCCESS '+stamp+' bytes=4\r\n');
    let b=await readBackups(bdir,clock);assert.equal(b.status,'ready');assert.equal(b.archives,1);assert.equal(b.latestFilePresent,true);assert.ok(b.retentionEnabled);
    assert.equal((await readBackups(bdir,clock+2*day)).status,'stale');
    fs.appendFileSync(bl,'2026-12-25T16:30:00.0000000Z FAIL SECRET_THAT_MUST_NOT_LEAK\r\n');
    b=await readBackups(bdir,clock);assert.equal(b.status,'failed');assert.ok(!JSON.stringify(b).includes('SECRET_THAT'));
    fs.appendFileSync(bl,'2026-12-25T16:31:00Z START nitefall backup\n');
    assert.equal((await readBackups(bdir,clock)).status,'started');
    fs.appendFileSync(bl,'2026-12-25T16:32:00Z SUCCESS '+stamp+' bytes=4\n');
    fs.unlinkSync(path.join(archives,stamp+'.sha256'));
    assert.equal((await readBackups(bdir,clock)).status,'missing');
    assert.equal((await readBackups(path.join(root,'missing'),clock)).status,'not-configured');
    assert.equal(cpuPercent({total:100,idle:50},{total:200,idle:75}),75);
    let fail=false,calls=0,live={connectedBrowsers:2,sessionIds:['a','a','b'],waiting:0,conversations:1};
    const health=createSystemHealth({pool:{async query(sql){calls++;assert.match(sql,/pg_database_size/);if(fail)throw Object.assign(new Error('DATABASE_SECRET'),{code:'ECONNREFUSED'});return {rows:[{size_bytes:'123456'}]}}},
        now:()=>clock,stats:()=>live,bansReady:()=>!fail,logger,backupRoot:bdir,intervalMs:30000});
    assert.equal(health.snapshot().database.status,'checking');
    await Promise.all([health.take(),health.take()]);assert.equal(calls,1);
    let h=health.snapshot();assert.equal(h.database.status,'online');assert.equal(h.database.sizeBytes,123456);assert.equal(h.live.onlineSessions,2);
    assert.ok(!JSON.stringify(h).includes('"sessionIds"'));
    fail=true;clock+=30000;await health.take();h=health.snapshot();assert.equal(h.database.status,'unavailable');assert.ok(!h.restrictionReady);assert.ok(h.logs.recent.some(x=>x.event==='db-probe-failed'));
    fail=false;clock+=30000;await health.take();h=health.snapshot();assert.equal(h.database.status,'online');assert.ok(h.logs.recent.some(x=>x.event==='db-probe-recovered'));
    health.stop();
    assert.ok(!JSON.stringify(h).includes('DATABASE_SECRET'));
    const port=34119,origin='http://127.0.0.1:'+port,password='private-test-password';
    const server=createAdminServer({port,password,store:{systemHealth:()=>health.snapshot(),overview:()=>{throw Error('database down')}}});
    await new Promise((r,j)=>{server.once('error',j);server.listen(port,'127.0.0.1',r)});
    try{
        assert.equal((await fetch(origin+'/api/system-health')).status,401);
        assert.equal((await fetch(origin+'/api/system-health',{headers:{'X-Forwarded-For':'203.0.113.1'}})).status,403);
        const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'},body:JSON.stringify({password})});
        assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
        const res=await fetch(origin+'/api/system-health',{headers:{Cookie:cookie}});assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');assert.equal((await res.json()).database.sizeBytes,123456);
    }finally{await new Promise(r=>server.close(r))}
    const admin=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8');
    const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
    assert.ok(html.includes('data-tab="system-health"'));
    assert.ok(admin.includes("if(activeTab==='system-health'){await loadSystemHealth();return}"));
    const part=admin.slice(admin.indexOf('let healthTicket=0;'),admin.indexOf("$('login-form').addEventListener"));
    const output={},tables={};
    const $=id=>output[id]||(output[id]={children:[],replaceChildren(){this.children=[]},append(x){this.children.push(x)}});
    const context={$:id=>$(id),fmt:v=>v==null?'—':String(v),dt:v=>v||'—',label:v=>String(v||'—'),pill:(text)=>text,table:(id,cols,rows)=>tables[id]=rows,
        element:(tag,text)=>({tag,text,children:[],append(...a){this.children.push(...a)}}),result:h};
    vm.runInNewContext(part+'\nrenderSystemHealth(result)',context);
    assert.equal(output['health-metrics'].children.length,12);assert.ok(tables['health-backups'].length>=6);assert.ok(tables['health-events'].length>0);
    console.log('PASS: bounded rotating private logs, restart persistence, sanitized events, backup status/retention/failure, resource and DB probes, authenticated health route and dashboard rendering.');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
