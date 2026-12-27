'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {profileFor,readRuntimeConfig,runtimeDirectory,assertDatabaseIdentity}=require('../runtime-config');
const {requestContext}=require('../sessions');
const {transportAllowed}=require('../security');
const {createAdminStore}=require('../admin-store');
const {createAdminServer}=require('../admin-server');
const base={PGHOST:'127.0.0.1',PGDATABASE:'nitefall',PGUSER:'nitefall_app',PGPASSWORD:'d'.repeat(64)};
const prod={...base,NITEFALL_ENV:'production',NODE_ENV:'production',PGPORT:'55432',PGPASSWORD:'p'.repeat(64),NITEFALL_ADMIN_DB_PASSWORD:'m'.repeat(64),NITEFALL_ADMIN_PASSWORD:'a'.repeat(64)};
async function main(){
 const dev=readRuntimeConfig(base),production=readRuntimeConfig(prod);
 assert.deepEqual([dev.publicPort,dev.adminPort,dev.db.port],[3000,3001,5432]);
 assert.deepEqual([production.publicPort,production.adminPort,production.db.port],[3100,3101,55432]);
 assert.notEqual(dev.cookie,production.cookie);assert.notEqual(dev.adminCookie,production.adminCookie);
 for(const env of [{...prod,PGPORT:'5432'},{...base,PGPORT:'55432'},{...prod,PGPORT:undefined},{...prod,NITEFALL_WATCHDOG_TOKEN:'t'},{...prod,NODE_ENV:'development'},{...prod,PGHOST:'example.test'},{...prod,PGUSER:'postgres'},{...prod,PGDATABASE:'other'},{...prod,NITEFALL_ADMIN_PASSWORD:prod.PGPASSWORD},{...base,NODE_ENV:'production'},{...base,NITEFALL_ENV:'typo'}])assert.throws(()=>readRuntimeConfig(env),/environment configuration/);
 const savedEnv=process.env.NITEFALL_ENV,savedNode=process.env.NODE_ENV;
 try{
  delete process.env.NITEFALL_ENV;process.env.NODE_ENV='test';
  const req=(host,extra={})=>({headers:{host,...extra},socket:{remoteAddress:'127.0.0.1'},rawHeaders:[]});
  assert.equal(requestContext(req('localhost:3000')).cookie,'nitefall_session');
  assert.equal(requestContext(req('alright-deuce-unusable.ngrok-free.dev')).secure,true);
  assert.equal(requestContext(req('localhost:3100')),null);
  const devDir=runtimeDirectory('ServerLogs');
  process.env.NITEFALL_ENV='production';process.env.NODE_ENV='production';
  assert.equal(requestContext(req('localhost:3100')).cookie,'nitefall_prod_session');
  assert.equal(requestContext(req('127.0.0.1:3100')).cookie,'nitefall_prod_session');
  assert.equal(requestContext(req('localhost:3000')),null);
  assert.equal(requestContext(req('alright-deuce-unusable.ngrok-free.dev')),null);
  assert.equal(transportAllowed(req('localhost:3100',{'x-forwarded-for':'198.51.100.2'})),false);
  assert.equal(transportAllowed(req('localhost:3100',{origin:'http://localhost:3000'})),false);
  assert.equal(transportAllowed(req('localhost:3100',{origin:'http://localhost:3100'})),true);
  assert.equal(requestContext({...req('localhost:3100'),socket:{remoteAddress:'192.0.2.5'}}),null);
  const prodDir=runtimeDirectory('ServerLogs');
  assert.notEqual(prodDir,devDir);assert.equal(path.basename(path.dirname(prodDir)),'Nitefall-Production');
  const schedule={snapshot:()=>({matchingOpen:false}),setOverride:()=>{throw Error('Must not mutate production override')}};
  const store=createAdminStore(null,()=>{},null,null,schedule,()=>{},{},{allowScheduleOverride:false});
  assert.deepEqual(store.schedule(),{matchingOpen:false,scheduleMode:'disabled'});
  assert.throws(()=>store.setSchedule({enabled:true}),e=>e.status===409);
  const row={db:'nitefall',role:'nitefall_app',port:55432,environment:'production'};
  const fake=r=>({query:async()=>({rows:[r]})});
  await assertDatabaseIdentity(fake(row),production);
  for(const other of [{...row,environment:'development'},{...row,port:5432},{...row,role:'postgres'},{...row,db:'unexpected'}])await assert.rejects(assertDatabaseIdentity(fake(other),production),/identity mismatch/);
  await assert.rejects(assertDatabaseIdentity({query:async()=>{throw Error('missing')}},production),/identity mismatch/);
  await assert.rejects(assertDatabaseIdentity(fake(row),dev),/identity mismatch/);
  // Real private admin HTTP checks: cookie names are isolated even on loopback.
  const port=34101,origin='http://127.0.0.1:'+port;
  const admin=createAdminServer({port,password:prod.NITEFALL_ADMIN_PASSWORD,cookieName:production.adminCookie,store:{overview:()=>({status:'ok'})}});
  await new Promise((r,j)=>{admin.once('error',j);admin.listen(port,'127.0.0.1',r)});
  try{
   const response=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'X-Nitefall-Admin':'1','Content-Type':'application/json'},body:JSON.stringify({password:prod.NITEFALL_ADMIN_PASSWORD})});
   assert.equal(response.status,200);
   const cookie=response.headers.get('set-cookie').split(';')[0];assert.match(cookie,/^nitefall_prod_admin=/);
   assert.equal((await fetch(origin+'/api/overview',{headers:{Cookie:cookie.replace('nitefall_prod_admin=','nitefall_admin=')}})).status,401);
   assert.equal((await fetch(origin+'/api/overview',{headers:{Cookie:cookie}})).status,200);
  }finally{await new Promise(r=>admin.close(r))}
 }finally{
  if(savedEnv===undefined)delete process.env.NITEFALL_ENV;else process.env.NITEFALL_ENV=savedEnv;
  if(savedNode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=savedNode;
 }
 console.log('PASS: fixed environment profiles, wrong database/role/port rejection, separate host and cookies, runtime isolation, production schedule override disabled, real admin HTTP.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
