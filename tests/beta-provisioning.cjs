'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {execFile,execFileSync}=require('node:child_process');
const {randomInt}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {layout,operate,connect,close,withServer,binTools,readCredentials,readPlan}=require('../scripts/hosted-beta-db.cjs');
const {assertIdentity,ledger}=require('../database-migrations');
const {readRuntimeConfig,assertDatabaseIdentity}=require('../runtime-config');
const {parseEnv,promisify}=require('node:util');
const {absent}=require('../scripts/production-lock-recovery.cjs');

const releaseSha='e'.repeat(40);
const originalPlan=readPlan(path.resolve(__dirname,'..'));
function newRoot(parent,name){
 const root=path.join(parent,name,'Nitefall-Beta');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 if(process.platform==='win32'){
  const command=`$ErrorActionPreference='Stop'
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true,$false)
  $me=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  Set-Acl -LiteralPath $env:NITEFALL_FIXTURE_ROOT -AclObject $acl`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
   env:{...process.env,NITEFALL_FIXTURE_ROOT:root},windowsHide:true,stdio:'ignore'
  });
 }
 return root;
}
const listen=port=>new Promise((resolve,reject)=>{
 const listener=net.createServer();
 listener.once('error',reject);
 listener.listen(port,'127.0.0.1',()=>resolve(listener));
});
const stop=listener=>new Promise(resolve=>listener.close(resolve));
async function reservePort(){
 // Use a listener port below the Windows and Ubuntu default dynamic ranges.
 // The test closes and reopens it repeatedly, so outbound sockets should not
 // be competing for it during a gap between the test's postmasters.
 for(let attempt=0;attempt<20;attempt++){
  try{return await listen(randomInt(20000,30000));}
  catch(error){if(!['EADDRINUSE','EACCES'].includes(error.code))throw error;}
 }
 throw Error('No disposable loopback port available');
}
function setBroadFixtureAccess(dir,enable){
 if(process.platform!=='win32'){
  fs.chmodSync(dir,enable?0o755:0o700);
  return;
 }
 const command=`$ErrorActionPreference='Stop'
 $dir=$env:NITEFALL_FIXTURE_ROOT
 $acl=Get-Acl -LiteralPath $dir
 $sid=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
 $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','Allow')
 if ($env:NITEFALL_FIXTURE_BROAD -eq '1') { $acl.AddAccessRule($rule) } else { $acl.RemoveAccessRuleSpecific($rule) }
 Set-Acl -LiteralPath $dir -AclObject $acl`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
  env:{...process.env,NITEFALL_FIXTURE_ROOT:dir,NITEFALL_FIXTURE_BROAD:enable?'1':'0'},windowsHide:true,stdio:'ignore'
 });
}
const withClient=async(p,role,password,work)=>{
 const client=await connect(p,role,password);
 try{return await work(client);}finally{await close(client);}
};
const operations=process.argv[4]==='--operations';
const postgresBin=process.argv[2]==='--postgres'&&(process.argv.length===4||operations&&process.argv.length===5)?process.argv[3]:undefined;

async function main(){
 assert.ok(process.argv.length===2||postgresBin,'Expected no arguments or --postgres <absolute bin>');
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-beta-provision-test-'));
 // Only the fixture's module API accepts alternate ports. The CLI fixes 55433.
 const reservation=await reservePort();
 const port=reservation.address().port;
 try{
  const root=newRoot(parent,'first'),p=layout(root,port);
  const run=(action,extra={})=>operate({action,p,bin:postgresBin,releaseSha,plan:originalPlan,...extra});
  assert.equal(layout(root).port,55433);
  for(const invalid of [path.join(parent,'Nitefall'),path.join(parent,'Nitefall-Production'),path.join(parent,'Nitefall-Production','Nitefall-Beta')]){
   assert.throws(()=>layout(invalid),/expected-dedicated-beta-root/);
  }
  for(const reserved of [5432,55432])assert.throws(()=>layout(root,reserved),/invalid-beta-port/);
  const unprotected=path.join(parent,'unprotected','Nitefall-Beta');
  fs.mkdirSync(unprotected,{recursive:true,mode:0o755});
  if(process.platform!=='win32')fs.chmodSync(unprotected,0o755);
  await assert.rejects(run('status',{p:layout(unprotected,port)}),/beta-root-permissions/);
  assert.equal(await run('status'),'unprovisioned');
  fs.writeFileSync(path.join(root,'existing'), 'fixture');
  assert.equal(await run('status'),'incomplete-or-occupied');
  await assert.rejects(run('provision'),/beta-root-not-empty/);
  assert.equal(fs.readFileSync(path.join(root,'existing'),'utf8'),'fixture');
  fs.unlinkSync(path.join(root,'existing'));
  fs.writeFileSync(p.ready,JSON.stringify({version:1,identity:{environment:'production',database:'nitefall',port,dataDirectory:p.data}}));
  await assert.rejects(run('status'),/beta-filesystem-identity-mismatch/);
  fs.unlinkSync(p.ready);
  if(!postgresBin){
   console.log('PASS: beta-only root and port, production identity refusal, existing data preservation, and interrupted state detection.');
   return;
  }
  await assert.rejects(run('provision'),/beta-port-unavailable/);
  assert.equal(await run('status'),'unprovisioned');
  await stop(reservation);
  assert.equal(await run('provision'),'provisioned');
  assert.equal(await run('status'),'provisioned');
  await assert.rejects(run('provision'),/beta-root-not-empty/);
  fs.mkdirSync(p.lock);
  try{await assert.rejects(run('migrate'),/beta-operation-lock-present/);}
  finally{fs.rmdirSync(p.lock);}
  setBroadFixtureAccess(p.archives,true);
  try{await assert.rejects(run('migrate'),/beta-path-permissions/);}
  finally{setBroadFixtureAccess(p.archives,false);}
  assert.equal(await run('migrate'),'up-to-date');

  const role='nitefall_migrator',tools=binTools(postgresBin);
  const get=(name,roleName)=>readCredentials(p,name+'.env',roleName);
  const app=get('application','nitefall_app'),backup=get('backup','nitefall_backup'),migration=get('migration',role);
  const env=parseEnv(fs.readFileSync(path.join(p.secrets,'application.env'),'utf8'));
  const moderator=env.NITEFALL_ADMIN_DB_PASSWORD;
  const profile=readRuntimeConfig({...env,PGPORT:'55433',NITEFALL_BETA_HOST:'beta.nitefall.example',
   NITEFALL_BETA_INVITE:'c'.repeat(43),NITEFALL_TURN_KEY_ID:'a'.repeat(32),NITEFALL_TURN_KEY_API_TOKEN:'b'.repeat(64),
   NITEFALL_BETA_ACCESS_TEAM:'fixture-team',NITEFALL_BETA_ACCESS_AUDIENCE:'f'.repeat(64)});
  assert.equal(new Set([app,backup,migration,moderator,env.NITEFALL_ADMIN_PASSWORD]).size,5);
  assert.equal(fs.existsSync(path.join(p.secrets,'initdb-password.tmp')),false);
  if(operations){
   const B=require('../scripts/beta-operations.cjs'),A=require('../scripts/Beta-Backup.cjs'),C=require('../scripts/production-backup-core.cjs');
   const {checkSchema}=require('../scripts/Beta-Release.cjs');
   const store=await B.workspace(newRoot(parent,'backup'),{backup:true});
   const repo=path.resolve(__dirname,'..');
   let name;
   const archiveTarget={...store,port};
   await withServer(p,tools,async()=>{
    await checkSchema(p,{env,source:p},repo);
    await assert.rejects(checkSchema(p,{env,source:{data:path.join(parent,'foreign')}},repo),/directory-mismatch/);
    name=await A.backup(archiveTarget,{env:{PGPASSWORD:backup},source:p},tools);
   });
   await assert.rejects(C.verifyPair(store.archives,name),/Wrong backup identity/);
   let reserved=await reservePort();
   if(reserved.address().port===port){
    const firstReservation=reserved;
    try{reserved=await reservePort();}finally{await stop(firstReservation);}
   }
   const restorePort=reserved.address().port;
   await stop(reserved);
   const receipt=await A.restore(archiveTarget,tools,restorePort);
   assert.equal(receipt.archive,name);
   assert.equal(await A.prune(archiveTarget,receipt),0);
   await assert.rejects(A.prune(archiveTarget,{...receipt,sourcePort:55432}),/beta-restore-receipt-invalid/);
   await assert.rejects(A.prune(archiveTarget,{...receipt,verifiedAt:'2020-01-01T00:00:00Z'}),/beta-restore-receipt-invalid/);
   await assert.rejects(A.restore(archiveTarget,tools,55434),/beta-restore-port-invalid/);
   await assert.rejects(A.restore(archiveTarget,tools,port),/beta-restore-port-invalid/);
   fs.appendFileSync(path.join(store.archives,name),'corruption');
   await assert.rejects(A.restore(archiveTarget,tools,restorePort),/Backup length mismatch/);
   console.log('PASS: beta archive identity, backup, scratch restore, grants, migration attestation, and integrity refusal.');
  }
  const denied=(c,sql)=>assert.rejects(c.query(sql),{code:'42501'});
  await withServer(p,tools,async()=>{
   await assert.rejects(run('migrate'),/beta-postmaster-already-present/);
   const anotherAppPassword=require('node:crypto').randomBytes(32).toString('hex');
   await assert.rejects(connect(p,'nitefall_app',anotherAppPassword),{code:'28P01'});
   await assert.rejects(connect(p,'nitefall_app',moderator),{code:'28P01'});
   await assert.rejects(connect(p,'nitefall_app',app,'postgres'),{code:'28000'});
   await withClient(p,'nitefall_app',app,async c=>{
    await assertDatabaseIdentity(c,{...profile,dbPort:p.port});
    await assert.rejects(assertDatabaseIdentity(c,{...profile,name:'production',dbPort:p.port}),/identity mismatch/);
    await denied(c,'ALTER TABLE nitefall.sessions ADD COLUMN denied text');
    await denied(c,'CREATE TEMP TABLE denied (id int)');
    await denied(c,'DELETE FROM nitefall.sessions');
    await denied(c,'UPDATE nitefall.environment_identity SET environment=\'production\'');
    await denied(c,'SELECT nitefall.beta_data_directory()');
    assert.equal((await c.query('SELECT count(*)::int AS n FROM nitefall.sessions')).rows[0].n,0);
    await c.query('SELECT * FROM nitefall.cleanup_expired_sessions()');
   });
   await withClient(p,'nitefall_moderator',moderator,async c=>{
    await c.query('SELECT id FROM nitefall.sessions');
    await c.query("UPDATE nitefall.reports SET status='dismissed' WHERE false");
    await denied(c,'SELECT token_hash FROM nitefall.sessions');
    await denied(c,'INSERT INTO nitefall.sessions DEFAULT VALUES');
    await denied(c,'CREATE TABLE nitefall.denied (id int)');
    await denied(c,'SELECT * FROM nitefall.cleanup_expired_sessions()');
   });
   await withClient(p,'nitefall_backup',backup,async c=>{
    await assertIdentity(c,{environment:'beta',port,role:'nitefall_backup',dataDirectory:p.data});
    await c.query('SET default_transaction_read_only=off');
    await denied(c,'DELETE FROM nitefall.reports');
    await denied(c,'CREATE TABLE nitefall.denied (id int)');
    const {rows}=await c.query(`SELECT
     (SELECT count(*)::int FROM nitefall.reports) AS reports,(SELECT count(*)::int FROM nitefall.blocks) AS blocks,
     (SELECT count(*)::int FROM nitefall.bans) AS bans,(SELECT count(*)::int FROM nitefall.moderation_actions) AS moderation,
     (SELECT count(*)::int FROM nitefall.analytics_daily) AS analytics,
     (SELECT count(*)::int FROM nitefall.analytics_presence) AS presence,(SELECT count(*)::int FROM nitefall.analytics_regions) AS regions`);
    assert.deepEqual(rows[0],{reports:0,blocks:0,bans:0,moderation:0,analytics:0,presence:0,regions:0});
   });
   await withClient(p,role,migration,async c=>{
    await assertIdentity(c,{environment:'beta',port,role,dataDirectory:p.data});
    await assert.rejects(assertIdentity(c,{environment:'beta',port,role,dataDirectory:path.join(parent,'wrong')}),/directory-mismatch/);
    await denied(c,'ALTER TABLE nitefall.environment_identity ADD COLUMN denied text');
    await denied(c,'ALTER FUNCTION nitefall.cleanup_expired_sessions() RENAME TO denied');
    const cleanup=(await c.query(`SELECT rolname,rolcanlogin,rolsuper,
      has_table_privilege(rolname,'nitefall.environment_identity','UPDATE') AS marker_write
      FROM pg_proc JOIN pg_roles ON pg_proc.proowner=pg_roles.oid
      WHERE pg_proc.oid='nitefall.cleanup_expired_sessions()'::regprocedure`)).rows[0];
    assert.deepEqual(cleanup,{rolname:'nitefall_cleanup',rolcanlogin:false,rolsuper:false,marker_write:false});
    await denied(c,'CREATE ROLE denied');
    await denied(c,'SET ROLE nitefall_cleanup');
    await denied(c,"SELECT current_setting('data_directory')");
   });
  });

  const candidate=path.join(parent,'candidate','db-migrations');
  fs.mkdirSync(candidate,{recursive:true});
  for(const item of originalPlan.items)fs.copyFileSync(path.join(__dirname,'../db-migrations',item.name+'.sql'),path.join(candidate,item.name+'.sql'));
  const version=String(originalPlan.items.length+1).padStart(4,'0');
  const sql=path.join(candidate,version+'_beta_probe.sql');
  const plan=()=>readPlan(path.dirname(candidate));
  fs.writeFileSync(sql,'ALTER TABLE nitefall.reports ADD COLUMN beta_probe text;\nCREATE INDEX idx_beta_probe ON nitefall.reports(missing_column);\n');
  await assert.rejects(run('migrate',{plan:plan()}),{code:'42703'});
  await withServer(p,tools,()=>withClient(p,role,migration,async c=>{
   assert.equal((await ledger(c)).length,originalPlan.items.length+1);
   await assert.rejects(c.query('SELECT beta_probe FROM nitefall.reports'),{code:'42703'});
  }));
  fs.writeFileSync(sql,'ALTER TABLE nitefall.reports ADD COLUMN beta_probe text;\n');
  assert.equal(await run('migrate',{plan:plan()}),'applied');
  assert.equal(await run('migrate',{plan:plan()}),'up-to-date');
  for(const folder of fs.readdirSync(p.archives)){
   const names=fs.readdirSync(path.join(p.archives,folder));
   assert.equal(names.length,3);
   assert.ok(names.every(name=>/^nitefall-\d{8}-\d{9}Z\.dump(?:\.sha256|\.manifest\.json)?$/.test(name)));
  }
  await assert.rejects(withServer(p,tools,async()=>{
   const postmasterPid=Number(fs.readFileSync(path.join(p.data,'postmaster.pid'),'utf8').split(/\r?\n/,1)[0]);
   assert.ok(Number.isSafeInteger(postmasterPid)&&postmasterPid>0);
   await promisify(execFile)(tools.pg_ctl,['-D',p.data,'-m','fast','-w','-t','30','stop'],{windowsHide:true,timeout:35000});
   // pg_ctl waits for PID-file removal. Wait for the fixture process itself.
   const signal=AbortSignal.timeout(5000);
   while(!absent(postmasterPid))await delay(20,undefined,{signal});
  }),/beta-postgres-exited-before-shutdown/);
  assert.equal(fs.existsSync(path.join(p.data,'postmaster.pid')),false);

  let cancelledCalls=0;
  const interrupted=layout(newRoot(parent,'interrupted'),port);
  await assert.rejects(run('provision',{p:interrupted,cancelled:()=>++cancelledCalls>1}),/beta-operation-cancelled/);
  assert.equal(await run('status',{p:interrupted}),'incomplete-or-occupied');
  assert.equal(fs.existsSync(path.join(interrupted.data,'postmaster.pid')),false);
  await assert.rejects(run('provision',{p:interrupted}),/beta-root-not-empty/);
  fs.renameSync(interrupted.root,path.join(path.dirname(interrupted.root),'kept-for-review'));
  const retry=layout(newRoot(parent,'interrupted'),port);
  assert.equal(await run('provision',{p:retry}),'provisioned');
  const retryApp=readCredentials(retry,'application.env','nitefall_app');
  assert.ok(app!==retryApp,'Independent clusters must have different credentials');
  await withServer(retry,tools,async()=>{
   await assert.rejects(connect(retry,'nitefall_app',app),{code:'28P01'});
   await withClient(retry,'nitefall_app',retryApp,async c=>assert.equal((await c.query('SELECT 1 AS n')).rows[0].n,1));
   const fixtureAdmin=readCredentials(retry,'postgres-admin.env','postgres','postgres');
   await withClient(retry,'postgres',fixtureAdmin,c=>c.query(`ALTER TABLE nitefall.environment_identity DROP CONSTRAINT environment_identity_environment_check;
    UPDATE nitefall.environment_identity SET environment='production'`));
  });
  await assert.rejects(run('migrate',{p:retry,plan:plan()}),/database-identity-mismatch/);
  fs.appendFileSync(path.join(p.data,'postgresql.conf'),'\n# unexpected local edit\n');
  await assert.rejects(run('migrate',{plan:plan()}),/beta-cluster-files-changed/);
  console.log('PASS: disposable PostgreSQL provisioning, grants, separate credentials, empty data, migration transaction and backup, interruption recovery, and refusal guards.');
 }finally{
  if(reservation.listening)await stop(reservation);
  const pending=fs.readdirSync(parent,{recursive:true}).some(file=>path.basename(file)==='postmaster.pid');
  if(!pending)fs.rmSync(parent,{recursive:true,force:true,maxRetries:4,retryDelay:200});
 }
}
main().catch(err=>{
 const frame=err.stack?.split('\n').map(line=>line.match(/(?:hosted-beta-db|beta-provisioning)\.cjs:\d+:\d+/)?.[0]).find(Boolean);
 console.error(err.betaCode||err.migrationCode||err.code||'beta-fixture-failed',frame||'');
 process.exitCode=1;
});
