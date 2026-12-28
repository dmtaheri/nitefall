'use strict';
/* Local Windows release controller. Run from the development worktree.
 * Never a GitHub-hosted deployment. The controller only starts its own child.
 */
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),os=require('node:os');
const {spawn,spawnSync}=require('node:child_process');
const {windowsBoot,acquireGate}=require('./production-lock-recovery.cjs');
let releaseRecoveryGate=null;
const {SHA,release,readState,writeState,note,approvedRun,verifyRunDetail,schemaChanged,probePrivateReadiness,readiness,transition,delay}=require('./production-release-core.cjs');
const repo='dmtaheri/nitefall';
const supervised=process.connected===true&&process.env.NITEFALL_PRODUCTION_SUPERVISED==='1';
const dev=supervised?path.resolve(process.env.NITEFALL_PRODUCTION_REPO||''):path.resolve(__dirname,'..');
const doc=path.join(os.homedir(),'Documents');
const baseline=path.join(doc,'Nitefall','Nitefall-Production');
const prod=path.join(process.env.LOCALAPPDATA||'', 'Nitefall-Production');
const data=path.join(prod,'PostgreSQL','data'),secrets=path.join(doc,'Nitefall-Secrets','production','nitefall.env');
const deployments=path.join(prod,'Deployment'),releases=path.join(prod,'Releases');
const stateFile=path.join(deployments,'state.json'),lock=path.join(deployments,'controller.lock');
let quitting=false, liveChild=null, pgStarted=false, lockFd=null;
const watchDir=path.join(prod,'Watchdog');
function reportWatch(status,failures=0){if(supervised&&process.connected)try{process.send({type:'production-watchdog',status,failures},()=>{})}catch{}}
const childEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>['PATH','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','LANG','TZ','USERNAME','USERDOMAIN','OS','SYSTEMDRIVE','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA','COMMONPROGRAMFILES','HOMEDRIVE','HOMEPATH','PUBLIC','COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'].includes(k.toUpperCase())));
const cleanEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/^(PG|NITEFALL_|NODE_ENV$|NODE_OPTIONS$|DATABASE_URL$)/i.test(k))));
function run(exe,args,{cwd=dev,timeout=120000,quiet=false,allowFailure=false,env=cleanEnv}={}) {
  const r=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,timeout,maxBuffer:8*1024*1024,stdio:path.basename(exe).toLowerCase()==='pg_ctl.exe'&&args.some(a=>a==='start'||a==='stop')?'ignore':['ignore','pipe','pipe']});
  if(r.error)throw Error(path.basename(exe)+' could not run: '+r.error.code);
  if(r.status!==0&&!allowFailure)throw Error(path.basename(exe)+' failed (exit '+r.status+'). '+(quiet?'':(r.stderr||'').trim().slice(-1000)));
  return r;
}
const git=(args,cwd=dev,opts={})=>run('git',args,{cwd,...opts}).stdout.trim();
function safePath(p) {
  if(!fs.existsSync(p)||fs.lstatSync(p).isSymbolicLink())throw Error('Required local path is missing or redirected: '+p);
}
function verifyCheckout(dir,sha) {
  safePath(dir);
  if(git(['rev-parse','HEAD'],dir)!==sha || run('git',['symbolic-ref','-q','HEAD'],{cwd:dir,allowFailure:true,quiet:true}).status!==1)
    throw Error('Release is not the exact detached commit');
  if(git(['status','--porcelain','--untracked-files=normal'],dir))throw Error('Release checkout has local changes; no files overwritten');
  const common=where=>fs.realpathSync(path.resolve(where,git(['rev-parse','--git-common-dir'],where)));
  if(common(dir)!==common(dev))throw Error('Release is not associated with this repository');
  if(!fs.existsSync(path.join(dir,'server.js')) || !fs.existsSync(path.join(dir,'node_modules','pg','package.json')))
    throw Error('Release files or installed dependencies are missing');
}
function dirFor(rec){return rec.kind==='baseline'?baseline:path.join(releases,rec.sha);}
function verifyCI(sha, requireSecrets=false) {
  const args=['--repo',repo];
  const list=JSON.parse(run('gh',['run','list',...args,'--workflow','nitefall-regression.yml','--branch','main','--commit',sha,'--limit','20','--json','databaseId,headSha,headBranch,status,conclusion,event,createdAt'],{quiet:true}).stdout);
  const id=approvedRun(list,sha);
  const details=JSON.parse(run('gh',['run','view',String(id),...args,'--json','headSha,status,conclusion,jobs'],{quiet:true}).stdout);
  const dast=requireSecrets?require(path.join(dev,'dast-status.js')).verifyChecks(details,sha):null;
  if(requireSecrets)require(path.join(dev,'sast-scan.js')).verifyChecks(details);
  if(requireSecrets)require(path.join(dev,'secret-scan.js')).verifyChecks(details);
  // Migration-capable releases must have executed both migration checks, not merely a green workflow.
  const manifest=run('git',['cat-file','-e',sha+':db-migrations'],{allowFailure:true,quiet:true});
  if(manifest.status===0)require(path.join(dev,'database-migrations.js')).verifyMigrationChecks(details);
  else if(manifest.status!==128)throw Error('Unable to verify candidate migration manifest');
  verifyRunDetail(details,sha);
  if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid CI run identity');
  const proofDir=path.join(deployments,'CI');
  if(!fs.existsSync(proofDir))fs.mkdirSync(proofDir);
  safePath(proofDir);
  if(!fs.lstatSync(proofDir).isDirectory())throw Error('Invalid CI proof directory');
  writeState(path.join(proofDir,sha+'.json'),{version:1,sha,runId:id,verifiedAt:new Date().toISOString()});
  console.log('GitHub Actions verified: commit '+sha.slice(0,12)+', run '+id);
  if(dast)writeState(path.join(proofDir,sha+'.json'),{version:1,sha,runId:id,verifiedAt:new Date().toISOString(),dast});
}
function resolveRemote(request){
  if(!['main',undefined].includes(request)&&!SHA.test(request))throw Error('Use main or a full 40-character Git commit SHA');
  git(['fetch','--no-tags','origin','+refs/heads/main:refs/remotes/origin/main']);
  const sha=request&&request!=='main'?request:git(['rev-parse','refs/remotes/origin/main']);
  if(!SHA.test(sha)||run('git',['merge-base','--is-ancestor',sha,'refs/remotes/origin/main'],{quiet:true,allowFailure:true}).status!==0)
    throw Error('Requested commit is not on fetched origin/main');
  verifyCI(sha,true);
  const proof=JSON.parse(fs.readFileSync(path.join(deployments,'CI',sha+'.json'),'utf8'));
  if(proof.sha!==sha||!Number.isSafeInteger(proof.runId)||proof.runId<1)throw Error('Exact-commit CI proof unavailable for secret scan');
  require(path.join(dev,'secret-scan.js')).deploymentCheck({cwd:dev,sha,runId:proof.runId,dir:path.join(prod,'SecretScan')});
  return sha;
}
function checkSchema(from,to,rollback=false){
  const diff=run('git',['diff','--name-status','--no-renames','-z',from,to],{quiet:true}).stdout;
  require(path.join(dev,'database-migrations.js')).schemaDiffAllowed(diff,{rollback,schemaChanged});
}
function prepare(sha) {
  const sastProof=JSON.parse(fs.readFileSync(path.join(deployments,'CI',sha+'.json'),'utf8'));
  if(sastProof.sha!==sha||!Number.isSafeInteger(sastProof.runId)||sastProof.runId<1)throw Error('Exact-commit CI proof unavailable for SAST');
  require(path.join(dev,'sast-scan.js')).deploymentCheck({cwd:dev,sha,runId:sastProof.runId,dir:path.join(prod,'Sast')});
  const target=release(sha,'release'),dir=dirFor(target);
  if(fs.existsSync(dir)) {
    verifyCheckout(dir,sha);
    // A completed install marker is created only by this manager.
    if(!fs.existsSync(path.join(deployments,sha+'.installed')))throw Error('Incomplete release staging; inspect the directory before retrying');
    return target;
  }
  console.log('Preparing isolated release '+sha.slice(0,12));
  git(['worktree','add','--detach',dir,sha]);
  const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  safePath(npm);
  run(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:dir,timeout:300000,quiet:true});
  verifyCheckout(dir,sha);
  fs.writeFileSync(path.join(deployments,sha+'.installed'),'installed\n',{flag:'wx',mode:0o600});
  return target;
}
function portFree(port){
  return new Promise((resolve,reject)=>{
    const s=net.createServer();s.once('error',()=>reject(Error('Port '+port+' is occupied. Stop the existing production process first; nothing was killed.')));
    s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(resolve));
  });
}
async function portsFree(ports){for(const p of ports)await portFree(p);}
function pgTool(){
  safePath(path.join(prod,'cluster.json'));safePath(data);safePath(secrets);
  const cfg=JSON.parse(fs.readFileSync(path.join(prod,'cluster.json'),'utf8').replace(/^\uFEFF/,''));
  if(typeof cfg.PgBin!=='string'||!path.isAbsolute(cfg.PgBin))throw Error('Invalid production cluster configuration');
  const ctl=path.join(cfg.PgBin,'pg_ctl.exe');safePath(ctl);return ctl;
}
async function startDb(){
  await portsFree([3100,3101,55432]);
  const ctl=pgTool();
  safePath(path.join(data,'PG_VERSION'));
  if(run(ctl,['-D',data,'status'],{allowFailure:true,quiet:true}).status===0)throw Error('Production database already running; stop the manual production instance first');
  // Own cluster only, already provisioned. No migration scripts are run.
  run(ctl,['-D',data,'-l',path.join(prod,'postgres.log'),'-w','-t','60','start'],{timeout:70000,quiet:true,env:childEnv});
  pgStarted=true;
}
function stopDb(){
  if(pgStarted) {
    const ctl=pgTool();
    const st=run(ctl,['-D',data,'status'],{allowFailure:true,quiet:true,env:childEnv}).status;
    if(st===0)run(ctl,['-D',data,'-m','fast','-w','-t','60','stop'],{timeout:70000,quiet:true,env:childEnv});
    else if(st!==3)throw Error('Production database status uncertain; inspect before restart');
    pgStarted=false;
  }
}
async function launch(rec) {
  if(quitting)throw Error('cancelled');
  verifyCheckout(dirFor(rec),rec.sha);await portsFree([3100,3101]);
  const dir=dirFor(rec);
  // Older verified checkouts must remain startable during rollback.
  const privateReadiness=fs.existsSync(path.join(dir,'production-readiness.js'));
  console.log('Starting '+rec.sha.slice(0,12));
  const child=spawn(process.execPath,['--env-file='+secrets,path.join(dir,'server.js')],{
    cwd:dir,env:{...childEnv,NITEFALL_ENV:'production',NODE_ENV:'production',...(supervised||privateReadiness?{NITEFALL_PRODUCTION_CONTROLLER:'1'}:{})},
    stdio:supervised?['ignore','ignore','ignore','ipc']:privateReadiness?['inherit','inherit','inherit','ipc']:'inherit',windowsHide:true
  });
  child.privateReadiness=privateReadiness;
  liveChild=child;
  child.failed=false;child.on('error',()=>{child.failed=true;});
  // Wait for spawn acknowledgement, not a guessed external PID.
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
  return child;
}
function alive(c){return !c.failed&&c.exitCode===null&&c.signalCode===null;}
async function probe(child){
  const options={redirect:'error',signal:AbortSignal.timeout(3500)};
  if(child.privateReadiness){
    if(!await probePrivateReadiness(child,options.signal))return false;
  }else{
    const r=await fetch('http://127.0.0.1:3100/api/health',options);
    if(!r.ok)return false;
    const h=await r.json();
    if(h.service!=='Nitefall'||h.environment!=='production'||h.status!=='online'||h.database!=='online')return false;
  }
  const a=await fetch('http://127.0.0.1:3101/',options);
  if(!a.ok||!(a.headers.get('content-type')||'').includes('text/html'))return false;
  await a.body?.cancel();
  // Both listeners must belong to the actual child, not a stale/foreign server.
  const ps=`$ErrorActionPreference='Stop'; $p=@(Get-NetTCPConnection -State Listen -LocalPort 3100,3101 | Select-Object LocalPort,OwningProcess); ConvertTo-Json -InputObject $p -Compress`;
  const owners=JSON.parse(run('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{quiet:true,timeout:10000}).stdout);
  return [3100,3101].every(p=>owners.some(o=>o.LocalPort===p&&o.OwningProcess===child.pid));
}
const ready=c=>readiness({probe:()=>probe(c),alive:()=>alive(c),cancelled:()=>quitting,timeout:90000,interval:1200,required:3});
async function stop(child) {
  if(alive(child)) {
    // Ctrl+C reaches the child in this console normally; allow its shutdown.
    if(child.connected){
      try{child.send({type:'production-controller-stop'},()=>{})}catch{}
      for(let i=0;i<16&&alive(child);i++)await delay(1000);
    }else if(quitting)for(let i=0;i<16&&alive(child);i++)await delay(1000);
    if(alive(child))child.kill(); // only this controller's child, never arbitrary PID
    for(let i=0;i<20&&alive(child);i++)await delay(500);
    if(alive(child))throw Error('Managed child did not stop; refusing another startup');
  }
  if(liveChild===child)liveChild=null;
  await portsFree([3100,3101]);
}
function acquire(){
  try{lockFd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(lockFd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));if(releaseRecoveryGate){releaseRecoveryGate();releaseRecoveryGate=null;}}
  catch(e){if(e.code==='EEXIST')throw Error('Another release controller is running, or an interrupted lock exists. Use status; do not delete an active lock.');throw e;}
}
function unlock(){try{if(lockFd!==null){fs.closeSync(lockFd);fs.unlinkSync(lock);lockFd=null;}}finally{if(releaseRecoveryGate){releaseRecoveryGate();releaseRecoveryGate=null;}}}
function persist(s){writeState(stateFile,s);}
async function main(){
  if(process.platform!=='win32')throw Error('Production release controller runs on your Windows computer');
  if(!process.env.LOCALAPPDATA)throw Error('LOCALAPPDATA is required');
  const url=git(['remote','get-url','origin']);
  if(!['https://github.com/'+repo+'.git','https://github.com/'+repo,'git@github.com:'+repo+'.git'].includes(url))throw Error('Unexpected Git origin');
  if(git(['branch','--show-current'])!=='main')throw Error('Run this command from the development main checkout');
  const [action='status',request,...rest]=process.argv.slice(2);
  const approveMigrations=action==='deploy'&&rest.length===1&&rest[0]==='--migrate';
  if(!['status','start','deploy','rollback','test-rollback','recover'].includes(action)||(rest.length&&!approveMigrations)||(!['deploy','test-rollback'].includes(action)&&request))throw Error('Use status | start | deploy [main|full SHA] [--migrate] | rollback | test-rollback [main|full SHA] | recover');
  safePath(prod);safePath(data);safePath(secrets);
  fs.mkdirSync(deployments,{recursive:true});fs.mkdirSync(releases,{recursive:true});
  safePath(deployments);safePath(releases);
  if(action==='status'){
    console.log(JSON.stringify({...readState(stateFile),controllerLock:fs.existsSync(lock)},null,2));return;
  }
  // Serialize lock acquisition and manual recovery with the watchdog.
  releaseRecoveryGate=acquireGate(deployments,windowsBoot());
  if(supervised&&fs.existsSync(path.join(watchDir,'paused')))throw Error('Production watchdog is paused');
  if(supervised&&action!=='start')throw Error('Watchdog may only start the recorded release');
  if(!supervised&&fs.existsSync(path.join(watchDir,'installed'))&&!fs.existsSync(path.join(watchDir,'paused')))throw Error('Pause the production watchdog before manual production operations');
  // Recovery is intentionally manual and only possible when no managed PID
  // remains and all three production ports are free.
  if(fs.existsSync(path.join(watchDir,'upgrade.json')))throw Error('Complete the interrupted watchdog upgrade before starting a production release');
  if(action==='recover'){
    await portsFree([3100,3101,55432]);
    if(fs.existsSync(lock)){
      const {pid}=JSON.parse(fs.readFileSync(lock,'utf8'));
      if(!Number.isSafeInteger(pid)||pid<1)throw Error('Invalid lock; inspect manually');
      try{process.kill(pid,0);throw Error('Lock owner PID is still running; recovery refused');}
      catch(e){if(e.code!=='ESRCH')throw e;}
      fs.unlinkSync(lock);
    }
    acquire();
    const s=readState(stateFile);s.pending=null;note(s,'recovered-interrupted-state',s.active?.sha);persist(s);
    console.log('Recovery state cleared. Run start to boot the last confirmed release.');return;
  }
  acquire();
  const s=readState(stateFile);
  if(s.pending)throw Error('Interrupted deployment is recorded. Stop production, then run recover.');
  // Operator must stop manual production/previous controller before deploying.
  await portsFree([3100,3101,55432]);
  let target;
  if(!s.active) {
    if(supervised)throw Error('No previously approved active release');
    if(action!=='start')throw Error('Run start once to register the existing production release');
    const sha=git(['rev-parse','HEAD'],baseline);target=release(sha,'baseline');
    verifyCheckout(baseline,sha);resolveRemote(sha);
  }else{
    verifyCheckout(dirFor(s.active),s.active.sha);
    if(['deploy','test-rollback'].includes(action)){
      if(git(['status','--porcelain','--untracked-files=normal']))throw Error('Commit or resolve development changes before deploying');
      let sha;
      try{sha=resolveRemote(request)}catch(e){note(s,'deployment-preflight-failed',null);persist(s);throw e;}
      if(sha===s.active.sha)throw Error('That commit is already active. Use start or choose a newer commit.');
      try{checkSchema(s.active.sha,sha);target=prepare(sha)}
      catch(e){note(s,'deployment-preflight-failed',sha);persist(s);throw e;}
    }else if(action==='rollback'){
      if(!s.previous)throw Error('No previous healthy release is recorded');
      target=s.previous;verifyCheckout(dirFor(target),target.sha);checkSchema(s.active.sha,target.sha,true);
    }else target=s.active;
  }
  if(quitting)return;
  if(action==='deploy'||action==='rollback'){note(s,action==='deploy'?'deployment-requested':'manual-rollback-requested',target.sha);persist(s);}
  await startDb();
  // Only the explicitly invoked local release controller may ever access DDL credentials.
  // A normal watchdog restart launches the confirmed release with the already-applied schema.
  if(!supervised){
    try {
      const {runProductionMigrations}=require(path.join(dev,'scripts','production-db-migrations.cjs'));
      await runProductionMigrations({target,project:dirFor(target),productionRoot:prod,dataDirectory:data,secret:path.join(path.dirname(secrets),'postgres-admin.env'),action,approve:approveMigrations,run,writeState,childEnv,cancelled:()=>quitting});
    }catch(e){note(s,'deployment-preflight-failed',target.sha);persist(s);throw e;}
  }
  let result;
  if(supervised){
    // An ordinary restart never changes the approved active release or retries a different release.
    const child=await launch(target);await ready(child);
    if(quitting)throw Error('cancelled');
    note(s,'watchdog-startup-healthy',target.sha);persist(s);result={child,rolledBack:false};
  }else result=await transition({state:s,target,persist,launch,ready,stop,cancelled:()=>quitting,simulate:action==='test-rollback',onEvent:console.log});
  if(result.rolledBack){
    console.log('ROLLBACK SUCCESS: '+s.active.sha.slice(0,12)+' is healthy.');
    if(action!=='test-rollback')process.exitCode=1;
  }else console.log('RELEASE HEALTHY: '+s.active.sha.slice(0,12));
  console.log('Production is running. Keep this window open; Ctrl+C stops only production.');
  if(supervised){
    let failures=0, nextProbe=0;
    reportWatch('healthy');
    while(alive(result.child)&&!quitting){
      if(Date.now()>=nextProbe){
        let ok=false;try{ok=await probe(result.child)}catch{}
        if(quitting)break;
        failures=ok?0:failures+1;reportWatch(ok?'healthy':'unresponsive',failures);
        if(failures>=3){note(s,'application-unhealthy',s.active.sha);persist(s);throw Error('Three production health probes failed');}
        nextProbe=Date.now()+10000;
      }
      await delay(500);
    }
  }else while(alive(result.child)&&!quitting)await delay(500);
  if(!quitting){note(s,'application-exited-after-readiness',s.active.sha);persist(s);throw Error('Production exited after readiness; restart with start.');}
}
if(supervised){
  process.on('disconnect',()=>{quitting=true;});
  process.on('message',msg=>{
    if(msg?.type==='production-watchdog-stop')quitting=true;
    if(msg?.type==='production-watchdog-test-crash'&&liveChild&&alive(liveChild))liveChild.kill();
  });
}
process.on('SIGINT',()=>{quitting=true;});process.on('SIGTERM',()=>{quitting=true;});
main().catch(e=>{if(!quitting){console.error('Production release:',e.message);process.exitCode=1;}}).finally(async()=>{
  try{if(liveChild)await stop(liveChild);if(pgStarted)stopDb();}
  catch(e){console.error('Shutdown incomplete:',e.message);process.exitCode=1;}
  finally{unlock();if(supervised&&process.connected)process.disconnect();}
});
