'use strict';
const {logEvent}=require('./event-log');
const HOUR=60*60*1000;
const DAY=24*HOUR;
const SQL='SELECT sessions_deleted, blocks_deleted, deleted_session_ids FROM nitefall.cleanup_expired_sessions()';

function createDatabaseCleanup(pool,blocks,{
    now=Date.now,
    log=message=>console.log(message),
    onError=code=>console.error('Database cleanup deferred:',code),
    setTimer=setInterval,
    clearTimer=clearInterval
}={}){
    let inFlight=null,timer=null,due=0,stopped=true;
    const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    function tick(){
        if(inFlight)return inFlight;
        if(stopped||now()<due)return Promise.resolve(null);
        inFlight=Promise.resolve().then(async()=>{
            try{
                const result=await pool.query(SQL);
                const row=result.rows[0];
                if(!row||!Number.isInteger(row.sessions_deleted)||row.sessions_deleted<0||row.sessions_deleted>500||
                    !Number.isInteger(row.blocks_deleted)||row.blocks_deleted<0||
                    !Array.isArray(row.deleted_session_ids)||row.deleted_session_ids.length!==row.sessions_deleted||
                    !row.deleted_session_ids.every(validId))throw Object.assign(new Error('Unexpected cleanup result'),{code:'CLEANUP_RESULT'});
                blocks.forgetExpiredSessions(row.deleted_session_ids);
                // A full batch suggests backlog; continue next hour, not in a tight loop.
                due=now()+(row.sessions_deleted===500?HOUR:DAY);
                const counts={sessions:row.sessions_deleted,blocks:row.blocks_deleted};
                logEvent('cleanup-success',null,counts);
                log('Database cleanup: removed sessions='+counts.sessions+' blocks='+counts.blocks);
                return counts;
            }catch(err){
                due=now()+HOUR;
                const code=typeof err?.code==='string'&&/^[A-Z0-9_]{1,40}$/.test(err.code)?err.code:'database-error';
                logEvent('cleanup-deferred',code);
                onError(code);
                return null;
            }
        }).finally(()=>{inFlight=null});
        return inFlight;
    }
    return {
        start(){if(!stopped)return;stopped=false;due=0;timer=setTimer(tick,HOUR);timer?.unref?.();return tick()},
        tick,
        stop(){stopped=true;if(timer!==null)clearTimer(timer);timer=null;return inFlight||Promise.resolve(null)}
    };
}
module.exports={createDatabaseCleanup};
