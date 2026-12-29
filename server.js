'use strict';

const {readRuntimeConfig,assertDatabaseIdentity}=require('./runtime-config');
let config;
try{config=readRuntimeConfig()}catch{
    console.error('Invalid Nitefall environment configuration. Use the matching environment file and database port.');
    process.exit(1);
}
const {configureEventLog,logEvent,safeCode}=require('./event-log');
const {createSystemHealth}=require('./system-health');
const {createLiveness}=require('./watchdog-liveness');
const {databaseReady,publicHealth,installProductionReadiness}=require('./production-readiness');
const watchdogToken=process.env.NITEFALL_WATCHDOG_TOKEN;
let watchdogShutdown=()=>process.exit(0);
if(watchdogToken&&process.connected){
    process.on('disconnect',()=>process.exit(1));
    process.on('message',msg=>{if(msg?.type==='nitefall-watchdog-stop')watchdogShutdown()});
}
// Private IPC from the production release controller, never an HTTP endpoint.
const managedProduction=config.name==='production'&&process.env.NITEFALL_PRODUCTION_CONTROLLER==='1'&&process.connected;
const managedBeta=config.name==='beta'&&process.env.NITEFALL_BETA_CONTROLLER==='1';
const managed=managedProduction||managedBeta;
let betaStopping=false,betaStarted=false;
if(managedProduction){
    process.on('disconnect',()=>watchdogShutdown());
    process.on('message',msg=>{if(msg?.type==='production-controller-stop')watchdogShutdown()});
}
if(managedBeta){
    const stopBeta=()=>{betaStopping=true;if(betaStarted)watchdogShutdown();};
    process.on('disconnect',stopBeta);
    process.on('message',msg=>{if(msg?.type==='beta-controller-stop')stopBeta()});
}
const eventLog=configureEventLog();
// Observe fatal exceptions without intercepting Node's normal shutdown.
process.on('uncaughtExceptionMonitor',err=>logEvent('uncaught-exception',err));
const express = require('express');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const { installSessions } = require('./sessions');
const registerMatchmaking = require('./matchmaking');
const { createBlockStore } = require('./blocks');
const { createBanStore, enforceBans } = require('./bans');
const { createAdminStore } = require('./admin-store');
const { createAdminServer } = require('./admin-server');
const { createAnalytics } = require('./analytics');
const { createFridaySchedule } = require('./friday-schedule');
const { createDatabaseCleanup } = require('./database-cleanup');
const { publicRequest,transportAllowed,attachEngineSecurity,attachPacketSecurity,revalidateConnectedSessions,genericHttpError }=require('./security');
const { createConnectionStats } = require('./connection-stats');
const { createRateLimits } = require('./rate-limits');
const { createLocationService, cities } = require('./location-validation');
const {createBetaAccess,createBetaGate,createBetaTurn}=require('./cloudflare-beta');
const beta=config.beta;
const authenticateAccess=createBetaAccess(beta);

const PORT = config.publicPort;

const pool = new Pool({
    ...config.db,
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    statement_timeout: 5000
});
pool.on('error', err => {logEvent('db-connection-error',err);console.error('Database connection error:',safeCode(err));});

const metricsPool = new Pool({...config.db,max:1,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:5000});
metricsPool.on('error',err=>{logEvent('analytics-connection-error',err);console.error('Analytics connection error:',safeCode(err));});
const analytics=createAnalytics(metricsPool);
const blocks = createBlockStore(pool);
const bans = createBanStore(pool);
const cleanup = createDatabaseCleanup(pool, blocks);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy',false);
const server = http.createServer({maxHeaderSize:16384,requestTimeout:20000,headersTimeout:10000},app);
server.maxHeadersCount=80;
server.keepAliveTimeout=5000;
const limits=createRateLimits();
const connections=createConnectionStats();
const allowBetaTest=Boolean(beta)&&beta.host.startsWith('beta.');
const schedule=createFridaySchedule({allowBetaTest,onBetaEvent:(event,details)=>eventLog.record(event,null,details)});
const attachBetaTurn=createBetaTurn(beta,schedule);
const locations=createLocationService({limits,beta,allowDevelopment:config.name==='development'});
const io = new Server(server, {
    maxHttpBufferSize:131072,
    perMessageDeflate:false,
    allowRequest: (req, callback) => {
        if(!transportAllowed(req)){limits.record('handshake','origin-rejected');return callback(null,false)}
        const budget=limits.take('handshake');
        if(!budget.allowed)return callback(null,false);
        if(io.engine.clientsCount>=200){limits.record('handshake','capacity');return callback(null,false)}
        return callback(null,true);
    }
});
attachEngineSecurity(io,limits,authenticateAccess);
const systemHealth=createSystemHealth({pool,stats:()=>registerMatchmaking.getStats(io),bansReady:()=>bans.isReady(),logger:eventLog});
server.on('error',err=>{
    logEvent('public-listener-error',err);
    console.error('Public listener failed:',safeCode(err));
    systemHealth.stop();
    process.exit(1);
});
// Transport errors can be opaque across polling/WebSocket. Count only a
// confirmed oversized WebSocket error, never guess from generic disconnects.
io.engine.on('connection',conn=>{
    conn.on('error',err=>{
        if(err?.code==='WS_ERR_UNSUPPORTED_MESSAGE_LENGTH')limits.record('socket','oversized');
    });
});

// Apply header/origin/method/body restrictions before any public route.
app.use(createBetaGate(beta,{authenticateAccess}));
app.use((req,res,next)=>publicRequest(req,res,next,limits));
app.use(createLiveness(watchdogToken));
// Bound Express traffic independently of Engine.IO polling/WebSocket traffic.
app.use((req,res,next)=>{
    const budget=limits.take('http');
    if(budget.allowed)return next();
    res.set('Cache-Control','no-store');
    res.set('Retry-After',String(Math.ceil(budget.retryAfterMs/1000)));
    return res.status(429).json({error:'try-again-later',retryAfterMs:budget.retryAfterMs});
});
installSessions(app, io, pool, bans, limits);

// Serve only public frontend files; credentials never reside in public.
app.use(express.static(path.join(__dirname, 'public'),{dotfiles:'deny',redirect:false,index:'index.html',cacheControl:false}));

app.get('/api/location/cities', (req,res)=>res.json({cities}));

const checkDatabase=()=>databaseReady(pool,bans);
app.get('/api/health',publicHealth(limits,checkDatabase,config.name,()=>io.of('/').sockets.size));

app.use((req,res)=>res.status(404).json({error:'not-found'}));
app.use(genericHttpError);

let lastScheduleKey='',lastSchedulePush=0;
function publishSchedule(force=false){
    const state=schedule.snapshot();
    registerMatchmaking.drainClosedQueue(io,analytics,state);
    attachBetaTurn.enforce(io.of('/').sockets.values(),state);
    const key=JSON.stringify([state.start,state.scheduledOpen,state.testUntil,state.matchingOpen,state.betaTestId]);
    if(force||key!==lastScheduleKey||state.serverNow-lastSchedulePush>=15000){
        lastScheduleKey=key;lastSchedulePush=state.serverNow;
        io.emit('session:schedule',state);
    }
    return state;
}
io.on('connection', socket => {
    console.log('Client connected');

    // Expiry is fixed, not extended on refresh. End the socket at expiry.
    const remaining = socket.data.sessionExpiresAt - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
        socket.disconnect(true);
        return;
    }
    attachPacketSecurity(socket,limits);
    attachBetaTurn(socket);
    locations.attach(socket);
    registerMatchmaking(io, socket, pool, blocks, bans, analytics, limits, locations, connections, schedule);
    socket.emit('session:schedule',schedule.snapshot());
    analytics.observe(io.of('/').sockets);
    const expiry = setTimeout(() => {
        socket.disconnect(true);
    }, remaining);
    expiry.unref?.();

    socket.on('disconnect', () => {
        analytics.observe(io.of('/').sockets);
        clearTimeout(expiry);
        console.log('Client disconnected');
    });
});

let betaAdminServer,betaAdminPool;
async function startPrivateAdmin() {
    const password = process.env.NITEFALL_ADMIN_PASSWORD;
    const dbPassword = process.env.NITEFALL_ADMIN_DB_PASSWORD;
    if (!password || !dbPassword) {
        console.log('Private admin disabled: admin credentials not configured.');
        return;
    }
    const adminPool = new Pool({...config.db,user:'nitefall_moderator',password:dbPassword,max:3,
        connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:5000});
    adminPool.on('error', err=>{logEvent('admin-db-error',err);console.error('Admin database connection error:',safeCode(err));});
    try {
        // Validate distinct credentials and restricted schema without exposing tokens.
        await assertDatabaseIdentity(adminPool,config,'nitefall_moderator');
        await adminPool.query('SELECT id, last_seen_at FROM nitefall.sessions LIMIT 0');
        await adminPool.query('SELECT id, status FROM nitefall.reports LIMIT 0');
        await adminPool.query('SELECT session_id, reason FROM nitefall.bans LIMIT 0');
        await adminPool.query('SELECT id FROM nitefall.moderation_actions LIMIT 0');
        const store=createAdminStore(adminPool,()=>registerMatchmaking.getStats(io),()=>limits.snapshot(),()=>({...connections.snapshot(),betaRelayEnabled:Boolean(beta)}),schedule,()=>publishSchedule(true),()=>systemHealth.snapshot(),{allowScheduleOverride:config.allowOverride,allowBetaTest,
            readScheduleActivity:()=>eventLog.snapshot()});
        const privateServer=createAdminServer({password,store,port:config.adminPort,cookieName:config.adminCookie});
        if(managedBeta){betaAdminServer=privateServer;betaAdminPool=adminPool;}
        privateServer.on('error',err=>{
            logEvent('admin-listener-error',err);
            console.error('Private admin listener unavailable:',safeCode(err));
            adminPool.end().catch(()=>{});
        });
        privateServer.listen(config.adminPort,'127.0.0.1',()=>{logEvent('admin-started');console.log(`Private admin dashboard: http://127.0.0.1:${config.adminPort} (local computer only)`);});
    } catch(err) {
        logEvent('admin-start-failed',err);
        console.error('Private admin unavailable:',safeCode(err));
        await adminPool.end().catch(()=>{});
    }
}

async function start() {
    if(managedBeta)await require('./beta-owner-ipc').waitForBetaOwner(process,'beta-application-owned');
    // Never read or write data until its protected environment identity is verified.
    await assertDatabaseIdentity(pool,config);
    await assertDatabaseIdentity(metricsPool,config);
    // Refuse to start if the restricted account cannot access the session table.
    await pool.query('SELECT id FROM nitefall.sessions LIMIT 0');
    const reportCheck = await pool.query(
        "SELECT bool_and(has_column_privilege('nitefall.reports', col, 'INSERT')) AS ready " +
        "FROM unnest(ARRAY['id','match_id','reporter_session_id','reported_session_id','reason']) AS t(col)"
    );
    if (!reportCheck.rows[0]?.ready)
        throw Object.assign(new Error('Report schema or privileges missing'), { code: 'REPORTS_SCHEMA_REQUIRED' });
    const blockCheck = await pool.query(
        "SELECT has_column_privilege('nitefall.blocks', 'blocker_session_id', 'INSERT') " +
        "AND has_column_privilege('nitefall.blocks', 'blocked_session_id', 'INSERT') AS ready"
    );
    if (!blockCheck.rows[0]?.ready)
        throw Object.assign(new Error('Block schema or privileges missing'), { code: 'BLOCKS_SCHEMA_REQUIRED' });
    await pool.query('SELECT day FROM nitefall.analytics_daily LIMIT 0');
    await pool.query('SELECT day FROM nitefall.analytics_presence LIMIT 0');
    await pool.query('SELECT day FROM nitefall.analytics_regions LIMIT 0');
    const cleanupCheck=await pool.query("SELECT has_function_privilege(current_user, 'nitefall.cleanup_expired_sessions()', 'EXECUTE') AS ready");
    if(!cleanupCheck.rows[0]?.ready)throw Object.assign(new Error('Cleanup permission missing'),{code:'CLEANUP_SCHEMA_REQUIRED'});
    await blocks.load();
    await bans.refresh();
    if(managedBeta&&(betaStopping||!process.connected))throw Error('Beta release controller stopped during startup');
    // Refresh administrator changes without a restart. Do not overlap polls.
    let polling = false;
    const poll = setInterval(async () => {
        if (polling) return;
        polling = true;
        try {
            await bans.refresh();
            enforceBans(io, bans);
            await revalidateConnectedSessions(io,pool);
        } catch (err) {
            logEvent('restriction-enforcement-failed',err);
            console.error('Ban/session enforcement unavailable:',safeCode(err));
            // Fail closed: no new matching while the restriction store is unavailable.
            io.disconnectSockets(true);
        } finally { polling = false; }
    }, 3000);
    poll.unref();
    analytics.observe(io.of('/').sockets);
    await analytics.flush();
    const sample=setInterval(()=>{analytics.observe(io.of('/').sockets);analytics.flush();limits.sweep();locations.sweep()},5000);
    sample.unref();
    const schedulePoll=setInterval(publishSchedule,1000);schedulePoll.unref();
    server.on('close', () => {clearInterval(poll);clearInterval(sample);clearInterval(schedulePoll);cleanup.stop();systemHealth.stop();});
    let stopping=false;
    async function shutdown(){
        if(stopping)return;
        stopping=true;
        clearInterval(poll);clearInterval(sample);clearInterval(schedulePoll);
        const pendingCleanup=cleanup.stop();
        systemHealth.stop();
        const timeout=setTimeout(()=>process.exit(0),15000);timeout.unref();
        if(schedule.snapshot().betaTestId!==null)schedule.stopBetaTest();
        io.disconnectSockets(true);
        try{
            // Flush the previous batch, then any events from disconnects.
            await pendingCleanup;await analytics.flush();await analytics.flush();
        } finally {logEvent('server-stopped');process.exit(0)}
    }
    watchdogShutdown=shutdown;
    if(managedBeta&&(betaStopping||!process.connected)){
        await shutdown();return;
    }
    betaStarted=managedBeta;
    if(managedProduction)installProductionReadiness(process,()=>server.listening&&!stopping,checkDatabase);
    if(managedBeta)installProductionReadiness(process,()=>server.listening&&betaAdminServer?.listening&&!stopping,async()=>{
        await assertDatabaseIdentity(pool,config);
        await assertDatabaseIdentity(betaAdminPool,config,'nitefall_moderator');
        return bans.isReady();
    },'beta');
    process.once('SIGINT',shutdown);
    process.once('SIGTERM',shutdown);
    server.listen(PORT, '127.0.0.1', () => {
        console.log('PostgreSQL session storage connected');
        console.log('Persistent blocks loaded');
        console.log('Session ban enforcement active');
        console.log('Backend analytics collection active');
        console.log('Backend rate limiting active');
        console.log('Backend security hardening active: CSP, request guards, socket validation, session revalidation');
        console.log('Backend location validation active');
        console.log(beta?'Private Cloudflare beta relay enabled':'STUN-only connection diagnostics active (no TURN)');
        console.log('Friday scheduling active: 8–10 PM Eastern; private override off');
        console.log('Automatic database cleanup active: startup and daily, 30 days after expiry');
        logEvent('server-started');
        cleanup.start();
        systemHealth.start();
        console.log('System health monitoring active: 30-second samples, 14-day bounded event logs');
        console.log(`Nitefall [${config.name}] running at http://localhost:${PORT}`);
        startPrivateAdmin().catch(err=>{logEvent('admin-start-failed',err);console.error('Private admin startup failed.');});
    });
}
start().catch(async err => {
    // Startup failure owns shutdown until both pools have finished closing.
    if(managed)watchdogShutdown=()=>{};
    logEvent('startup-failed',err);
    console.error('Database startup check failed:',safeCode(err));
    if(err?.code==='configuration-error')console.error('Database environment marker is missing or does not match this profile.');
    await pool.end().catch(() => {});
    await metricsPool.end().catch(()=>{});
    process.exitCode = 1;
    if(managed&&process.connected)process.disconnect();
});
