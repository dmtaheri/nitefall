'use strict';
const { readAnalytics } = require('./analytics-read');
const {readDashboard:readDast}=require('./dast-status');
const {readDashboard:readSast}=require('./sast-scan');
const {readDashboard:readSecretScan}=require('./secret-scan');
const { readAuditStatus } = require('./dependency-audit');
const {readDashboard:readMigrations}=require('./database-migrations');
const {dashboard:readAlerts}=require('./production-alerts');
const {readResults}=require('./load-test-results');
const {readReleaseManagement}=require('./release-management');
const { randomUUID } = require('node:crypto');
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const reasons = new Set(['rule_violation','safety','test','other']);
const durations = new Set(['1','7','30','indefinite']);
const statuses = new Set(['pending','dismissed','actioned']);
const active = 'lifted_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())';
function problem(status,message){return Object.assign(new Error(message),{status});}

function createAdminStore(pool, stats, securitySnapshot, connectionSnapshot, schedule, onScheduleChange, healthSnapshot,{allowScheduleOverride=true,allowBetaTest=false,readScheduleActivity=async()=>({status:'ready',betaActivity:[]})}={}){
    async function transaction(fn){
        const client=await pool.connect();
        try { await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result; }
        catch(err){try{await client.query('ROLLBACK')}catch{}throw err}
        finally{client.release();}
    }
    async function audit(client,action,sessionId,reportId,reason,expiresAt){
        await client.query('INSERT INTO nitefall.moderation_actions (id,action,session_id,report_id,reason,expires_at) VALUES ($1,$2,$3,$4,$5,$6)',
            [randomUUID(),action,sessionId,reportId,reason,expiresAt]);
    }
    return {
        analytics(days){return readAnalytics(pool,days)},
        security(){return {...securitySnapshot(),dependencyAudit:readAuditStatus(),secretScan:readSecretScan()}},
        connections(){return connectionSnapshot()},
        systemHealth(){return healthSnapshot()},
        dast(){return readDast()},
        sast(){return readSast()},
        migrations(){return readMigrations(pool)},
        alerts(){return readAlerts()},
        releases(){return readReleaseManagement()},
        loadTests(){return readResults()},
        schedule(){return {...schedule.snapshot(),scheduleMode:allowBetaTest?'beta':allowScheduleOverride?'development':'disabled'}},
        async scheduleActivity(){const result=await readScheduleActivity();return {status:result.status,events:result.betaActivity}},
        setSchedule(data){
            if(data?.action==='start-beta'||data?.action==='stop-beta'){
                if(!allowBetaTest)throw problem(409,'Private beta testing is not configured.');
                if(data.action==='start-beta'){
                    if(Object.keys(data).length!==2||!['15','30','60'].includes(data.minutes))throw problem(400,'Choose 15, 30 or 60 minutes.');
                    schedule.startBetaTest(Number(data.minutes));
                }else{
                    if(Object.keys(data).length!==1)throw problem(400,'Invalid stop request.');
                    schedule.stopBetaTest();
                }
                return onScheduleChange();
            }
            if(allowBetaTest||!allowScheduleOverride)throw problem(409,'Test override is available only in development.');
            if(typeof data?.enabled!=='boolean'||Object.keys(data).length!==1)throw problem(400,'Choose a valid test override.');
            schedule.setOverride(data.enabled);
            return onScheduleChange();
        },
        async overview(){
            const [counts,reports,sessions,bans,actions]=await Promise.all([
                pool.query("SELECT (SELECT count(id)::int FROM nitefall.reports WHERE status='pending') AS pending_reports, (SELECT count(session_id)::int FROM nitefall.bans WHERE "+active+") AS active_bans"),
                pool.query("SELECT id,reporter_session_id,reported_session_id,reason,status,created_at,reviewed_at FROM nitefall.reports ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END,created_at DESC LIMIT 100"),
                pool.query('SELECT id,created_at,last_seen_at,expires_at,revoked_at FROM nitefall.sessions ORDER BY last_seen_at DESC LIMIT 100'),
                pool.query('SELECT session_id,reason,created_at,expires_at,lifted_at,('+active+') AS active FROM nitefall.bans ORDER BY ('+active+') DESC,created_at DESC LIMIT 100'),
                pool.query('SELECT id,action,session_id,report_id,reason,expires_at,created_at FROM nitefall.moderation_actions ORDER BY created_at DESC LIMIT 100')
            ]);
            const live=stats();
            const online=new Set(live.sessionIds||[]);
            return {stats:{connectedBrowsers:live.connectedBrowsers,onlineSessions:online.size,waiting:live.waiting,conversations:live.conversations,
                    ...counts.rows[0],database:'online',timestamp:new Date().toISOString()},
                reports:reports.rows,sessions:sessions.rows.map(s=>({...s,online:online.has(s.id),locationSource:live.locationSources?.[s.id]||null})),bans:bans.rows,actions:actions.rows};
        },
        async ban(data){
            if(!uuid(data?.sessionId)||Object.keys(data).length!==3||!reasons.has(data.reason)||!durations.has(data.duration))throw problem(400,'Choose a valid session, reason and duration.');
            return transaction(async c=>{
                const days=data.duration==='indefinite'?null:Number(data.duration);
                const result=await c.query(
                    'INSERT INTO nitefall.bans (session_id,reason,created_at,expires_at,lifted_at) '+
                    "SELECT id,$2,NOW(),CASE WHEN $3::int IS NULL THEN NULL ELSE NOW()+($3::int * interval '1 day') END,NULL FROM nitefall.sessions "+
                    'WHERE id=$1 AND revoked_at IS NULL AND expires_at>NOW() '+
                    'ON CONFLICT (session_id) DO UPDATE SET reason=EXCLUDED.reason,created_at=EXCLUDED.created_at,expires_at=EXCLUDED.expires_at,lifted_at=NULL '+
                    'RETURNING session_id,expires_at',[data.sessionId,data.reason,days]);
                if(!result.rows.length)throw problem(404,'Session is missing or expired.');
                const row=result.rows[0];
                await audit(c,'ban',row.session_id,null,data.reason,row.expires_at);
                return {status:'banned'};
            });
        },
        async lift(data){
            if(!uuid(data?.sessionId)||Object.keys(data).length!==1)throw problem(400,'Choose a valid session.');
            return transaction(async c=>{
                const result=await c.query('UPDATE nitefall.bans SET lifted_at=NOW() WHERE session_id=$1 AND '+active+' RETURNING session_id',[data.sessionId]);
                if(!result.rows.length)throw problem(409,'No active ban remains.');
                await audit(c,'lift',data.sessionId,null,null,null);
                return {status:'lifted'};
            });
        },
        async review(data){
            if(!uuid(data?.reportId)||Object.keys(data).length!==2||!statuses.has(data.status))throw problem(400,'Choose a valid report and status.');
            return transaction(async c=>{
                const result=await c.query("UPDATE nitefall.reports SET status=$2,reviewed_at=CASE WHEN $2='pending' THEN NULL ELSE NOW() END WHERE id=$1 AND status<>$2 RETURNING id,reported_session_id",
                    [data.reportId,data.status]);
                if(!result.rows.length)throw problem(409,'Report missing or already has that status.');
                await audit(c,'report-'+data.status,result.rows[0].reported_session_id,data.reportId,null,null);
                return {status:'reviewed'};
            });
        }
    };
}
module.exports={createAdminStore};
