'use strict';
const {logEvent}=require('./event-log');
// Server-observed metrics only. No payloads, IPs, coordinates, raw UA or media persisted.
const {performance}=require('node:perf_hooks');
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const dayKey=ms=>dayFormat.format(new Date(ms));
const cityCenters=require('./analytics-cities.json');
function regionFor(lat,lon){
    let nearest='Other DMV estimate',best=15;
    for(const [name,a,b] of cityCenters){
        const d=Math.hypot((a-lat)*69,(b-lon)*69*Math.cos(lat*Math.PI/180));
        if(d<best){best=d;nearest=name}
    }
    return nearest;
}
function deviceFor(ua){
    if(typeof ua!=='string'||!ua)return 'unknown';
    return /mobile|android|iphone|ipad|ipod/i.test(ua)?'mobile':/windows|macintosh|linux|cros/i.test(ua)?'desktop':'unknown';
}
function blank(day){return {day,peak_online:0,matched_searches:0,abandoned_searches:0,wait_ms:0,matches:0,ended_matches:0,match_ms:0}}
function createAnalytics(pool,{now=Date.now,mono=()=>performance.now(),onError=err=>{logEvent('analytics-write-failed',err);console.error('Analytics write failed:',err.code||'database-error')}}={}){
    let days=new Map(),presence=new Map(),regions=new Map(),inFlight=null;
    let lastPrune=null;
    const searches=new Map(),matches=new Map();
    const current=()=>dayKey(now());
    function daily(){const day=current();if(!days.has(day))days.set(day,blank(day));return days.get(day)}
    function observe(sockets){
        const day=current(),unique=new Set();
        for(const s of sockets.values()){
            const id=s.data?.sessionId;
            if(typeof id!=='string'||!s.data?.sessionExpiresAt||s.data.sessionExpiresAt<=now())continue;
            unique.add(id);
            const key=day+':'+id;
            if(!presence.has(key)&&presence.size<10000)presence.set(key,{day,session_id:id,device:deviceFor(s.request?.headers?.['user-agent'])});
        }
        const row=daily();row.peak_online=Math.max(row.peak_online,unique.size);
    }
    function searchStart(id,user){
        if(searches.has(id))return;
        searches.set(id,mono());
        const day=current(),region=regionFor(user.lat,user.lon),key=day+':'+region;
        const value=regions.get(key)||{day,region,searches:0};value.searches++;regions.set(key,value);
        daily();
    }
    function searchEnd(id,matched){
        if(!searches.has(id))return;
        const start=searches.get(id);searches.delete(id);
        const row=daily();
        if(matched){row.matched_searches++;row.wait_ms+=Math.max(0,Math.round(mono()-start))}
        else row.abandoned_searches++;
    }
    function matchStart(id,a,b){
        if(matches.has(id))return;
        searchEnd(a,true);searchEnd(b,true);
        matches.set(id,mono());daily().matches++;
    }
    function matchEnd(id){
        if(!matches.has(id))return;
        const start=matches.get(id);matches.delete(id);
        const row=daily();row.ended_matches++;row.match_ms+=Math.max(0,Math.round(mono()-start));
    }
    async function write(batch){
        const c=await pool.connect();
        try{
            await c.query('BEGIN');
            await c.query(`INSERT INTO nitefall.analytics_daily(day,peak_online,matched_searches,abandoned_searches,wait_ms,matches,ended_matches,match_ms)
                SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(day date,peak_online int,matched_searches bigint,abandoned_searches bigint,wait_ms bigint,matches bigint,ended_matches bigint,match_ms bigint) WHERE true
                ON CONFLICT(day) DO UPDATE SET peak_online=GREATEST(analytics_daily.peak_online,EXCLUDED.peak_online),
                matched_searches=analytics_daily.matched_searches+EXCLUDED.matched_searches,
                abandoned_searches=analytics_daily.abandoned_searches+EXCLUDED.abandoned_searches,
                wait_ms=analytics_daily.wait_ms+EXCLUDED.wait_ms,matches=analytics_daily.matches+EXCLUDED.matches,
                ended_matches=analytics_daily.ended_matches+EXCLUDED.ended_matches,match_ms=analytics_daily.match_ms+EXCLUDED.match_ms`,[JSON.stringify(batch.day)]);
            await c.query(`INSERT INTO nitefall.analytics_presence(day,session_id,device)
                SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(day date,session_id uuid,device text) WHERE true
                ON CONFLICT(day,session_id) DO NOTHING`,[JSON.stringify(batch.presence)]);
            await c.query(`INSERT INTO nitefall.analytics_regions(day,region,searches)
                SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(day date,region text,searches bigint) WHERE true
                ON CONFLICT(day,region) DO UPDATE SET searches=analytics_regions.searches+EXCLUDED.searches`,[JSON.stringify(batch.regions)]);
            const today=current();
            if(lastPrune!==today)for(const table of ['analytics_presence','analytics_regions','analytics_daily'])
                await c.query('DELETE FROM nitefall.'+table+' WHERE day < $1::date - 41',[today]);
            await c.query('COMMIT');lastPrune=today;
        }catch(e){try{await c.query('ROLLBACK')}catch{}throw e}
        finally{c.release()}
    }
    function flush(){
        if(inFlight)return inFlight;
        if(!days.size)return Promise.resolve();
        const batch={day:[...days.values()],presence:[...presence.values()],regions:[...regions.values()]};
        days=new Map();presence=new Map();regions=new Map();
        // Don't retry an uncertain COMMIT (would double-count). Drop failed batches,
        // keep chat available, and log the failure. Next snapshot can restore presence.
        inFlight=write(batch).catch(onError).finally(()=>{inFlight=null});
        return inFlight;
    }
    return {observe,searchStart,searchEnd,matchStart,matchEnd,flush};
}
module.exports={createAnalytics,dayKey,deviceFor,regionFor};
