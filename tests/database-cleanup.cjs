'use strict';
const assert=require('node:assert/strict');
const {createDatabaseCleanup}=require('../database-cleanup');
const {createBlockStore}=require('../blocks');
const HOUR=3600000,DAY=24*HOUR;
const a='00000000-0000-0000-0000-000000000001',b='00000000-0000-0000-0000-000000000002',c='00000000-0000-0000-0000-000000000003';
(async()=>{
    let calls=0,clock=1000,callback,clears=0,mode='normal',resolveJob;
    const log=[],errors=[],forgot=[];
    const pool={query(sql){
        assert.equal(sql,'SELECT sessions_deleted, blocks_deleted, deleted_session_ids FROM nitefall.cleanup_expired_sessions()');
        calls++;
        if(mode==='failure')return Promise.reject(Object.assign(new Error('PRIVATE'),{code:'55P03'}));
        if(mode==='bad')return Promise.resolve({rows:[{sessions_deleted:1,blocks_deleted:1,deleted_session_ids:[]} ]});
        if(mode==='hold')return new Promise(r=>{resolveJob=r});
        if(mode==='batch')return Promise.resolve({rows:[{sessions_deleted:500,blocks_deleted:0,deleted_session_ids:Array(500).fill(a)}]});
        return Promise.resolve({rows:[{sessions_deleted:1,blocks_deleted:2,deleted_session_ids:[a]}]});
    }};
    const cleanup=createDatabaseCleanup(pool,{forgetExpiredSessions(ids){forgot.push(ids)}},{now:()=>clock,log:m=>log.push(m),onError:e=>errors.push(e),
        setTimer(fn,delay){assert.equal(delay,HOUR);callback=fn;return 1},clearTimer(t){assert.equal(t,1);clears++}});
    assert.equal(await cleanup.tick(),null);
    assert.deepEqual(await cleanup.start(),{sessions:1,blocks:2});
    assert.equal(calls,1);assert.deepEqual(forgot,[[a]]);
    clock+=DAY-1;await callback();assert.equal(calls,1);
    clock++;mode='failure';await callback();assert.deepEqual(errors,['55P03']);
    clock+=HOUR-1;await callback();assert.equal(calls,2);
    clock++;mode='bad';await callback();assert.equal(errors.at(-1),'CLEANUP_RESULT');
    clock+=HOUR;mode='hold';const first=callback(),second=callback();assert.equal(first,second);
    await Promise.resolve();resolveJob({rows:[{sessions_deleted:0,blocks_deleted:0,deleted_session_ids:[]}]});
    assert.deepEqual(await first,{sessions:0,blocks:0});
    clock+=DAY;mode='batch';await callback();const before=calls;clock+=HOUR;mode='normal';await callback();assert.equal(calls,before+1);
    await cleanup.stop();assert.equal(clears,1);clock+=DAY;await callback();assert.equal(calls,before+1);
    assert(log.every(x=>!x.includes(a)));
    const blocks=createBlockStore({query:async()=>({rows:[{blocker_session_id:a,blocked_session_id:b},{blocker_session_id:b,blocked_session_id:c}]})});
    await blocks.load();blocks.forgetExpiredSessions([a]);
    assert.equal(blocks.isBlocked(a,b),false);assert.equal(blocks.isBlocked(b,c),true);
    console.log('PASS: startup, daily schedule, bounded backlog, hourly retry, no overlap, shutdown, result validation, no ID logging, cache eviction.');
})().catch(err=>{console.error(err);process.exitCode=1});
