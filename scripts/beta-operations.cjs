'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {parseEnv}=require('node:util');
const db=require('./hosted-beta-db.cjs');
const {readRuntimeConfig,profileFor}=require('../runtime-config');
const core=require('./production-release-core.cjs');
const {absent,optionalLock}=require('./production-lock-recovery.cjs');
const profile=profileFor({NITEFALL_ENV:'beta',NODE_ENV:'production'});
const ports=[profile.publicPort,profile.adminPort];
const repo='dmtaheri/nitefall';
const cwd=path.resolve(__dirname,'..');
const fail=code=>{throw Object.assign(Error(code),{betaCode:code});};
function exists(file){
 try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function sub(root,name){
 const dir=path.join(root,name);
 try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 return db.directory(dir)&&dir;
}
async function workspace(root,{backup=false}={}){
 const p=db.layout(root);
 await db.requirePrivateRoot(root);
 p.config=sub(root,'Config');
 if(backup){
  p.backups=sub(root,'DatabaseBackup');
  p.archives=sub(p.backups,'Archives');p.tests=sub(p.backups,'RestoreTests');
  await db.requirePrivatePaths([p.config,p.backups,p.archives,p.tests]);
  return p;
 }
 p.deploy=sub(root,'Deployment');p.releases=sub(root,'Releases');p.watch=sub(root,'Watchdog');
 p.state=path.join(p.deploy,'state.json');p.controller=path.join(p.deploy,'controller.lock');
 p.supervisor=path.join(p.watch,'supervisor.lock');p.gate=path.join(p.deploy,'recovery.gate');
 p.paused=path.join(p.watch,'paused');p.upgrade=path.join(p.watch,'upgrade.json');
 await db.requirePrivatePaths([p.config,p.deploy,p.releases,p.watch]);
 return p;
}
async function configuration(p,backup=false){
 const envFile=path.join(p.config,backup?'backup.env':'application.env');
 const identityFile=path.join(p.config,'database.json');
 for(const file of [envFile,identityFile])db.regular(file,16384);
 await db.requirePrivatePaths([envFile,identityFile]);
 const env=parseEnv(db.read(envFile,16384)),identity=JSON.parse(db.read(identityFile,16384));
 if(identity.environment!=='beta'||identity.port!==p.port||typeof identity.root!=='string')fail('beta-database-config');
 const source=db.layout(identity.root);
 if(process.platform==='win32'?source.root.toLowerCase()===p.root.toLowerCase():source.root===p.root)fail('beta-database-account-boundary');
 if(backup){
  if(env.PGHOST!=='127.0.0.1'||env.PGPORT!==String(p.port)||env.PGDATABASE!=='nitefall'||env.PGUSER!=='nitefall_backup'||
     !/^[a-f0-9]{64}$/.test(env.PGPASSWORD))fail('beta-backup-config');
 }else if(readRuntimeConfig(env).name!=='beta')fail('beta-application-config');
 return {env,source};
}
function state(p){
 if(exists(p.state))db.regular(p.state,65536);
 const s=core.readState(p.state);
 if(exists(p.state)&&s.environment!=='beta'||[s.active,s.previous,s.pending].some(r=>r&&r.kind!=='release'))fail('beta-journal-identity');
 return s;
}
const persist=(p,s)=>core.writeState(p.state,{...s,environment:'beta'});
function acquire(file){
 const record={environment:'beta',pid:process.pid,time:new Date().toISOString(),id:randomUUID()};
 db.ownFile(file,JSON.stringify(record));
 return {record,release(){
  if(lock(file)?.id!==record.id)fail('beta-lock-changed');
  fs.unlinkSync(file);
 }};
}
function lock(file){
 const item=optionalLock(file);
 if(!item)return null;
 db.regular(file,4096);
 const record=JSON.parse(item.raw);
 if(record.environment!=='beta'||!/^[a-f0-9-]{36}$/.test(record.id))fail('beta-lock-identity');
 return {...item,id:record.id};
}
const sleep=core.delay;
const childFile=(file,id)=>file+'.child-'+id;
function childAbsent(file,item){
 if(!item||!exists(childFile(file,item.id)))return true;
 const pid=Number(db.read(childFile(file,item.id),64));
 return Number.isSafeInteger(pid)&&pid>0&&absent(pid);
}
function requestStop(file){
 const current=lock(file);
 if(!current||absent(current.pid))fail('beta-lock-owner-absent');
 const marker=file+'.stop-'+current.id;
 if(!exists(marker))db.ownFile(marker,'beta\n');
}
function stopRequested(file,owner){
 const marker=file+'.stop-'+owner.id;
 if(!exists(marker))return false;
 db.regular(marker,64);
 fs.unlinkSync(marker);
 return true;
}
async function freePorts(){for(const port of ports)await db.portFree(port);}
async function recover(p,{pending=false,supervisor=false,offline=false,exceptSupervisor=false,allowUpgrade=false,probePorts=freePorts}={}){
 const gate=acquire(p.gate);
 try{
  if((offline||pending)&&!exists(p.paused))fail('beta-watchdog-must-be-paused');
  if(exists(p.upgrade)&&!allowUpgrade)fail('beta-upgrade-incomplete');
  const original=state(p);
  if(original.pending&&!pending)fail('beta-deployment-interrupted');
  const files=[p.controller,...(supervisor?[p.supervisor]:[])];
  if(!supervisor&&!exceptSupervisor&&lock(p.supervisor))fail('beta-supervisor-lock-present');
  const records=files.map(lock);
  if(records.some((item,i)=>item&&(Date.now()-item.t<30000||!absent(item.pid)||!childAbsent(files[i],item))))fail('beta-lock-owner-active-or-uncertain');
  await probePorts();
  if(JSON.stringify(state(p))!==JSON.stringify(original)||files.some((file,i)=>lock(file)?.raw!==records[i]?.raw))fail('beta-lock-changed');
  if(records.some((item,i)=>item&&(!absent(item.pid)||!childAbsent(files[i],item))))fail('beta-lock-owner-active-or-uncertain');
  for(const item of records.filter(Boolean))fs.renameSync(item.p,item.p+'.stale-'+randomUUID());
  if(pending&&original.pending){
   original.pending=null;core.note(original,'recovered-interrupted-state',original.active?.sha);persist(p,original);
  }
  return records.filter(Boolean).length;
 }finally{gate.release();}
}
async function recoverGate(p,probePorts=freePorts){
 if(!exists(p.paused)||exists(p.upgrade))fail('beta-gate-recovery-refused');
 const guard=acquire(p.gate+'.repair');
 try{
  const stale=lock(p.gate);
  if(!stale||Date.now()-stale.t<30000||!absent(stale.pid))fail('beta-lock-owner-active-or-uncertain');
  for(const file of [p.controller,p.supervisor]){
   const item=lock(file);
   if(item&&(!absent(item.pid)||!childAbsent(file,item)))fail('beta-lock-owner-active-or-uncertain');
  }
  await probePorts();
  if(lock(p.gate)?.raw!==stale.raw||!absent(stale.pid)||!exists(p.paused)||exists(p.upgrade))fail('beta-lock-changed');
  fs.renameSync(p.gate,p.gate+'.stale-'+randomUUID());
 }finally{guard.release();}
}
function run(exe,args,{dir=cwd,timeout=120000,allow=false}={}){
 const result=spawnSync(exe,args,{cwd:dir,timeout,env:db.childEnv(),windowsHide:true,encoding:'utf8',
  stdio:['ignore','pipe','pipe'],maxBuffer:4*1024*1024});
 if(result.error||result.signal||(!allow&&result.status!==0))fail('beta-tool-command-failed');
 return result;
}
const git=(args,dir)=>run('git',args,{dir}).stdout.trim();
function verifyControlStore(dir){
 const gitDir=path.join(dir,'.git'),objects=path.join(gitDir,'objects');
 db.directory(gitDir);db.directory(objects);db.directory(path.join(objects,'info'));
 if(['alternates','http-alternates'].some(name=>exists(path.join(objects,'info',name))))fail('beta-controller-checkout-must-be-independent');
 return gitDir;
}
function controllerCheckout(p){
 db.directory(path.join(p.root,'Control'));
 if(fs.realpathSync.native(cwd)!==fs.realpathSync.native(path.join(p.root,'Control')))fail('beta-controller-checkout-location');
 const gitDir=verifyControlStore(cwd);
 if(!['https://github.com/'+repo,'https://github.com/'+repo+'.git','git@github.com:'+repo+'.git'].includes(git(['remote','get-url','origin'])))fail('beta-unexpected-origin');
 const common=git(['rev-parse','--path-format=absolute','--git-common-dir']);
 if(fs.realpathSync.native(common)!==fs.realpathSync.native(gitDir))fail('beta-controller-checkout-must-be-independent');
}
function verifyCI(details,sha){
 core.verifyRunDetail(details,sha);
 require('../dast-status').verifyChecks(details,sha);
 require('../sast-scan').verifyChecks(details);
 require('../secret-scan').verifyChecks(details);
 require('../database-migrations').verifyMigrationChecks(details);
 const job=details.jobs.find(j=>j.name==='Regression checks'&&j.conclusion==='success');
 for(const name of ['Verify isolated hosted beta provisioning','Verify isolated hosted beta operations','Verify beta watchdog launcher recovery']){
  if(!job?.steps?.some(step=>step.name===name&&step.conclusion==='success'))fail('beta-ci-verification-required');
 }
}
function resolveCandidate(request){
 if(request!=='main'&&!core.SHA.test(request))fail('beta-release-sha-required');
 git(['fetch','--no-tags','origin','+refs/heads/main:refs/remotes/origin/main']);
 const sha=request==='main'?git(['rev-parse','refs/remotes/origin/main']):request;
 if(!core.SHA.test(sha)||run('git',['merge-base','--is-ancestor',sha,'refs/remotes/origin/main'],{allow:true}).status!==0)
  fail('beta-release-not-on-main');
 const args=['--repo',repo];
 const list=JSON.parse(run('gh',['run','list',...args,'--workflow','nitefall-regression.yml','--branch','main','--commit',sha,
  '--limit','20','--json','databaseId,headSha,headBranch,status,conclusion,event,createdAt']).stdout);
 const runId=core.approvedRun(list,sha);
 const details=JSON.parse(run('gh',['run','view',String(runId),...args,'--json','headSha,status,conclusion,jobs']).stdout);
 verifyCI(details,sha);
 return {sha,runId};
}
function verifyRelease(p,sha){
 if(!core.SHA.test(sha))fail('beta-release-sha-required');
 const receipt=JSON.parse(db.read(path.join(p.deploy,sha+'.json'),8192));
 if(receipt.environment!=='beta'||receipt.sha!==sha||!Number.isSafeInteger(receipt.runId)||receipt.runId<1)fail('beta-release-receipt-invalid');
 const dir=path.join(p.releases,sha);
 db.directory(dir);
 const common=git(['rev-parse','--path-format=absolute','--git-common-dir'],dir);
 if(git(['rev-parse','HEAD'],dir)!==sha||run('git',['symbolic-ref','-q','HEAD'],{dir,allow:true}).status!==1||
  git(['status','--porcelain','--untracked-files=normal'],dir)||
  fs.realpathSync.native(common)!==fs.realpathSync.native(path.join(cwd,'.git')))fail('beta-release-checkout-invalid');
 const dependencies=path.join(dir,'node_modules');
 db.directory(dependencies);
 for(const name of ['pg','express','socket.io'])db.directory(path.join(dependencies,name));
 for(const file of ['server.js','production-readiness.js','beta-owner-ipc.js','node_modules/pg/package.json'])db.regular(path.join(dir,file));
 return dir;
}
function prepare(p,request){
 const {sha,runId}=resolveCandidate(request);
 const opts={cwd,sha,runId};
 require('../secret-scan').deploymentCheck({...opts,dir:sub(p.root,'SecretScan')});
 require('../sast-scan').deploymentCheck({...opts,dir:sub(p.root,'Sast')});
 if(exists(path.join(p.releases,sha)))verifyRelease(p,sha);
 else{
  const dir=path.join(p.releases,sha);
  git(['worktree','add','--detach',dir,sha]);
  if(process.platform==='win32'){
   const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
   db.regular(npm);
   run(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{dir,timeout:300000});
  }else run('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{dir,timeout:300000});
  db.ownFile(path.join(p.deploy,sha+'.json'),JSON.stringify({environment:'beta',sha,runId}));
  verifyRelease(p,sha);
 }
 return core.release(sha,'release');
}
function checkSchemaChange(from,to,rollback){
 const diff=run('git',['diff','--name-status','--no-renames','-z',from,to]).stdout;
 require('../database-migrations').schemaDiffAllowed(diff,{rollback,schemaChanged:core.schemaChanged});
}
module.exports={workspace,configuration,state,persist,acquire,lock,childFile,requestStop,stopRequested,freePorts,recover,recoverGate,
 exists,sub,controllerCheckout,verifyControlStore,verifyCI,verifyRelease,prepare,checkSchemaChange,sleep,ports,fail};
