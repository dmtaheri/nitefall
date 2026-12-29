'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {once,EventEmitter}=require('node:events');
const {fork,execFileSync}=require('node:child_process');
const B=require('../scripts/beta-operations.cjs');
const {changeRelease}=require('../scripts/Beta-Release.cjs');
const {release,emptyState,approvedRun}=require('../scripts/production-release-core.cjs');
const {createSupervisor}=require('../scripts/production-watchdog-core.cjs');
const {waitForBetaOwner}=require('../beta-owner-ipc');
const a=release('a'.repeat(40),'release'),b=release('b'.repeat(40),'release');
function privateRoot(dir){
 fs.mkdirSync(dir,{mode:0o700});
 if(process.platform!=='win32')return;
 const script=`$ErrorActionPreference='Stop'
 $a=[Security.AccessControl.DirectorySecurity]::new()
 $a.SetAccessRuleProtection($true,$false)
 $u=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($u,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
 Set-Acl -LiteralPath $env:NITEFALL_FIXTURE_ROOT -AclObject $a`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
  env:{...process.env,NITEFALL_FIXTURE_ROOT:dir},stdio:'ignore',windowsHide:true
 });
}
function proof(){
 const steps=['Run isolated regression and transport checks','Verify backup retention rules','Run real-browser end-to-end checks',
 'Run real PostgreSQL integration checks','Run isolated DAST HTTP and WebSocket checks','Verify DAST reporting safety',
 'Install pinned SAST parser','Scan application code for security risks','Verify SAST safety','Scan for committed secrets','Verify secret scanning safety',
 'Verify database migration safety','Verify real PostgreSQL migration transactions','Verify isolated hosted beta provisioning','Verify isolated hosted beta operations','Verify beta watchdog launcher recovery']
 .map(name=>({name,conclusion:'success'}));
 return {headSha:a.sha,status:'completed',conclusion:'success',jobs:[{name:'Regression checks',conclusion:'success',steps}]};
}
function checkLauncher(p){
 const launcher=path.join(p.watch,'Runner','Launch-NitefallBetaWatchdog.cjs');
 const scriptDir=path.join(p.root,'Control','scripts'),entry=path.join(scriptDir,'Beta-Watchdog.cjs');
 fs.mkdirSync(path.dirname(launcher));fs.mkdirSync(scriptDir);
 fs.copyFileSync(path.join(__dirname,'../scripts/Launch-NitefallBetaWatchdog.cjs'),launcher);
 fs.writeFileSync(entry,'module.exports={async main(){console.log("fixture-module-loaded");},report(){}};',{mode:0o600});
 const run=()=>require('node:child_process').spawnSync(process.execPath,[launcher],{encoding:'utf8',windowsHide:true,timeout:20000});
 const accepted=run();
 assert.equal(accepted.status,0,accepted.stderr);
 assert.match(accepted.stdout,/fixture-module-loaded/);
 if(process.platform==='win32'){
  const command=`$ErrorActionPreference='Stop'
  $p=$env:NITEFALL_FIXTURE_ENTRY
  $a=Get-Acl -LiteralPath $p
  $sid=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
  $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'Write','Allow'))
  Set-Acl -LiteralPath $p -AclObject $a`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
   env:{...process.env,NITEFALL_FIXTURE_ENTRY:entry},windowsHide:true,stdio:'ignore'
  });
 }else fs.chmodSync(entry,0o666);
 const refused=run();
 assert.equal(refused.status,1);
 assert.match(refused.stderr,/path permissions refused/);
 assert.doesNotMatch(refused.stdout,/fixture-module-loaded/);
 const redirected=path.join(p.root,'Control','elsewhere');
 fs.renameSync(scriptDir,redirected);
 fs.symlinkSync(redirected,scriptDir,process.platform==='win32'?'junction':'dir');
 const alias=run();
 assert.equal(alias.status,1);
 assert.match(alias.stderr,/Invalid beta watchdog launcher path/);
 assert.doesNotMatch(alias.stdout,/fixture-module-loaded/);
}
async function main(){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'beta-ops-test-')),root=path.join(temp,'Nitefall-Beta');
 try{
  privateRoot(root);
  const p=await B.workspace(root),foreign=path.join(temp,'Nitefall-Production');
  fs.mkdirSync(foreign);
  const preserved=path.join(foreign,'controller.lock');
  fs.writeFileSync(preserved,'fixture-production-controller');
  await assert.rejects(B.workspace(foreign),/expected-dedicated-beta-root/);
  const control=path.join(root,'Control'),gitDir=path.join(control,'.git'),alternate=path.join(temp,'Redirected');
  const info=path.join(gitDir,'objects','info');
  fs.mkdirSync(info,{recursive:true});
  assert.equal(B.verifyControlStore(control),gitDir);
  fs.writeFileSync(path.join(info,'alternates'),foreign+'\n');
  assert.throws(()=>B.verifyControlStore(control),/beta-controller-checkout-must-be-independent/);
  fs.mkdirSync(alternate);
  fs.symlinkSync(gitDir,path.join(alternate,'.git'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>B.verifyControlStore(alternate),/unsafe-beta-directory/);
  checkLauncher(p);
  const channel=new EventEmitter();
  channel.connected=true;
  const waiting=waitForBetaOwner(channel,'beta-controller-owned');
  channel.emit('message',{type:'production-watchdog'});
  channel.emit('disconnect');
  await assert.rejects(waiting,/beta-owner-not-confirmed/);
  const accepted=waitForBetaOwner(channel,'beta-controller-owned');
  channel.emit('message',{type:'beta-controller-owned'});
  await accepted;
  assert.equal(channel.listenerCount('message'),0);
  const ci=proof();
  assert.equal(approvedRun([{headSha:a.sha,headBranch:'main',event:'push',status:'completed',conclusion:'success',databaseId:2}],a.sha),2);
  assert.throws(()=>approvedRun([{headSha:b.sha,headBranch:'main',event:'push',status:'completed',conclusion:'success',databaseId:2}],a.sha));
  B.verifyCI(ci,a.sha);
  assert.throws(()=>B.verifyCI(ci,b.sha));
  ci.jobs[0].steps.at(-1).conclusion='skipped';
  assert.throws(()=>B.verifyCI(ci,a.sha),/beta-ci-verification-required/);
  const s=emptyState(),stopped=[];
  const launch=async r=>({sha:r.sha});
  const stop=async c=>stopped.push(c.sha);
  const ready=async c=>{if(c.sha===b.sha)throw Error('fixture-startup-failure');};
  await changeRelease({p,state:s,target:a,launch,ready,stop});
  assert.equal(B.state(p).active.sha,a.sha);
  assert.equal((await changeRelease({p,state:s,target:b,launch,ready,stop})).rolledBack,true);
  assert.deepEqual(stopped,[b.sha]);
  assert.equal(B.state(p).active.sha,a.sha);
  const attempted=[];
  await assert.rejects(changeRelease({p,state:s,target:b,launch:async r=>{attempted.push(r.sha);return launch(r);},ready,
   stop:async()=>{throw Error('fixture-stop-unverified');}}),/fixture-stop-unverified/);
  assert.deepEqual(attempted,[b.sha]);
  assert.equal(B.state(p).pending.sha,b.sha);
  s.pending=null;B.persist(p,s);
  await changeRelease({p,state:s,target:b,launch,ready:async()=>{},stop});
  assert.equal(B.state(p).previous.sha,a.sha);
  await changeRelease({p,state:s,target:s.previous,launch,ready,stop});
  assert.equal(B.state(p).active.sha,a.sha);

  const live=B.acquire(p.controller);
  await assert.rejects(B.recover(p,{probePorts:async()=>{throw Error('must not probe');}}),/beta-lock-owner-active-or-uncertain/);
  B.requestStop(p.controller);
  assert.equal(B.stopRequested(p.controller,live.record),true);
  live.release();
  const done=fork(__filename,['fixture-exit'],{stdio:'ignore',execArgv:[]});
  const pid=done.pid;await once(done,'exit');
  const old={environment:'beta',pid,id:'a'.repeat(36),time:new Date(Date.now()-60000).toISOString()};
  fs.writeFileSync(p.controller,JSON.stringify({...old,environment:'production'}));
  assert.throws(()=>B.lock(p.controller),/beta-lock-identity/);
  fs.writeFileSync(p.controller,JSON.stringify(old));
  fs.writeFileSync(B.childFile(p.controller,old.id),String(process.pid));
  await assert.rejects(B.recover(p,{probePorts:async()=>{}}),/beta-lock-owner-active-or-uncertain/);
  fs.unlinkSync(B.childFile(p.controller,old.id));
  s.pending=b;B.persist(p,s);
  await assert.rejects(B.recover(p,{probePorts:async()=>{}}),/beta-deployment-interrupted/);
  fs.writeFileSync(p.paused,'beta');
  fs.writeFileSync(p.gate,JSON.stringify(old));
  await B.recoverGate(p,async()=>{});
  assert.equal(await B.recover(p,{pending:true,probePorts:async()=>{}}),1);
  assert.equal(B.state(p).pending,null);
  assert.equal(B.state(p).active.sha,a.sha);
  assert.equal(fs.readFileSync(preserved,'utf8'),'fixture-production-controller');
  assert.ok(fs.readdirSync(p.deploy).some(name=>name.startsWith('controller.lock.stale-')));
  fs.unlinkSync(p.paused);
  let child,clock=100000,launches=0;
  const sup=createSupervisor({dir:p.watch,profile:'beta',now:()=>clock,retryMs:1,blocked:async()=>false,launch:()=>{
   launches++;
   child=new EventEmitter();child.pid=123;
   child.send=(message,cb)=>{assert.equal(message.type,'beta-watchdog-stop');cb();child.emit('exit');};
   return child;
  }});
  await sup.tick();
  child.emit('message',{type:'production-watchdog',status:'healthy',failures:0});
  assert.equal(sup.snapshot().status,'starting');
  child.emit('message',{type:'beta-watchdog',status:'healthy',failures:0});
  assert.equal(sup.snapshot().status,'healthy');
  child.emit('exit');clock+=10;await sup.tick();
  assert.equal(launches,2);
  sup.close();
  assert.equal(sup.done(),true);
  console.log('PASS: beta CI contract, deployment, rollback, failed startup isolation, role-specific watchdog and interrupted lock recovery.');
 }finally{fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
if(process.argv[2]!=='fixture-exit')main().catch(err=>{console.error(err.betaCode||err.code||err.message);process.exitCode=1;});
