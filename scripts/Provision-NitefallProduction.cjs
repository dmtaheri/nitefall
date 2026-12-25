'use strict';
// Invoked by Initialize-NitefallProduction.ps1. Never run on an existing cluster.
const fs=require('node:fs'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {assertDatabaseIdentity,profileFor}=require('../runtime-config');
const root=path.resolve(__dirname,'..');
const port=55432;
const random=()=>randomBytes(32).toString('hex');
const password=process.env.NITEFALL_PROVISION_PASSWORD;
const destination=process.env.NITEFALL_PROVISION_DIRECTORY;
const connect=async(database,user,pw)=>{
 const client=new Client({host:'127.0.0.1',port,database,user,password:pw,ssl:false,connectionTimeoutMillis:5000,statement_timeout:10000,options:'-c timezone=UTC'});
 await client.connect();return client;
};
async function main(){
 assert.equal(process.env.NITEFALL_PROVISION_MODE,'new-local-cluster');
 assert.ok(/^[a-f0-9]{64}$/.test(password||''),'Expected fresh generated cluster administrator password');
 assert.ok(destination&&path.isAbsolute(destination)&&fs.statSync(destination).isDirectory()&&!fs.lstatSync(destination).isSymbolicLink());
 for(const name of ['nitefall.env','backup.env'])assert.ok(!fs.existsSync(path.join(destination,name)),'Refusing to overwrite credentials');
 let admin,db,app,moderator;
 try{
  admin=await connect('postgres','postgres',password);
  const {rows:[identity]}=await admin.query("SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,current_setting('server_version_num')::int AS version");
  assert.equal(identity.db,'postgres');assert.equal(identity.role,'postgres');assert.equal(identity.port,port);assert.ok(identity.version>=160000&&identity.version<200000,'Use PostgreSQL 16, 17, 18 or 19');
  const {rows:databases}=await admin.query('SELECT datname FROM pg_database ORDER BY datname');
  assert.deepEqual(databases.map(r=>r.datname),['postgres','template0','template1'],'Refusing a nonempty cluster');
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'nitefall%'")).rows[0].n,0);
  await admin.query('CREATE DATABASE nitefall');
  db=await connect('nitefall','postgres',password);
  // Same baseline and migrations that are exercised by GitHub Actions.
  for(const name of ['integration/session-baseline.sql','report-setup.sql','block-setup.sql','ban-setup.sql','remove-fingerprints.sql','admin-setup.sql','analytics-setup.sql','backup-setup.sql','database-cleanup-setup.sql','environment-production-setup.sql']){
   await db.query(fs.readFileSync(path.join(root,name),'utf8'));console.log('Applied:',name);
  }
  const appPassword=random(),modPassword=random(),backupPassword=random(),dashboardPassword=random();
  for(const [role,pw] of [['nitefall_app',appPassword],['nitefall_moderator',modPassword],['nitefall_backup',backupPassword]])await db.query(`ALTER ROLE ${role} PASSWORD '${pw}'`);
  const profile=profileFor({NITEFALL_ENV:'production',NODE_ENV:'production'});
  app=await connect('nitefall','nitefall_app',appPassword);await assertDatabaseIdentity(app,profile);
  moderator=await connect('nitefall','nitefall_moderator',modPassword);await assertDatabaseIdentity(moderator,profile,'nitefall_moderator');
  const base='PGHOST=127.0.0.1\nPGPORT=55432\nPGDATABASE=nitefall\n';
  fs.writeFileSync(path.join(destination,'nitefall.env'),'NITEFALL_ENV=production\nNODE_ENV=production\n'+base+'PGUSER=nitefall_app\nPGPASSWORD='+appPassword+'\nNITEFALL_ADMIN_DB_PASSWORD='+modPassword+'\nNITEFALL_ADMIN_PASSWORD='+dashboardPassword+'\n',{flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(destination,'backup.env'),base+'PGUSER=nitefall_backup\nPGPASSWORD='+backupPassword+'\n',{flag:'wx',mode:0o600});
  console.log('Production preparation database created, empty and isolated. Credentials saved outside Git.');
 }finally{
  await Promise.all([app,moderator,db,admin].filter(Boolean).map(c=>c.end().catch(()=>{})));
 }
}
main().catch(e=>{console.error('Production provisioning failed:',e.code||e.message);process.exitCode=1});
