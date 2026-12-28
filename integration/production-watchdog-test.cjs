'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events'),{fork}=require('node:child_process');
const {createSupervisor,attempts}=require('../scripts/production-watchdog-core.cjs');
const {startupFailure}=require('../scripts/Production-Watchdog.cjs');
const patch=require('../scripts/Apply-ProductionWatchdog.cjs');
const root=path.resolve(__dirname,'..');
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-watch-test-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function unit(){
 const dir=temp();let time=1800000000000,blocked=false,children=[];
 class Fake extends EventEmitter{constructor(){super();this.pid=100+children.length;this.messages=[]}send(m,cb){this.messages.push(m);cb?.()}exit(){this.emit('exit',1)}}
 const opts={dir,now:()=>time,blocked:async()=>blocked,launch:()=>{const c=new Fake();children.push(c);return c}};
 const s=createSupervisor(opts);const tick=()=>s.tick(),status=()=>s.snapshot().status;
 try {
  await tick();assert.equal(status(),'starting');assert.equal(children.length,1);
  children[0].emit('message',{type:'production-watchdog',status:'healthy',failures:0});
  assert.equal(status(),'healthy');
  children[0].emit('message',{type:'production-watchdog',status:'unresponsive',failures:1});
  assert.equal(status(),'unresponsive');
  children[0].emit('message',{type:'production-watchdog',status:'healthy',failures:0});
  fs.writeFileSync(path.join(dir,'test-crash'),'');await tick();
  assert.equal(children[0].messages.at(-1).type,'production-watchdog-test-crash');
  children[0].exit();time+=16000;await tick();assert.equal(children.length,2);
  children[1].emit('message',{type:'production-watchdog',status:'healthy',failures:0});
  fs.writeFileSync(path.join(dir,'paused'),'');await tick();assert.equal(status(),'stopping');
  assert.equal(children[1].messages.at(-1).type,'production-watchdog-stop');
  children[1].exit();await tick();assert.equal(status(),'paused');
  time+=16000;fs.unlinkSync(path.join(dir,'paused'));blocked=true;await tick();assert.equal(status(),'port-in-use');assert.equal(children.length,2);
  blocked=false;await tick();assert.equal(children.length,3);
  children[2].exit();time+=16000;await tick();assert.equal(status(),'cooldown');
  const persisted=createSupervisor(opts);await persisted.tick();assert.equal(persisted.snapshot().status,'cooldown');assert.equal(children.length,3);
  time+=900001;await persisted.tick();assert.equal(children.length,4);
  children[3].emit('message',{type:'production-watchdog',status:'healthy',failures:0});
  time+=120001;await persisted.tick();assert.equal(children[3].messages.at(-1).type,'production-watchdog-stop');
  time+=150001;await persisted.tick();assert.equal(children.length,4);assert.equal(persisted.snapshot().status,'unresponsive');
  children[3].exit();persisted.close();await persisted.tick();assert.equal(persisted.snapshot().status,'paused');
  assert.equal(attempts([time-900001,time-200,time+1],time).length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
async function realChild(){
 const dir=temp();let count=0,children=[];
 const script=path.join(dir,'child.cjs');
 fs.writeFileSync(script,"process.on('message',m=>{if(m.type==='production-watchdog-test-crash')process.exit(7);if(m.type==='production-watchdog-stop')process.exit(0)});process.send({type:'production-watchdog',status:'healthy',failures:0});\n");
 const s=createSupervisor({dir,blocked:async()=>false,retryMs:10,launch:()=>{const c=fork(script,{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});children.push(c);count++;return c}});
 const until=async predicate=>{for(let i=0;i<200;i++){await s.tick();if(predicate())return;await wait(10)}throw Error('Timed out waiting for fixture')};
 try{
  await until(()=>s.snapshot().status==='healthy');const before=s.snapshot().childPid;
  fs.writeFileSync(path.join(dir,'test-crash'),'');await until(()=>count===2&&s.snapshot().status==='healthy');assert.notEqual(s.snapshot().childPid,before);
  fs.writeFileSync(path.join(dir,'paused'),'');await until(()=>s.snapshot().status==='paused');assert.equal(count,2);
  s.close();await s.tick();assert.ok(s.done());
 }finally{
  for(const c of children)if(c.exitCode===null&&c.signalCode===null){c.kill();await new Promise(r=>c.once('exit',r))}
  fs.rmSync(dir,{recursive:true,force:true})
 }
}
async function main(){
 // Check the real patched project, with no production Windows processes or database.
 for(const [f,fn] of [['scripts/Production-Release.cjs',patch.transformController],['server.js',patch.transformServer],['system-health.js',patch.transformHealth],['.github/workflows/nitefall-regression.yml',patch.transformWorkflow]]){
  const s=fs.readFileSync(path.join(root,f),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(s),s,'Apply integration first: '+f);
 }
 assert.throws(()=>patch.transformController('unrecognized source'));
 const dir=temp(),savedError=console.error;
 try{
  const output=[];console.error=(...args)=>output.push(args.join(' '));
  startupFailure(dir,'stale-lock-recovery',Object.assign(Error('fixture sensitive detail'),{recoveryCode:'production-processes'}));
  const diagnostic=JSON.parse(fs.readFileSync(path.join(dir,'startup-error.json'),'utf8'));
  assert.deepEqual(Object.keys(diagnostic),['time','stage','code']);
  assert.equal(diagnostic.code,'production-processes');
  startupFailure(dir,'load-runner',Object.assign(Error('fixture sensitive detail'),{code:'unknown-sensitive-code'}));
  assert.deepEqual(output,['Production watchdog: stale-lock-recovery production-processes','Production watchdog: load-runner failed']);
 }finally{console.error=savedError;fs.rmSync(dir,{recursive:true,force:true})}
 await unit();await realChild();
 console.log('PASS: patched controller, confirmed-release-only startup, simulated and actual child crash/relaunch, pause, occupied-port refusal, persistent restart budget and stale heartbeat recovery request.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
