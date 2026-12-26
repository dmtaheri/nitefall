'use strict';
// CI-only destructive fixture. Never pass production credentials or .env files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { createSessionStore, hashToken } = require('../sessions');
const { createBlockStore } = require('../blocks');
const { createBanStore } = require('../bans');
const { createAdminStore } = require('../admin-store');
const { createAnalytics, dayKey } = require('../analytics');
const { readAnalytics } = require('../analytics-read');
const { createDatabaseCleanup } = require('../database-cleanup');
const register = require('../matchmaking');
const {profileFor,assertDatabaseIdentity}=require('../runtime-config');

const PORT = Number(process.env.NITEFALL_CI_DATABASE_PORT);
const PASSWORD = 'nitefall-ci-disposable-only';
const roles = ['nitefall_app','nitefall_moderator','nitefall_backup'];
const rootDir = path.resolve(__dirname,'..');
const pools = [];
const results = [];
function connect(user,password) {
    // Explicit connection options rather than PG* or DATABASE_URL variables.
    const pool = new Pool({host:'127.0.0.1',port:PORT,database:'nitefall',user,password,ssl:false,
        connectionTimeoutMillis:5000,statement_timeout:10000,query_timeout:15000,max:4,
        application_name:'nitefall-ci-integration'});
    pools.push(pool);
    return pool;
}
async function one(pool,sql,args){const r=await pool.query(sql,args);assert.equal(r.rows.length,1);return r.rows[0]}
async function count(pool,sql,args){return Number((await one(pool,sql,args)).n)}
async function rejects(pool,sql,args,code){
    await assert.rejects(()=>pool.query(sql,args),e=>e.code===code,
        'Expected PostgreSQL SQLSTATE '+code);
}
async function file(pool,name){return pool.query(fs.readFileSync(path.join(rootDir,name),'utf8'))}
async function phase(name,fn){
    const t=Date.now();
    try{await fn();results.push({name,pass:true,seconds:((Date.now()-t)/1000).toFixed(2)});console.log('PASS:',name)}
    catch(e){results.push({name,pass:false,seconds:((Date.now()-t)/1000).toFixed(2)});console.error('FAIL:',name);throw e}
}
function summary(){
    const passed=results.filter(r=>r.pass).length;
    const lines=['## Nitefall PostgreSQL integration tests','',passed+'/8 checks passed ('+results.length+' executed)','',
        '| Check | Result | Duration |','| --- | --- | --- |',
        ...results.map(r=>'| '+r.name+' | '+(r.pass?'PASS':'FAIL')+' | '+r.seconds+' s |'),
        '', 'Disposable PostgreSQL service, real application roles and synthetic data only.', ''];
    if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n')+'\n');
    console.log(lines.join('\n'));
}
async function freshSession(root,expiryDays){
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    await root.query(`INSERT INTO nitefall.sessions(id,token_hash,created_at,last_seen_at,expires_at)
        VALUES($1,$2,now()+($3::int-7)*interval '1 day',now()+($3::int-1)*interval '1 day',now()+$3::int*interval '1 day')`,
        [id,hashToken(token),expiryDays]);
    return {id,token};
}
function fixtureClient(io,sockets,id,sessionId,pool,blocks,bans){
    const events=[],handlers={};
    const socket={id,data:{sessionId},on:(name,handler)=>{handlers[name]=handler},emit:(name,data)=>events.push([name,data])};
    sockets.set(id,socket);register(io,socket,pool,blocks,bans);
    return {events,join:()=>new Promise(resolve=>handlers['queue:join']({radius:25,lat:39,lon:-77.1,requestId:1,adultConfirmed:true},resolve)),
        report:data=>new Promise(resolve=>handlers['report:submit'](data,resolve)),
        disconnect(){sockets.delete(id);handlers.disconnect()}};
}
async function main(){
    // Hard guard: no local Windows invocation, no default port, no production
    // config/secrets. GitHub starts a fresh service for the standard hosted job.
    assert.equal(process.env.GITHUB_ACTIONS,'true','Only run inside the disposable GitHub Actions job');
    assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted','A GitHub-hosted runner is required');
    assert.equal(process.env.NITEFALL_CI_DATABASE_MODE,'disposable-postgres','Missing disposable fixture flag');
    assert.ok(Number.isInteger(PORT)&&PORT>1024&&PORT<=65535&&PORT!==5432,'Expected dynamically mapped test port; never use 5432');
    assert.equal(process.platform,'linux','Expected the Linux CI runner');
    const root=connect('postgres',PASSWORD);
    let app,mod,backup,store,blocks,bans,admin,a,b,c,reportId,expired,revoked;
    await phase('Fresh isolated database and repeatable migrations',async()=>{
        const info=await one(root,"SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version");
        assert.equal(info.db,'nitefall');assert.equal(info.role,'postgres');assert.ok(info.version>=180000&&info.version<190000,'Expected PostgreSQL 18');
        // Refuse ANY existing app schema, roles, or user-created relations.
        assert.equal(await count(root,"SELECT count(*) AS n FROM pg_namespace WHERE nspname='nitefall'"),0);
        assert.equal(await count(root,"SELECT count(*) AS n FROM pg_roles WHERE rolname LIKE 'nitefall%'"),0);
        assert.equal(await count(root,"SELECT count(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S','f')"),0);
        await file(root,'integration/session-baseline.sql');
        const migrations=['report-setup.sql','block-setup.sql','ban-setup.sql','remove-fingerprints.sql','admin-setup.sql','analytics-setup.sql','backup-setup.sql','database-cleanup-setup.sql'];
        for(let run=0;run<2;run++)for(const name of migrations)await file(root,name);
        const rows=(await root.query("SELECT table_name FROM information_schema.tables WHERE table_schema='nitefall' ORDER BY table_name")).rows.map(r=>r.table_name);
        assert.deepEqual(rows,['analytics_daily','analytics_presence','analytics_regions','bans','blocks','moderation_actions','reports','sessions']);
        // These are generated credentials on the disposable service, not secrets
        // from Daniel's local installation. PostgreSQL password literals are safe
        // here because they consist exclusively of random hex.
        const passwords={};
        for(const role of roles){const pw=randomBytes(24).toString('hex');passwords[role]=pw;await root.query(`ALTER ROLE ${role} PASSWORD '${pw}'`)}
        app=connect(roles[0],passwords[roles[0]]);
        mod=connect(roles[1],passwords[roles[1]]);
        backup=connect(roles[2],passwords[roles[2]]);
        for(const [i,p] of [app,mod,backup].entries()){
            const row=await one(p,'SELECT current_user AS role');
            assert.equal(row.role,roles[i]);
        }
        store=createSessionStore(app);blocks=createBlockStore(app);await blocks.load();bans=createBanStore(app);await bans.refresh();
        admin=createAdminStore(mod,()=>({connectedBrowsers:0,waiting:0,conversations:0,sessionIds:[]}));
    });
    await phase('Environment identity and application role isolation',async()=>{
        const dev=profileFor({NITEFALL_ENV:'development'});
        const prod=profileFor({NITEFALL_ENV:'production'});
        assert.equal((await one(root,'SELECT inet_server_port() AS port')).port,5432,'CI service must listen on internal port 5432');
        await assert.rejects(assertDatabaseIdentity(app,dev),/identity mismatch/);
        await file(root,'environment-development-setup.sql');
        await file(root,'environment-development-setup.sql');
        await assertDatabaseIdentity(app,dev);
        await assertDatabaseIdentity(mod,dev,'nitefall_moderator');
        await assert.rejects(assertDatabaseIdentity(app,prod),/identity mismatch/);
        await rejects(app,"UPDATE nitefall.environment_identity SET environment='production'",undefined,'42501');
        await rejects(mod,"UPDATE nitefall.environment_identity SET environment='production'",undefined,'42501');
        await assert.rejects(()=>backup.query("UPDATE nitefall.environment_identity SET environment='production'"),e=>['25006','42501'].includes(e.code));
        assert.equal((await one(backup,'SELECT environment FROM nitefall.environment_identity')).environment,'development');
        // The production marker script must refuse the development service;
        // roll back its failed explicit transaction using the same client.
        const client=await root.connect();
        try{
            await assert.rejects(file(client,'environment-production-setup.sql'),/Wrong Nitefall database/);
            await client.query('ROLLBACK');
            assert.equal((await one(client,'SELECT environment FROM nitefall.environment_identity')).environment,'development');
        }finally{client.release()}
    });
    await phase('Session hashes, resumption, expiry and revocation',async()=>{
        a=await store.create();b=await store.create();c=await store.create();
        assert.notEqual(a.id,b.id);assert.notEqual(a.token,b.token);
        const row=await one(root,'SELECT token_hash,created_at,expires_at,expires_at=created_at+interval \'7 days\' AS fixed_lifetime FROM nitefall.sessions WHERE id=$1',[a.id]);
        assert.deepEqual(row.token_hash,hashToken(a.token));assert.equal(row.token_hash.length,32);
        assert.notEqual(row.token_hash.toString('base64url'),a.token);
        assert.equal(row.fixed_lifetime,true);
        await root.query("UPDATE nitefall.sessions SET last_seen_at=now()-interval '1 hour' WHERE id=$1",[a.id]);
        const resumed=await store.resume(a.token);
        assert.equal(resumed.id,a.id);assert.equal(+resumed.expires_at,+a.expires_at);
        assert.ok(Date.now()-+(await one(root,'SELECT last_seen_at FROM nitefall.sessions WHERE id=$1',[a.id])).last_seen_at<60000);
        assert.equal(await store.resume('invalid'),null);
        assert.equal(await store.resume(randomBytes(32).toString('base64url')),null);
        expired=await freshSession(root,-2);revoked=await store.create();
        await app.query('UPDATE nitefall.sessions SET revoked_at=now() WHERE id=$1',[revoked.id]);
        assert.equal(await store.resume(expired.token),null);assert.equal(await store.resume(revoked.token),null);
        await rejects(app,"INSERT INTO nitefall.sessions(id,token_hash,expires_at) VALUES($1,$2,now()+interval '7 days')",[randomUUID(),hashToken(a.token)],'23505');
        await rejects(app,"INSERT INTO nitefall.sessions(id,token_hash,expires_at) VALUES($1,$2,now()+interval '7 days')",[randomUUID(),Buffer.alloc(31)],'23514');
        await rejects(app,"INSERT INTO nitefall.sessions(id,token_hash,expires_at) VALUES($1,$2,now()-interval '1 day')",[randomUUID(),randomBytes(32)],'23514');
    });
    await phase('Real report writes, block persistence and constraints',async()=>{
        const sockets=new Map();
        const io={of:()=>({sockets}),to:id=>({emit:(name,data)=>sockets.get(id)?.emit(name,data)})};
        const first=fixtureClient(io,sockets,'a',a.id,app,blocks,bans),second=fixtureClient(io,sockets,'b',b.id,app,blocks,bans),third=fixtureClient(io,sockets,'c',c.id,app,blocks,bans);
        try{
            assert.equal((await first.join()).status,'waiting');
            assert.equal((await second.join()).status,'matched');
            const matchId=first.events.find(e=>e[0]==='match:found')[1].matchId;
            assert.equal((await third.report({matchId,reason:'spam'})).status,'match-expired');
            const response=await first.report({matchId,reason:'spam',block:true});
            assert.equal(response.status,'reported');assert.equal(response.blockStatus,'blocked');reportId=response.reportId;
            assert.equal((await first.report({matchId,reason:'spam'})).status,'already-reported');
            const row=await one(root,'SELECT match_id,reporter_session_id,reported_session_id,reason,status FROM nitefall.reports WHERE id=$1',[reportId]);
            assert.deepEqual(row,{match_id:matchId,reporter_session_id:a.id,reported_session_id:b.id,reason:'spam',status:'pending'});
            assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.reports WHERE match_id=$1',[matchId]),1);
        }finally{first.disconnect();second.disconnect();third.disconnect()}
        const reloaded=createBlockStore(app);await reloaded.load();assert.equal(reloaded.isBlocked(a.id,b.id),true);assert.equal(reloaded.isBlocked(b.id,a.id),true);assert.equal(reloaded.isBlocked(a.id,c.id),false);
        await reloaded.block(a.id,b.id);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.blocks WHERE blocker_session_id=$1 AND blocked_session_id=$2',[a.id,b.id]),1);
        const againA=fixtureClient(io,sockets,'a2',a.id,app,reloaded,bans),againB=fixtureClient(io,sockets,'b2',b.id,app,reloaded,bans);
        try{assert.equal((await againA.join()).status,'waiting');assert.equal((await againB.join()).status,'waiting')}finally{againA.disconnect();againB.disconnect()}
        assert.deepEqual(register.getInternalCounts(),{waiting:0,partners:0,reportTargets:0,skipped:0});
        await rejects(app,'INSERT INTO nitefall.blocks(blocker_session_id,blocked_session_id) VALUES($1,$1)',[a.id],'23514');
        await rejects(app,'INSERT INTO nitefall.blocks(blocker_session_id,blocked_session_id) VALUES($1,$2)',[a.id,randomUUID()],'23503');
        await rejects(app,'INSERT INTO nitefall.reports(id,match_id,reporter_session_id,reported_session_id,reason) VALUES($1,$2,$3,$4,$5)',[randomUUID(),randomUUID(),a.id,b.id,'invalid'],'23514');
    });
    await phase('Moderator bans, report review and transactional audit',async()=>{
        // DAST companion: validate hostile-shaped inputs before SQL execution.
        const beforeBans=await count(root,'SELECT count(*) AS n FROM nitefall.bans');
        const beforeAudit=await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions');
        await assert.rejects(()=>admin.ban({sessionId:"' OR '1'='1",reason:'test',duration:'7'}),e=>e.status===400);
        await assert.rejects(()=>admin.ban({sessionId:b.id,reason:"' OR '1'='1",duration:'7'}),e=>e.status===400);
        await assert.rejects(()=>admin.review({reportId,status:"' OR '1'='1"}),e=>e.status===400);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.bans'),beforeBans);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions'),beforeAudit);
        assert.deepEqual(await admin.ban({sessionId:b.id,reason:'test',duration:'7'}),{status:'banned'});
        await bans.refresh();assert.ok(bans.cached(b.id));assert.ok(await bans.find(b.id));assert.equal(await bans.find(c.id),null);
        const overview=await admin.overview();
        assert.equal(overview.stats.active_bans,1);assert.equal(overview.stats.pending_reports,1);
        assert.ok(overview.sessions.every(s=>!Object.hasOwn(s,'token_hash')));
        assert.deepEqual(await admin.review({reportId,status:'actioned'}),{status:'reviewed'});
        assert.equal((await one(root,'SELECT status FROM nitefall.reports WHERE id=$1',[reportId])).status,'actioned');
        assert.deepEqual(await admin.lift({sessionId:b.id}),{status:'lifted'});
        await bans.refresh();assert.equal(bans.cached(b.id),null);assert.equal(await bans.find(b.id),null);
        assert.deepEqual(await admin.ban({sessionId:c.id,reason:'test',duration:'indefinite'}),{status:'banned'});
        await bans.refresh();assert.deepEqual(bans.cached(c.id),{expiresAt:null});
        assert.deepEqual(await admin.lift({sessionId:c.id}),{status:'lifted'});
        await assert.rejects(()=>admin.ban({sessionId:expired.id,reason:'test',duration:'7'}),e=>e.status===404);
        const auditCount=await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions');
        assert.equal(auditCount,5);
        await root.query("INSERT INTO nitefall.bans(session_id,reason,created_at,expires_at) VALUES($1,'test',now()-interval '4 days',now()-interval '3 days')",[expired.id]);
        await bans.refresh();
        assert.equal(bans.cached(expired.id),null);
        assert.equal(await bans.find(expired.id),null);
        // Inject a real PostgreSQL privilege failure at the audit INSERT, not
        // a mock. The preceding ban and report update must both roll back.
        const cols='(id, action, session_id, report_id, reason, expires_at)';
        await root.query('REVOKE INSERT '+cols+' ON nitefall.moderation_actions FROM nitefall_moderator');
        try{
            await assert.rejects(()=>admin.ban({sessionId:a.id,reason:'test',duration:'7'}),e=>e.code==='42501');
            assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.bans WHERE session_id=$1',[a.id]),0);
            await assert.rejects(()=>admin.review({reportId,status:'dismissed'}),e=>e.code==='42501');
            assert.equal((await one(root,'SELECT status FROM nitefall.reports WHERE id=$1',[reportId])).status,'actioned');
            assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions'),auditCount);
        }finally{await root.query('GRANT INSERT '+cols+' ON nitefall.moderation_actions TO nitefall_moderator')}
    });
    await phase('Analytics writes, aggregation, deduplication and retention',async()=>{
        const now=Date.now(),day=dayKey(now);
        await root.query("INSERT INTO nitefall.analytics_daily(day,peak_online) VALUES($1::date-42,1)",[day]);
        await root.query("INSERT INTO nitefall.analytics_presence(day,session_id,device) VALUES($1::date-42,$2,'unknown')",[day,a.id]);
        await root.query("INSERT INTO nitefall.analytics_regions(day,region,searches) VALUES($1::date-42,'Old CI fixture',1)",[day]);
        let monotonic=0;
        const analytics=createAnalytics(app,{now:()=>now,mono:()=>monotonic,onError:e=>{throw e}});
        const devices=new Map([['a',{data:{sessionId:a.id,sessionExpiresAt:now+60000},request:{headers:{'user-agent':'iPhone'}}}],['b',{data:{sessionId:b.id,sessionExpiresAt:now+60000},request:{headers:{'user-agent':'Windows'}}}]]);
        analytics.observe(devices);
        analytics.searchStart('a',{lat:39,lon:-77.1});analytics.searchStart('b',{lat:39,lon:-77.1});
        monotonic=1000;analytics.matchStart('m','a','b');monotonic=4000;analytics.matchEnd('m');
        await analytics.flush();
        analytics.observe(devices);analytics.searchStart('a',{lat:39,lon:-77.1});analytics.searchEnd('a',false);
        await analytics.flush();
        const stats=await readAnalytics(mod,7,now);
        assert.equal(stats.daily.length,7);assert.equal(stats.summary.unique_sessions,2);assert.equal(stats.summary.peak,2);
        assert.equal(stats.summary.matches,1);assert.equal(stats.summary.matched,2);assert.equal(stats.summary.abandoned,1);
        assert.equal(stats.summary.wait_seconds,1);assert.equal(stats.summary.duration_seconds,3);
        assert.equal(stats.devices.reduce((n,d)=>n+d.session_days,0),2);
        assert.equal(stats.regions.reduce((n,r)=>n+Number(r.searches),0),3);
        for(const table of ['analytics_daily','analytics_presence','analytics_regions'])assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.'+table+' WHERE day<$1::date-41',[day]),0);
    });
    await phase('Cleanup removes only eligible expired sessions and blocks',async()=>{
        // Existing real rollback-only SQL regression covers all protected cases.
        await file(root,'database-cleanup-test.sql');
        const old=await freshSession(root,-40),active=await store.create();
        await blocks.block(old.id,active.id);assert.equal(blocks.isBlocked(old.id,active.id),true);
        // Simulate concurrent block writes and require the DB to fail fast.
        const locker=await root.connect();
        try{
            await locker.query('BEGIN');
            await locker.query('LOCK TABLE nitefall.blocks IN ROW EXCLUSIVE MODE');
            await rejects(app,'SELECT * FROM nitefall.cleanup_expired_sessions()',undefined,'55P03');
        }finally{try{await locker.query('ROLLBACK')}finally{locker.release()}}
        const cleanup=createDatabaseCleanup(app,blocks,{log:()=>{},onError:code=>{throw Error(code)}});
        try{assert.deepEqual(await cleanup.start(),{sessions:1,blocks:1})}finally{await cleanup.stop()}
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.sessions WHERE id=$1',[old.id]),0);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.blocks WHERE blocker_session_id=$1',[old.id]),0);
        assert.equal(blocks.isBlocked(old.id,active.id),false);
        for(const session of [a,b,c,expired,revoked,active])assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.sessions WHERE id=$1',[session.id]),1);
    });
    await phase('Least privilege and read-only backup login',async()=>{
        for(const role of roles){
            const r=await one(root,'SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=$1',[role]);
            assert.ok(Object.values(r).every(v=>v===false));
        }
        await rejects(app,'SELECT reason FROM nitefall.reports',undefined,'42501');
        await rejects(app,'DELETE FROM nitefall.sessions WHERE id=$1',[a.id],'42501');
        await rejects(app,"UPDATE nitefall.bans SET reason='other' WHERE session_id=$1",[b.id],'42501');
        await rejects(mod,'SELECT token_hash FROM nitefall.sessions',undefined,'42501');
        await rejects(mod,"UPDATE nitefall.analytics_daily SET peak_online=0",undefined,'42501');
        await rejects(mod,'SELECT * FROM nitefall.cleanup_expired_sessions()',undefined,'42501');
        assert.equal((await one(backup,'SHOW default_transaction_read_only')).default_transaction_read_only,'on');
        assert.ok(await count(backup,'SELECT count(*) AS n FROM nitefall.sessions')>=1);
        for(const table of ['sessions','reports','blocks','bans','moderation_actions','analytics_daily','analytics_presence','analytics_regions'])await backup.query('SELECT * FROM nitefall.'+table+' LIMIT 0');
        // Read-only default and actual absence of write grants (not just a setting).
        assert.equal((await one(root,"SELECT has_table_privilege('nitefall_backup','nitefall.sessions','INSERT') AS allowed")).allowed,false);
        assert.equal((await one(root,"SELECT has_function_privilege('nitefall_backup','nitefall.cleanup_expired_sessions()','EXECUTE') AS allowed")).allowed,false);
        await assert.rejects(()=>backup.query('DELETE FROM nitefall.sessions WHERE id=$1',[a.id]),e=>['25006','42501'].includes(e.code));
        await rejects(backup,'SELECT * FROM nitefall.cleanup_expired_sessions()',undefined,'42501');
    });
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1}).finally(async()=>{
    await Promise.all(pools.map(p=>p.end()));
    summary();
});
