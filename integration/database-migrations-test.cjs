'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const C=require('../database-migrations'),{schemaChanged}=require('../scripts/production-release-core.cjs'),patch=require('../scripts/Apply-DatabaseMigrations.cjs');
const {createAdminServer}=require('../admin-server');
const root=path.resolve(__dirname,'..'),sha='a'.repeat(40),archive='nitefall-20260102-030000000Z.dump';
function fakeDb({wrong=false,exists=false,locked=true,failSql=false}={}){
 let rows=exists?[{version:0,name:C.BOOTSTRAP_NAME,checksum:C.BASE_HASH,release_sha:sha,backup_archive:archive,applied_at:new Date()}]:null, saved, tx=false;
 const log=[];
 return {log,rows:()=>rows,async query(sql,params=[]){
  log.push(sql);
  if(sql.includes('current_database()'))return {rows:[{db:'nitefall',role:'postgres',port:55432,environment:wrong?'development':'production'}]};
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked}]};
  if(sql.includes('pg_advisory_unlock'))return {rows:[]};
  if(sql.includes('to_regclass'))return {rows:[{exists:rows!==null}]};
  if(sql.startsWith('SELECT version'))return {rows:structuredClone(rows)};
  if(sql==='BEGIN'){tx=true;saved=structuredClone(rows)}
  if(sql==='ROLLBACK'){tx=false;rows=saved}
  if(sql==='COMMIT')tx=false;
  if(sql.startsWith('CREATE TABLE nitefall.schema_migrations')){assert.ok(tx);rows=[]}
  if(sql.startsWith('INSERT INTO nitefall.schema_migrations')){assert.ok(tx);rows.push({version:params[0],name:params[1],checksum:params[2],release_sha:params[3],backup_archive:params[4],applied_at:new Date()})}
  if(sql.startsWith('CREATE INDEX')&&failSql)throw Error('synthetic SQL failure');
  return {rows:[]};
 }};
}
async function main(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-migration-test-'));let server;
 try{
  const dir=path.join(tmp,'db-migrations');fs.mkdirSync(dir);
  const sql='-- example\r\nCREATE INDEX idx_fixture ON nitefall.reports (created_at);\r\nALTER TABLE nitefall.reports ADD COLUMN extra_note TEXT;\r\n';
  const file=path.join(dir,'0001_fixture.sql');fs.writeFileSync(file,sql);
  const plan=C.readPlan(tmp);assert.equal(plan.items.length,1);assert.equal(plan.items[0].statements.length,2);
  fs.writeFileSync(file,sql.replaceAll('\r\n','\n'));assert.equal(C.readPlan(tmp).items[0].checksum,plan.items[0].checksum);
  for(const bad of ['DROP TABLE nitefall.sessions;','UPDATE nitefall.sessions SET id=null;','CREATE UNIQUE INDEX x ON nitefall.reports(id);','ALTER TABLE nitefall.reports ADD COLUMN x TEXT NOT NULL;','ALTER TABLE nitefall.reports ADD COLUMN x TEXT DEFAULT now();','CREATE INDEX x ON nitefall.schema_migrations(version);','CREATE INDEX x ON nitefall.reports(id); COMMIT;','CREATE INDEX x ON nitefall.reports((id));','CREATE INDEX x ON nitefall.reports(id); SELECT 1;','CREATE INDEX x ON nitefall.reports(id) WHERE id IS NOT NULL;','ALTER TABLE nitefall.reports ADD COLUMN x public.text;'])assert.throws(()=>C.parseSql(bad));
  fs.writeFileSync(path.join(dir,'0003_gap.sql'),'CREATE INDEX idx_x ON nitefall.reports(id);');assert.throws(()=>C.readPlan(tmp),/gap/);fs.unlinkSync(path.join(dir,'0003_gap.sql'));
  const diff=(status,name)=>status+'\0'+name+'\0';
  C.schemaDiffAllowed(diff('A','db-migrations/0001_fixture.sql'),{schemaChanged});
  C.schemaDiffAllowed(diff('D','db-migrations/0001_fixture.sql'),{schemaChanged,rollback:true});
  for(const x of [diff('M','db-migrations/0001_fixture.sql'),diff('D','db-migrations/0001_fixture.sql'),diff('A','report-setup.sql')])assert.throws(()=>C.schemaDiffAllowed(x,{schemaChanged}));
  const migrationSteps=['Verify database migration safety','Verify real PostgreSQL migration transactions'];
  const checkDetails={jobs:[{name:'Regression checks',conclusion:'success',steps:migrationSteps.map(name=>({name,conclusion:'success'}))}]};
  C.verifyMigrationChecks(checkDetails);
  checkDetails.jobs[0].steps[1].conclusion='skipped';assert.throws(()=>C.verifyMigrationChecks(checkDetails),/migration-ci-checks-required/);
  let backups=0;const backup=async()=>{backups++;return archive};
  const db=fakeDb(),options={client:db,plan,releaseSha:sha,backup};
  await assert.rejects(C.migrate(options),/approval-required/);assert.equal(backups,0);assert.equal(db.rows(),null);
  await assert.rejects(C.migrate({...options,client:fakeDb({wrong:true}),approved:true}),/identity-mismatch/);
  await assert.rejects(C.migrate({...options,client:fakeDb({locked:false}),approved:true}),/lock-busy/);assert.equal(backups,0);
  await assert.rejects(C.migrate({...options,approved:true,backup:async()=>{throw Error('backup failed')}}),/backup failed/);assert.equal(db.rows(),null);
  const applied=await C.migrate({...options,approved:true});assert.equal(applied.applied,1);assert.equal(applied.bootstrap,true);assert.equal(backups,1);assert.equal(db.rows().length,2);
  assert.equal(db.rows()[1].checksum,plan.items[0].checksum);assert.equal(db.rows()[1].backup_archive,archive);assert.equal(db.rows()[0].checksum,C.BASE_HASH);
  assert.equal((await C.migrate(options)).status,'up-to-date');assert.equal(backups,1);
  assert.throws(()=>C.compare({supported:true,items:[{...plan.items[0],checksum:'b'.repeat(64)}]},db.rows()),/checksum/);
  assert.throws(()=>C.compare({supported:false,items:[]},db.rows()),/ahead/);
  assert.equal(C.compare({supported:false,items:[]},db.rows(),{allowAhead:true}).ahead,1);
  const broken=fakeDb({failSql:true});await assert.rejects(C.migrate({...options,client:broken,approved:true}),/synthetic SQL failure/);assert.equal(broken.rows(),null);assert.ok(broken.log.includes('ROLLBACK'));
  const prod=path.join(tmp,'prod');fs.mkdirSync(path.join(prod,'Deployment'),{recursive:true});
  fs.writeFileSync(path.join(prod,'Deployment','migration-status.json'),JSON.stringify({version:1,sha,status:'applied',updatedAt:new Date().toISOString(),backup:archive,secret:'never leak'}));
  const dashboard=await C.readDashboard(db,{environment:'production',project:tmp,root:prod});assert.equal(dashboard.status,'up-to-date');assert.equal(dashboard.applied[0].version,1);assert.equal(dashboard.attempt.status,'applied');assert.ok(!JSON.stringify(dashboard).includes('never leak'));
  assert.equal((await C.readDashboard(null,{environment:'development',project:tmp,root:prod})).status,'not-applicable');
  const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port,password='fixture-password-only-123';let reads=0;
  server=createAdminServer({port,password,store:{migrations(){reads++;return dashboard}}});await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  let res=await fetch(origin+'/api/migrations');assert.equal(res.status,401);assert.equal(reads,0);
  const headers={Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'};
  res=await fetch(origin+'/api/login',{method:'POST',headers,body:JSON.stringify({password})});assert.equal(res.status,200);
  const cookie=res.headers.get('set-cookie').split(';')[0],{csrf}=await res.json();
  res=await fetch(origin+'/api/migrations',{headers:{Cookie:cookie}});assert.equal(res.status,200);assert.equal((await res.json()).status,'up-to-date');
  res=await fetch(origin+'/api/migrations',{headers:{Cookie:cookie,Origin:'https://example.invalid'}});assert.equal(res.status,403);
  res=await fetch(origin+'/api/migrations',{method:'POST',headers:{...headers,Cookie:cookie,'X-CSRF-Token':csrf},body:'{}'});assert.equal(res.status,404);assert.equal(reads,1);
  for(const [file,fn] of [['scripts/Production-Release.cjs',patch.controller],['admin/admin.js',patch.browser],['admin-store.js',patch.store],['admin-server.js',patch.server],['.github/workflows/nitefall-regression.yml',patch.workflow]]){const src=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(src),src)}
  C.readPlan(root);console.log('PASS: append-only SQL grammar, checksums, identity, explicit approval, backup gate, exclusive lock, transactional rollback, idempotence, compatible code rollback, private migration dashboard and CI integration.');
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}fs.rmSync(tmp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
