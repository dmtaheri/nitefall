'use strict';
// Windows-only production backup and isolated, disposable restore test.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{parseEnv}=require('node:util');
const C=require('./production-backup-core.cjs');
const prod=path.join(process.env.LOCALAPPDATA||'','Nitefall-Production'),root=path.join(prod,'DatabaseBackup');
const archives=path.join(root,'Archives'),tests=path.join(root,'RestoreTests'),log=path.join(root,'backup.log');
const restoreStatus=path.join(root,'restore-status.json'),lockPath=path.join(root,'operation.lock');
const secret=path.join(os.homedir(),'Documents','Nitefall-Secrets','production','backup.env');
const baseline=path.join(os.homedir(),'Documents','Nitefall','Nitefall-Production');
const RESTORE_PORT=55434;
const keep=new Set('PATH SYSTEMROOT WINDIR COMSPEC PATHEXT HOME USERPROFILE LOCALAPPDATA APPDATA TEMP TMP LANG TZ USERNAME USERDOMAIN OS SYSTEMDRIVE PROGRAMFILES PROGRAMFILES(X86) PROGRAMDATA COMMONPROGRAMFILES HOMEDRIVE HOMEPATH PUBLIC COMPUTERNAME NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE'.split(' '));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>keep.has(k.toUpperCase())));
let pgBin,Client,lock,logKind='backup';
function writeLog(line){fs.appendFileSync(log,new Date().toISOString()+' '+line+'\n',{encoding:'utf8',mode:0o600});}
function statusWrite(data){const p=restoreStatus+'.'+crypto.randomUUID()+'.tmp';try{fs.writeFileSync(p,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(p,restoreStatus);}finally{if(fs.existsSync(p))fs.unlinkSync(p)}}
function fail(reason){throw Object.assign(Error(reason),{safe:true})}
function run(name,args,{password,ignore=false,timeout=300000,allow=false}={}){
 const exe=path.join(pgBin,name+'.exe');C.safeFile(exe);
 const r=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout,maxBuffer:4*1024*1024,env:{...env,...(password?{PGPASSWORD:password,PGCONNECT_TIMEOUT:'10'}:{})},stdio:ignore?'ignore':['ignore','pipe','pipe']});
 if(r.error)fail(name+' '+(r.error.code||'execution-error'));
 if(r.status!==0&&!allow)fail(name+' exit '+r.status);
 return r;
}
function requirePaths(){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA)fail('Windows production backup runner required');
 C.safeDir(prod);C.safeDir(root);C.safeDir(archives);C.safeDir(tests);
 C.safeFile(path.join(prod,'cluster.json'),16384);
 const cfg=JSON.parse(fs.readFileSync(path.join(prod,'cluster.json'),'utf8').replace(/^\uFEFF/,''));
 if(typeof cfg.PgBin!=='string'||!path.isAbsolute(cfg.PgBin))fail('Invalid PostgreSQL cluster configuration');
 pgBin=C.safeDir(cfg.PgBin);
 for(const n of ['pg_dump','pg_restore','initdb','pg_ctl','postgres'])C.safeFile(path.join(pgBin,n+'.exe'));
 // Use the already installed, pinned baseline production driver; no npm download.
 const driver=require.resolve('pg',{paths:[baseline]});
 const rel=path.relative(path.join(baseline,'node_modules'),driver);
 if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))fail('Production baseline PostgreSQL driver unavailable');
 ({Client}=require(driver));
}
function readCredential(){
 C.safeFile(secret,16384);const e=parseEnv(fs.readFileSync(secret,'utf8'));
 if(e.PGHOST!=='127.0.0.1'||e.PGPORT!=='55432'||e.PGDATABASE!=='nitefall'||e.PGUSER!=='nitefall_backup'||!e.PGPASSWORD)fail('Invalid production backup credentials');
 return e.PGPASSWORD;
}
async function connect(port,database,user,password){
 const c=new Client({host:'127.0.0.1',port,database,user,password,ssl:false,connectionTimeoutMillis:6000,statement_timeout:30000,options:'-c timezone=UTC',application_name:'nitefall-production-backup'});
 await c.connect();return c;
}
const identitySql="SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,environment FROM nitefall.environment_identity WHERE singleton=true";
async function backup(scheduled){
 if(scheduled){
   const names=C.candidateNames(archives);
   if(names.length&&Date.now()-C.timestamp(names[0])<24*3600000){try{await C.verifyPair(archives,names[0]);console.log('Already have a verified backup within 24 hours');return;}catch{}}
 }
 writeLog('START nitefall backup');
 const password=readCredential(),name='nitefall-'+C.stamp()+'.dump',partial=path.join(archives,name+'.partial');
 let c;
 try{
   c=await connect(55432,'nitefall','nitefall_backup',password);
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   const {rows}=await c.query(identitySql);
   assert.equal(rows.length,1);C.verifyIdentity(rows[0],55432,'nitefall_backup');
   assert.equal((await c.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only,'on');
   const version=Number((await c.query('SHOW server_version_num')).rows[0].server_version_num);
   const snapshot=(await c.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
   assert.match(snapshot,/^[0-9A-Fa-f-]+$/);
   const counts=await C.counts(c);
   run('pg_dump',['--host=127.0.0.1','--port=55432','--username=nitefall_backup','--dbname=nitefall','--no-password','--format=custom','--lock-wait-timeout=10000','--snapshot='+snapshot,'--file='+partial],{password,timeout:600000});
   await c.query('COMMIT');
   const toc=run('pg_restore',['--list',partial]).stdout;
   C.checkToc(toc,Object.keys(counts));
   run('pg_restore',['--file=NUL',partial]);
   const manifest=await C.publish({dir:archives,name,partial,counts,serverMajor:Math.floor(version/10000)});
   await C.verifyPair(archives,name);
   writeLog('SUCCESS '+name+' bytes='+manifest.bytes);console.log('PRODUCTION BACKUP VERIFIED:',name);
   // Retention after a new successful backup and a verified previous restore.
   if(fs.existsSync(path.join(root,'retention-14-days.enabled'))&&fs.existsSync(restoreStatus)){
     try{
       C.safeFile(restoreStatus,65536);const rs=JSON.parse(fs.readFileSync(restoreStatus,'utf8'));
       const {good}=await C.inventory(archives);
       const pinned=good.find(x=>x.name===rs.lastSuccess?.archive&&x.m.sha256===rs.lastSuccess?.sha256);
       if(pinned)for(const p of C.retentionPlan(good,pinned.name)){
         // Unpublish dump first, only matched sidecars; never delete unknown files.
         fs.unlinkSync(p.dump);fs.unlinkSync(p.side);fs.unlinkSync(p.manifest);writeLog('RETENTION DELETED '+p.name);
       }
     }catch{writeLog('RETENTION SKIPPED validation-error')}
   }
 } finally {
   if(c){try{await c.query('ROLLBACK')}catch{}await c.end().catch(()=>{})}
   if(fs.existsSync(partial))fs.unlinkSync(partial);
 }
}
function portFree(port){return new Promise((res,rej)=>{const s=net.createServer();s.once('error',()=>rej(Object.assign(Error('Restore port '+port+' is occupied; no process stopped'),{safe:true})));s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(res));});}
function samePath(a,b){return path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase()}
async function restore(){
 logKind='restore';const names=C.candidateNames(archives);if(!names.length)fail('No completed production backup');
 // Fail on a damaged latest archive, never silently report a different backup.
 const old=fs.existsSync(restoreStatus)?JSON.parse(fs.readFileSync(restoreStatus,'utf8')):{};
 const startedAt=new Date().toISOString();statusWrite({version:1,status:'running',archive:names[0],startedAt,lastSuccess:old.lastSuccess||null});
 let job, data, pwFile, started=false,c,completed=null;
 try{
   const pair=await C.verifyPair(archives,names[0]);
   const toolVersion=run('postgres',['--version']).stdout.match(/\b(\d+)\./);
   if(!toolVersion||Number(toolVersion[1])!==pair.m.serverMajor)fail('Restore requires matching PostgreSQL major version');
   await portFree(RESTORE_PORT);
   job=path.join(tests,'run-'+crypto.randomUUID());fs.mkdirSync(job);C.safeDir(job);
   data=path.join(job,'data');pwFile=path.join(job,'password.tmp');
   const password=crypto.randomBytes(32).toString('hex');
   fs.writeFileSync(pwFile,password+'\n',{flag:'wx',mode:0o600});
   run('initdb',['-D',data,'-U','postgres','--auth=scram-sha-256','--encoding=UTF8','--locale=C','--pwfile='+pwFile],{timeout:120000});
   fs.unlinkSync(pwFile);pwFile=null;
   fs.appendFileSync(path.join(data,'postgresql.conf'),"\nlisten_addresses = '127.0.0.1'\nport = "+RESTORE_PORT+"\nmax_connections = 10\nshared_buffers = '32MB'\ntimezone = 'UTC'\n");
   await portFree(RESTORE_PORT);
   // No inherited output pipes, matching repaired Windows production controller.
   started=true;
   run('pg_ctl',['-D',data,'-l',path.join(job,'postgres.log'),'-w','-t','60','start'],{ignore:true,timeout:70000});
   c=await connect(RESTORE_PORT,'postgres','postgres',password);
   const {rows:[id]}=await c.query("SELECT current_database() AS db, current_user AS role, inet_server_port() AS port, current_setting('data_directory') AS dir");
   assert.ok(id.db==='postgres'&&id.role==='postgres'&&Number(id.port)===RESTORE_PORT&&samePath(id.dir,data),'Restore cluster identity mismatch');
   for(const role of ['nitefall_app','nitefall_moderator','nitefall_backup'])await c.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS');
   await c.query('CREATE DATABASE nitefall');
   await c.end();c=null;
   // Always fixed TEST port, never --clean or --create.
   run('pg_restore',['--host=127.0.0.1','--port='+RESTORE_PORT,'--username=postgres','--dbname=nitefall','--no-password','--exit-on-error','--single-transaction',pair.dump],{password,timeout:600000});
   c=await connect(RESTORE_PORT,'nitefall','postgres',password);
   assert.ok(samePath((await c.query('SHOW data_directory')).rows[0].data_directory,data));
   C.verifyIdentity((await c.query(identitySql)).rows[0],RESTORE_PORT,'postgres');
   C.compareCounts(pair.m.counts,await C.counts(c));
   await c.query('ALTER ROLE nitefall_backup IN DATABASE nitefall SET default_transaction_read_only = on');
   const {rows:[priv]}=await c.query("SELECT has_table_privilege('nitefall_app','nitefall.sessions','INSERT') AS app_insert, has_column_privilege('nitefall_moderator','nitefall.reports','status','UPDATE') AS mod_review, has_column_privilege('nitefall_moderator','nitefall.sessions','token_hash','SELECT') AS mod_hash, has_table_privilege('nitefall_backup','nitefall.sessions','SELECT') AS backup_read, has_table_privilege('nitefall_backup','nitefall.sessions','INSERT,UPDATE,DELETE') AS backup_write, has_function_privilege('nitefall_app','nitefall.cleanup_expired_sessions()','EXECUTE') AS cleanup");
   assert.deepEqual(priv,{app_insert:true,mod_review:true,mod_hash:false,backup_read:true,backup_write:false,cleanup:true},'Restored permissions differ');
   completed={archive:pair.name,sha256:pair.m.sha256,verifiedAt:new Date().toISOString(),tables:Object.keys(pair.m.counts).length};
 } catch(e) {
   statusWrite({version:1,status:'failed',archive:names[0],startedAt,error:e.safe?e.message:(e.code||'restore-validation-error'),lastSuccess:old.lastSuccess||null});throw e;
 } finally {
   if(c)await c.end().catch(()=>{});
   if(pwFile&&fs.existsSync(pwFile))fs.unlinkSync(pwFile);
   if(started&&data){
     // Stop only this run's explicit data directory. If uncertain preserve it.
     const st=run('pg_ctl',['-D',data,'status'],{allow:true,timeout:10000});
     if(st.status===0)run('pg_ctl',['-D',data,'-m','fast','-w','-t','60','stop'],{ignore:true,timeout:70000});
     const after=run('pg_ctl',['-D',data,'status'],{allow:true,timeout:10000});
     if(after.status!==3)fail('Restore cluster shutdown uncertain; preserve '+path.basename(job));
   }
   if(job&&fs.existsSync(job))fs.rmSync(job,{recursive:true,force:true,maxRetries:3,retryDelay:300});
 }
 if(completed){statusWrite({version:1,status:'passed',startedAt,lastSuccess:completed});console.log('PRODUCTION RESTORE TEST PASSED:',completed.tables,'tables, row counts and permissions verified');}
}
async function main(){
 requirePaths();
 const action=process.argv[2];if(!['backup','scheduled-backup','restore-test','status'].includes(action)||process.argv.length!==3)fail('Use backup | scheduled-backup | restore-test | status');
 if(action==='status'){
   const {good,invalid}=await C.inventory(archives);
   console.log(JSON.stringify({verifiedBackups:good.length,invalidArchives:invalid.length,latest:good[0]?.m.createdAt||null,bytes:good.reduce((n,x)=>n+x.m.bytes,0),restore:fs.existsSync(restoreStatus)?JSON.parse(fs.readFileSync(restoreStatus,'utf8')):null,operationLock:fs.existsSync(lockPath)},null,2));return;
 }
 try{lock=fs.openSync(lockPath,'wx',0o600);fs.writeFileSync(lock,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));}
 catch(e){if(e.code==='EEXIST'&&action==='scheduled-backup'){console.log('Backup or restore already running; will retry');return;}if(e.code==='EEXIST')fail('Another backup or restore is running; inspect operation.lock');throw e;}
 if(action==='restore-test'){logKind='restore';await restore()}else await backup(action==='scheduled-backup');
}
main().catch(e=>{
 const reason=e.safe?e.message:(typeof e.code==='string'&&/^[A-Z0-9_]{1,32}$/.test(e.code)?e.code:'validation-error');
 if(lock!==undefined)try{
   writeLog((logKind==='restore'?'RESTORE FAIL ':'FAIL ')+reason);
   if(logKind==='restore'){const prev=fs.existsSync(restoreStatus)?JSON.parse(fs.readFileSync(restoreStatus,'utf8')):{};statusWrite({...prev,version:1,status:'failed',error:reason,failedAt:new Date().toISOString()});}
 }catch{}
 console.error('Production backup:',reason);process.exitCode=1;
}).finally(()=>{if(lock!==undefined){fs.closeSync(lock);fs.unlinkSync(lockPath)}});
