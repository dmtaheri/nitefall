'use strict';
// Test-only fixture: real public files, Socket.IO, matching, limits, location
// resolution and session-token hashing. Never import server.js or connect to PG.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { Server } = require('socket.io');
const { createSessionStore, tokenFromCookie } = require('../sessions');
const { createRateLimits } = require('../rate-limits');
const { attachPacketSecurity } = require('../security');
const { createLocationService, cities } = require('../location-validation');
const { createFridaySchedule } = require('../friday-schedule');
const { createConnectionStats } = require('../connection-stats');
const matchmaking = require('../matchmaking');

async function startFixture() {
    const sessions = new Map();
    const reports = [];
    const pairs = new Set();
    const pair = (a,b) => [a,b].sort().join(':');
    const pool = { async query(sql, args) {
        if (sql.startsWith('INSERT INTO nitefall.sessions ')) {
            const row = { id: args[0], expires_at: new Date(Date.now()+86400000) };
            sessions.set(args[1].toString('hex'),row);
            return { rows:[row] };
        }
        if (sql.startsWith('UPDATE nitefall.sessions SET last_seen_at')) {
            const row = sessions.get(args[0].toString('hex'));
            return { rows: row && row.expires_at > new Date() ? [row] : [] };
        }
        if (sql.startsWith('INSERT INTO nitefall.reports ')) {
            reports.push({ id:args[0], matchId:args[1], reporter:args[2], reported:args[3], reason:args[4] });
            return { rows:[] };
        }
        throw Error('Unexpected fixture query');
    }};
    const blocks = {
        isBlocked:(a,b)=>pairs.has(pair(a,b)),
        block:async(a,b)=>{pairs.add(pair(a,b))}
    };
    const bans = { isReady:()=>true, cached:()=>null };
    const store = createSessionStore(pool);
    const limits = createRateLimits();
    const locations = createLocationService({ limits, fetcher:async()=>{throw Error('External lookup disabled')} });
    const connections = createConnectionStats();
    const schedule = createFridaySchedule();
    schedule.setOverride(true);
    const app = express();
    app.disable('x-powered-by');
    const server = http.createServer(app);
    let origin, host;
    function allowed(req) {
        return !!host && req.socket.remoteAddress==='127.0.0.1' &&
            req.headers.host===host &&
            (!req.headers.origin || req.headers.origin===origin) &&
            !['cross-site','same-site'].includes(req.headers['sec-fetch-site']);
    }
    const io = new Server(server,{
        maxHttpBufferSize:131072, perMessageDeflate:false,
        allowRequest:(req,cb)=>cb(null,allowed(req))
    });
    io.engine.use((req,res,next)=>allowed(req)?next():next(Error('Forbidden fixture request')));
    app.use((req,res,next)=>allowed(req)?next():res.sendStatus(403));
    app.post('/api/session',async(req,res)=>{
        if (req.headers.origin!==origin || req.headers['transfer-encoding'] || Number(req.headers['content-length']||0)>0) return res.sendStatus(403);
        const existing = await store.resume(tokenFromCookie(req.headers.cookie,'nitefall_session'));
        res.set('Cache-Control','no-store');
        if(existing) return res.json({status:'ready'});
        const fresh = await store.create();
        res.cookie('nitefall_session',fresh.token,{httpOnly:true,sameSite:'strict',path:'/'});
        return res.status(201).json({status:'ready'});
    });
    app.get('/api/location/cities',(_req,res)=>res.json({cities}));
    app.get('/api/health',(_req,res)=>res.json({service:'Nitefall browser fixture',status:'online',connectedClients:io.of('/').sockets.size}));
    app.use(express.static(path.join(__dirname,'..','public')));
    io.use(async(socket,next)=>{
        try {
            if(!allowed(socket.request))return next(Error('ORIGIN_NOT_ALLOWED'));
            const row=await store.resume(tokenFromCookie(socket.request.headers.cookie,'nitefall_session'));
            if(!row)return next(Error('SESSION_REQUIRED'));
            socket.data.sessionId=row.id;
            socket.data.sessionExpiresAt=+row.expires_at;
            return next();
        }catch{return next(Error('SESSION_UNAVAILABLE'))}
    });
    io.on('connection',socket=>{
        attachPacketSecurity(socket,limits);
        locations.attach(socket);
        matchmaking(io,socket,pool,blocks,bans,null,limits,locations,connections,schedule);
        socket.emit('session:schedule',schedule.snapshot());
    });
    await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(0,'127.0.0.1',resolve);
    });
    const port=server.address().port;
    assert.ok(port!==3000 && port!==3001);
    host='127.0.0.1:'+port;
    origin='http://'+host;
    return {
        origin, reports, pairs, sessions,
        stats:()=>matchmaking.getStats(io),
        async close(){
            await new Promise(resolve=>io.close(resolve));
            assert.deepEqual(matchmaking.getInternalCounts(),{waiting:0,partners:0,reportTargets:0,skipped:0},'Fixture left stale matchmaking state');
        }
    };
}
module.exports={startFixture};
