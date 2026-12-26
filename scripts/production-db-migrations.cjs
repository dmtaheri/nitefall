'use strict';
const fs=require('node:fs'),path=require('node:path');
const {parseEnv}=require('node:util');
const {readPlan,migrate}=require('../database-migrations');
const {Client}=require('pg');
function safeFile(p,max=65536){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>max||s.size<1)throw Error('Invalid private migration file');return p}
function safeDir(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid migration directory');return p}
async function runProductionMigrations({target,project,productionRoot,dataDirectory,secret,action,approve,run,writeState,childEnv,cancelled}){
 // The old stable watchdog only starts previously approved releases. Never
 // obtain DDL credentials or perform schema changes on a watchdog startup.
 const stateFile=path.join(productionRoot,'Deployment','migration-status.json');
 const base={version:1,sha:target.sha,startedAt:new Date().toISOString()};
 function status(s,extra={}){writeState(stateFile,{...base,status:s,updatedAt:new Date().toISOString(),...extra})}
 let client;
 try{
  status('checking');
  const plan=readPlan(project);
  const e=parseEnv(fs.readFileSync(safeFile(secret,16384),'utf8'));
  if(e.PGHOST!=='127.0.0.1'||e.PGPORT!=='55432'||e.PGDATABASE!=='postgres'||e.PGUSER!=='postgres'||!/^[a-f0-9]{64}$/.test(e.PGPASSWORD||''))throw Error('Invalid production admin identity');
  client=new Client({host:'127.0.0.1',port:55432,database:'nitefall',user:'postgres',password:e.PGPASSWORD,ssl:false,connectionTimeoutMillis:5000,statement_timeout:120000,application_name:'nitefall-production-migrations',options:'-c timezone=UTC'});
  client.on('error',()=>{});await client.connect();
  const backup=async()=>{
   const root=safeDir(path.join(productionRoot,'DatabaseBackup')),installed=safeDir(path.join(root,'Runner')),archives=safeDir(path.join(root,'Archives'));
   const runner=safeFile(path.join(installed,'Production-Backup.cjs')),core=safeFile(path.join(installed,'production-backup-core.cjs'));
   const C=require(core);const before=Date.now();
   const result=run(process.execPath,[runner,'backup'],{cwd:installed,env:childEnv,timeout:900000,quiet:true});
   const matches=[...result.stdout.matchAll(/^PRODUCTION BACKUP VERIFIED: (nitefall-\d{8}-\d{9}Z\.dump)\r?$/gm)];
   if(matches.length!==1)throw Error('Fresh verified backup not recorded');
   const name=matches[0][1],pair=await C.verifyPair(archives,name);
   if(C.timestamp(name)<before-1000||C.timestamp(name)>Date.now()+60000||pair.m.environment!=='production')throw Error('Fresh backup identity mismatch');
   console.log('Pre-migration backup verified: '+name);return name;
  };
  const result=await migrate({client,plan,releaseSha:target.sha,approved:approve&&action==='deploy',allowAhead:['rollback','start'].includes(action),backup,
    identity:{environment:'production',port:55432,role:'postgres',dataDirectory},cancelled,onStage:s=>status(s)});
  status(result.status,{applied:result.applied,ahead:result.ahead||0,bootstrap:result.bootstrap===true,backup:result.archive||null});
  console.log('Database migration status: '+result.status+(result.bootstrap?' (baseline registered)':'')+'; '+result.applied+' new migration(s)');
  return result;
 }catch(e){
  const code=typeof e.migrationCode==='string'?e.migrationCode:'migration-operation-failed';
  status('failed',{code});
  if(code==='migration-approval-required')throw Error('Pending database migrations. Re-run deploy main --migrate after reviewing changes and CI.');
  throw Error('Database migration gate refused startup: '+code+'; inspect the migration status and PostgreSQL logs.');
 }finally{if(client)await client.end().catch(()=>{})}
}
module.exports={runProductionMigrations};
