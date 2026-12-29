'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const B=require('./beta-operations.cjs'),D=require('./hosted-beta-db.cjs');
const C=require('./production-backup-core.cjs');
const {assertIdentity}=require('../database-migrations');
const {writeState}=require('./production-release-core.cjs');
const restorePort=55435,host='127.0.0.1';
const sourceFor=p=>({environment:'beta',sourcePort:p.port});
const archiveName=()=> 'nitefall-'+C.stamp()+'.dump';
const argsFor=(port,role)=>['--host='+host,'--port='+port,'--username='+role,'--dbname=nitefall','--no-password'];
async function withPassword(dir,port,role,password,work){
 const file=path.join(dir,'auth-'+randomUUID()+'.tmp');
 D.ownFile(file,[host,port,'nitefall',role,password].join(':')+'\n');
 try{return await work(D.childEnv({PGPASSFILE:file}));}finally{await D.removeTemporaryFile(file);}
}
async function backup(p,cfg,tools){
 const role='nitefall_backup';
 const job=fs.mkdtempSync(path.join(p.tests,'backup-')),partial=path.join(job,'backup.partial');
 let c;
 try{
  c=await D.connect(p,role,cfg.env.PGPASSWORD);
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await assertIdentity(c,{...sourceFor(p),port:p.port,role,dataDirectory:cfg.source.data});
  const {rows:[row]}=await c.query("SELECT pg_export_snapshot() AS snapshot,current_setting('server_version_num')::int AS version");
  if(!/^[a-f0-9-]{8,100}$/i.test(row.snapshot))B.fail('beta-backup-snapshot-invalid');
  const counts=await C.counts(c),name=archiveName();
  await withPassword(job,p.port,role,cfg.env.PGPASSWORD,env=>D.command(tools.pg_dump,
   [...argsFor(p.port,role),'--schema=nitefall','--format=custom','--snapshot='+row.snapshot,'--file='+partial],
   {env,timeout:600000}));
  C.checkToc(await D.command(tools.pg_restore,['--list',partial]),Object.keys(counts));
  await c.query('COMMIT');
  await C.publish({dir:p.archives,name,partial,counts,serverMajor:Math.floor(row.version/10000),source:sourceFor(p)});
  return name;
 }finally{
  if(c)await D.close(c);
  for(const name of fs.readdirSync(job)){
   const file=path.join(job,name);
   if(name==='backup.partial'){D.regular(file,Infinity);await D.removeTemporaryFile(file);}
  }
  if(!fs.readdirSync(job).length)fs.rmdirSync(job);
 }
}
async function restore(p,tools,port=restorePort){
 if(!Number.isSafeInteger(port)||port<1024||port>65535||
  [3000,3001,3100,3101,3200,3201,5432,55432,55433,55434,p.port].includes(port))B.fail('beta-restore-port-invalid');
 const name=C.candidateNames(p.archives)[0];
 const pair=await C.verifyPair(p.archives,name,sourceFor(p));
 const version=await D.command(tools.postgres,['--version']);
 if(Number(/\(PostgreSQL\) (\d+)/.exec(version)?.[1])!==pair.m.serverMajor)B.fail('beta-restore-major-mismatch');
 await D.portFree(port);
 const job=fs.mkdtempSync(path.join(p.tests,'restore-')),scratch={port,data:path.join(job,'data')};
 const pwFile=path.join(job,'init-password.tmp'),password=randomBytes(32).toString('hex');
 const archive=path.join(job,'verified.dump');
 let closed=false;
 try{
  fs.copyFileSync(pair.dump,archive,fs.constants.COPYFILE_EXCL);
  if(await C.sha256(archive)!==pair.m.sha256)B.fail('beta-restore-archive-changed');
  D.ownFile(pwFile,password+'\n');
  try{await D.command(tools.initdb,['-D',scratch.data,'-U','postgres','--auth=scram-sha-256','--encoding=UTF8','--locale=C','--pwfile='+pwFile]);}
  finally{await D.removeTemporaryFile(pwFile);}
  fs.appendFileSync(path.join(scratch.data,'postgresql.conf'),
   `\nlisten_addresses='127.0.0.1'\nport=${port}\nunix_socket_directories=''\ncluster_name='nitefall-beta'\nmax_connections=10\nshared_buffers='32MB'\n`);
  fs.writeFileSync(path.join(scratch.data,'pg_hba.conf'),'host postgres,nitefall postgres 127.0.0.1/32 scram-sha-256\n');
  const id=await D.systemId(scratch,tools);
  await D.withServer(scratch,tools,async()=>{
   const admin=await D.connect(scratch,'postgres',password,'postgres');
   try{
    await D.bootstrapIdentity(admin,scratch,id,'postgres');
    await admin.query(`CREATE ROLE nitefall_app NOLOGIN; CREATE ROLE nitefall_moderator NOLOGIN; CREATE ROLE nitefall_backup NOLOGIN;
      CREATE ROLE nitefall_migrator NOLOGIN; CREATE ROLE nitefall_cleanup NOLOGIN`);
    await admin.query('CREATE DATABASE nitefall TEMPLATE template0');
   }finally{await D.close(admin);}
   await withPassword(job,port,'postgres',password,env=>D.command(tools.pg_restore,
    [...argsFor(port,'postgres'),'--exit-on-error','--single-transaction',archive],{env,timeout:600000}));
   const c=await D.connect(scratch,'postgres',password);
   try{
    await D.bootstrapIdentity(c,scratch,id,'nitefall');
    await assertIdentity(c,{environment:'beta',port,role:'postgres',dataDirectory:scratch.data});
    C.compareCounts(pair.m.counts,await C.counts(c));
    const {rows:[grants]}=await c.query(`SELECT
      has_table_privilege('nitefall_app','nitefall.sessions','INSERT') AS app,
      has_column_privilege('nitefall_moderator','nitefall.reports','status','UPDATE') AS moderator,
      has_column_privilege('nitefall_moderator','nitefall.sessions','token_hash','SELECT') AS hashes,
      has_table_privilege('nitefall_backup','nitefall.sessions','INSERT, UPDATE, DELETE') AS backup_write,
      has_table_privilege('nitefall_backup','nitefall.sessions','SELECT') AS backup_read,
      has_schema_privilege('nitefall_app','nitefall','CREATE') AS app_ddl,
      has_schema_privilege('nitefall_moderator','nitefall','CREATE') AS moderator_ddl,
      has_table_privilege('nitefall_migrator','nitefall.environment_identity','UPDATE') AS identity_write,
      has_function_privilege('nitefall_app','nitefall.cleanup_expired_sessions()','EXECUTE') AS cleanup,
      pg_get_userbyid(proowner)='nitefall_cleanup' AS cleanup_owner
      FROM pg_proc WHERE oid='nitefall.cleanup_expired_sessions()'::regprocedure`);
    assert.deepEqual(grants,{app:true,moderator:true,hashes:false,backup_write:false,backup_read:true,
     app_ddl:false,moderator_ddl:false,identity_write:false,cleanup:true,cleanup_owner:true});
   }finally{await D.close(c);}
  });
  closed=true;
 }finally{
  if(closed){
   D.directory(job);
   fs.rmSync(job,{recursive:true,force:false,maxRetries:3,retryDelay:200});
  }
 }
 return {version:1,...sourceFor(p),archive:name,sha256:pair.m.sha256,verifiedAt:new Date().toISOString()};
}
function validReceipt(p,receipt,now=Date.now()){
 const time=Date.parse(receipt?.verifiedAt);
 return receipt?.version===1&&receipt.environment==='beta'&&receipt.sourcePort===p.port&&
  Number.isFinite(time)&&time<=now&&time>=C.timestamp(receipt.archive)&&/^[a-f0-9]{64}$/.test(receipt.sha256);
}
async function prune(p,receipt,now=Date.now()){
 if(!validReceipt(p,receipt,now))B.fail('beta-restore-receipt-invalid');
 const source=sourceFor(p),restored=await C.verifyPair(p.archives,receipt.archive,source);
 if(restored.m.sha256!==receipt.sha256)B.fail('beta-restore-receipt-invalid');
 const {good}=await C.inventory(p.archives,source);
 const removed=C.retentionPlan(good,restored.name,now);
 for(const row of removed){
  const current=await C.verifyPair(p.archives,row.name,source);
  if(current.m.sha256!==row.m.sha256)B.fail('beta-backup-changed');
  // Remove the archive first. Interrupted removal leaves inert sidecars.
  for(const file of [current.dump,current.side,current.manifest])fs.unlinkSync(file);
 }
 return removed.length;
}
async function main(args){
 const [action,root,bin,...extra]=args;
 if(!['backup','restore-test','status','prune'].includes(action)||!root||extra.length||
  (['backup','restore-test'].includes(action)?!bin:Boolean(bin)))B.fail('beta-backup-usage');
 const p=await B.workspace(root,{backup:true}),receipt=path.join(p.backups,'restore.json');
 const attempt=path.join(p.backups,'restore-attempt.json');
 if(action==='status'){
  const result=await C.inventory(p.archives,sourceFor(p));
  let restoreVerified=false;
  if(B.exists(receipt))try{
   const record=JSON.parse(D.read(receipt,4096));
   restoreVerified=validReceipt(p,record)&&result.good.some(row=>row.name===record.archive&&row.m.sha256===record.sha256);
  }catch{}
  let restoreStatus='not-run';
  if(B.exists(attempt))try{
   const status=JSON.parse(D.read(attempt,4096)).status;
   if(['running','passed','failed'].includes(status))restoreStatus=status;
  }catch{}
  console.log(JSON.stringify({environment:'beta',verified:result.good.length,invalid:result.invalid.length,
   latest:result.good[0]?.m.createdAt||null,restoreVerified,restoreStatus}));
  return;
 }
 const owner=B.acquire(path.join(p.backups,'operation.lock'));
 try{
  if(action==='prune')console.log('Hosted beta backups removed:',await prune(p,JSON.parse(D.read(receipt,4096))));
  else if(action==='backup')console.log('Hosted beta backup verified:',await backup(p,await B.configuration(p,true),D.binTools(bin)));
  else{
   writeState(attempt,{status:'running',updatedAt:new Date().toISOString()});
   try{
    writeState(receipt,await restore(p,D.binTools(bin)));
    writeState(attempt,{status:'passed',updatedAt:new Date().toISOString()});
   }catch(error){writeState(attempt,{status:'failed',updatedAt:new Date().toISOString()});throw error;}
   console.log('Hosted beta restore test passed');
  }
 }finally{owner.release();}
}
if(require.main===module)main(process.argv.slice(2)).catch(err=>{console.error('Hosted beta backup:',err.betaCode||err.migrationCode||'operation-failed');process.exitCode=1;});
module.exports={backup,restore,prune,sourceFor};
