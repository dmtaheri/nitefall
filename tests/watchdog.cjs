'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {EventEmitter}=require('node:events');
const {createSupervisor,dashboardState,probe}=require('../watchdog');
const {createLiveness}=require('../watchdog-liveness');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-watchdog-test-'));
async function main(){
 const token='a'.repeat(64);
 const handler=createLiveness(token);
 const request={method:'GET',url:'/api/watchdog-liveness',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3000','x-nitefall-watchdog':token}};
 let result;
 const res={setHeader(){},status(code){result=code;return this},end(){}};
 handler(request,res,()=>{result='next'});assert.equal(result,204);
 handler({...request,headers:{...request.headers,'x-nitefall-watchdog':'b'.repeat(64)}},res,()=>{result='next'});assert.equal(result,'next');
 handler({...request,headers:{...request.headers,host:'example.com'}},res,()=>{result='next'});assert.equal(result,'next');
 createLiveness(undefined)(request,res,()=>{result='next'});assert.equal(result,'next');

 let clock=Date.now(),child,launches=0,ok=true,used=false;
 const svc=createSupervisor({dir,envFile:'test.env',now:()=>clock,check:async()=>ok,checkOccupied:async()=>used,graceMs:60000,
    launch:(file,args,options)=>{assert.match(options.env.NITEFALL_WATCHDOG_TOKEN,/^[a-f0-9]{64}$/);child=new EventEmitter();child.pid=100+ ++launches;child.connected=true;child.send=()=>{};child.kill=()=>{child.emit('exit');return true};return child}});
 await svc.tick();assert.equal(svc.snapshot().status,'starting');
 await svc.tick();assert.equal(svc.snapshot().status,'healthy');
 // Crash without stopping the watchdog.
 child.emit('exit');clock+=16000;await svc.tick();assert.equal(launches,2);
 await svc.tick();assert.equal(svc.snapshot().status,'healthy');
 ok=false;clock+=61000;await svc.tick();clock+=10000;await svc.tick();clock+=10000;await svc.tick();assert.equal(svc.snapshot().status,'stopping');
 clock+=21000;await svc.tick();assert.equal(svc.snapshot().childPid,null);
 clock+=16000;used=true;await svc.tick();assert.equal(svc.snapshot().status,'port-in-use');assert.equal(launches,2);
 used=false;await svc.tick();assert.equal(launches,3);ok=true;await svc.tick();
 fs.writeFileSync(path.join(dir,'paused'),'');await svc.tick();assert.equal(svc.snapshot().status,'paused');
 clock+=21000;await svc.tick();assert.equal(svc.snapshot().childPid,null);
 fs.unlinkSync(path.join(dir,'paused'));await svc.tick();assert.equal(svc.snapshot().status,'cooldown');
 const safe=dashboardState(dir,clock);assert.equal(safe.launchesLast15Min,3);assert.ok(!('childPid' in safe));assert.ok(!('attempts' in safe));
 assert.equal(dashboardState(dir,clock+100000).status,'stale');
 clock+=16*60000;await svc.tick();assert.equal(launches,4);svc.close();

 // Real forked child + HTTP probe, no PostgreSQL or Windows scheduler needed.
 const actual=path.join(dir,'actual');fs.mkdirSync(actual);
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
 const fixture=path.join(actual,'fixture.js');const envFile=path.join(actual,'fixture.env');fs.writeFileSync(envFile,'TEST_OK=1\n');
 fs.writeFileSync(fixture,`const http=require('node:http');const server=http.createServer((req,res)=>{res.statusCode=req.headers['x-nitefall-watchdog']===process.env.NITEFALL_WATCHDOG_TOKEN?204:403;res.end()});server.listen(${port},'127.0.0.1');process.on('message',m=>{if(m.type==='nitefall-watchdog-stop')process.exit(0)});process.on('disconnect',()=>process.exit(1));`);
 const live=createSupervisor({dir:actual,serverFile:fixture,envFile,port,adminPort:0,checkOccupied:p=>p===0?Promise.resolve(false):require('../watchdog').occupied(p),retryMs:100,graceMs:3000,intervalMs:100});
 const waitFor=async pred=>{for(let i=0;i<100;i++){if(pred())return;await new Promise(r=>setTimeout(r,100))}throw Error('Timed out')};
 try{
    live.start();await waitFor(()=>live.snapshot().status==='healthy');const pid=live.snapshot().childPid;
    assert.equal(await probe(port,'incorrect'),false);
    fs.writeFileSync(path.join(actual,'test-crash'),'');await waitFor(()=>live.snapshot().status==='healthy'&&live.snapshot().childPid!==pid);
    assert.ok(live.snapshot().events.some(e=>e.event==='test-crash'));
    fs.writeFileSync(path.join(actual,'paused'),'');await waitFor(()=>live.snapshot().status==='paused'&&live.snapshot().childPid===null);
 }finally{live.close()}
 console.log('PASS: authenticated liveness, crash recovery, three failed probes, startup grace, pause, occupied-port guard, restart limit, sanitized stale status, actual child crash/relaunch and maintenance stop.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
