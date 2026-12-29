'use strict';
const fs=require('node:fs'),path=require('node:path');
const D=require('./hosted-beta-db.cjs'),B=require('./beta-operations.cjs');
const {assertIdentity}=require('../database-migrations');
async function main(args){
 const [action,root,bin,...extra]=args;
 if(!['start','stop','status'].includes(action)||!root||extra.length||(action==='start'?!bin:Boolean(bin)))B.fail('beta-database-usage');
 const p=D.layout(root);
 await D.requirePrivateRoot(root);
 const lock=path.join(root,'database-runtime.lock');
 if(action==='status'){console.log(JSON.stringify({environment:'beta',managed:Boolean(B.lock(lock))}));return;}
 if(action==='stop'){B.requestStop(lock);return;}
 fs.mkdirSync(p.lock,{mode:0o700}); // same exclusion as provisioning and migration
 let owner,stopping=false;
 const stop=()=>{stopping=true;};
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
 try{
  owner=B.acquire(lock);
  const tools=D.binTools(bin);
  await D.verifyProvisioned(p,tools);
  const pw=D.readCredentials(p,'backup.env','nitefall_backup');
  const probe=async()=>{
   const client=await D.connect(p,'nitefall_backup',pw);
   try{await assertIdentity(client,{environment:'beta',port:p.port,role:'nitefall_backup',dataDirectory:p.data});}
   finally{await D.close(client);}
  };
  if(stopping||B.stopRequested(lock,owner.record))return;
  await D.withServer(p,tools,async()=>{
   await probe();
   console.log('Hosted beta PostgreSQL healthy');
   while(!stopping&&!B.stopRequested(lock,owner.record)){
    await B.sleep(1000);
    if(!B.exists(path.join(p.data,'postmaster.pid')))B.fail('beta-database-exited');
   }
  });
 }finally{
  process.off('SIGINT',stop);process.off('SIGTERM',stop);
  if(owner)owner.release();
  fs.rmdirSync(p.lock);
 }
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error('Hosted beta database:',e.betaCode||e.migrationCode||'operation-failed');process.exitCode=1;});
