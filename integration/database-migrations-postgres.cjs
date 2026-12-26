'use strict';
// Only after the existing PostgreSQL integration tests on the same disposable
// GitHub service. Uses development marker and internal port 5432; never prod.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const C=require('../database-migrations');
const {Client}=require('pg');
const PORT=Number(process.env.NITEFALL_CI_DATABASE_PORT),archive='nitefall-20260102-030000000Z.dump',sha='a'.repeat(40);
async function main(){
 assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 assert.equal(process.env.NITEFALL_CI_DATABASE_MODE,'disposable-postgres');assert.equal(process.platform,'linux');
 assert.ok(Number.isInteger(PORT)&&PORT>1024&&PORT<=65535&&![5432,55432,55434].includes(PORT));
 const c=new Client({host:'127.0.0.1',port:PORT,database:'nitefall',user:'postgres',password:'nitefall-ci-disposable-only',ssl:false,connectionTimeoutMillis:5000,statement_timeout:120000});
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-migration-ci-'));
 const identity={environment:'development',port:5432,role:'postgres'};
 try{
  await c.connect();await C.assertIdentity(c,identity);
  assert.equal(await C.ledger(c),null,'Disposable CI ledger must not already exist');
  await assert.rejects(C.assertIdentity(c,{environment:'production',port:55432,role:'postgres'}),/identity-mismatch/);
  const dir=path.join(tmp,'db-migrations');fs.mkdirSync(dir);
  const candidate=C.readPlan(path.resolve(__dirname,'..'));assert.equal(candidate.supported,true);
  for(const m of candidate.items)fs.copyFileSync(path.join(__dirname,'..','db-migrations',m.name+'.sql'),path.join(dir,m.name+'.sql'));
  let backups=0;const options={client:c,identity,releaseSha:sha,approved:true,backup:async()=>{backups++;return archive}};
  // Actual repository migrations run on the real disposable schema.
  await C.migrate({...options,plan:C.readPlan(tmp)});
  const before=await C.ledger(c);assert.equal(before.length,candidate.items.length+1);
  assert.equal((await c.query("SELECT has_table_privilege('nitefall_backup','nitefall.schema_migrations','SELECT') AS backup,has_table_privilege('nitefall_moderator','nitefall.schema_migrations','SELECT') AS moderator,has_table_privilege('nitefall_app','nitefall.schema_migrations','SELECT') AS app,has_table_privilege('nitefall_moderator','nitefall.schema_migrations','INSERT') AS moderator_write")).rows[0].backup,true);
  const privileges=(await c.query("SELECT has_table_privilege('nitefall_moderator','nitefall.schema_migrations','SELECT') AS moderator,has_table_privilege('nitefall_app','nitefall.schema_migrations','SELECT') AS app,has_table_privilege('nitefall_moderator','nitefall.schema_migrations','INSERT') AS moderator_write")).rows[0];
  assert.deepEqual(privileges,{moderator:true,app:false,moderator_write:false});
  const n=String(candidate.items.length+1).padStart(4,'0'),file=path.join(dir,n+'_ci_probe.sql');
  fs.writeFileSync(file,'ALTER TABLE nitefall.reports ADD COLUMN ci_migration_probe TEXT;\nCREATE INDEX idx_ci_migration_probe ON nitefall.reports(no_such_column);\n');
  await assert.rejects(C.migrate({...options,plan:C.readPlan(tmp)}));
  assert.equal((await C.ledger(c)).length,before.length);
  const column=()=>c.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='nitefall' AND table_name='reports' AND column_name='ci_migration_probe'");
  assert.equal((await column()).rows[0].n,0,'DDL must roll back with ledger');
  fs.writeFileSync(file,'ALTER TABLE nitefall.reports ADD COLUMN ci_migration_probe TEXT;\nCREATE INDEX idx_ci_migration_probe ON nitefall.reports(created_at);\n');
  const plan=C.readPlan(tmp),done=await C.migrate({...options,plan});assert.equal(done.applied,1);assert.equal((await column()).rows[0].n,1);
  const rows=await C.ledger(c);assert.equal(rows.length,before.length+1);assert.equal(rows.at(-1).checksum,plan.items.at(-1).checksum);
  const count=backups;assert.equal((await C.migrate({...options,plan,approved:false})).status,'up-to-date');assert.equal(backups,count);
  fs.appendFileSync(file,'-- modified checksum\n');await assert.rejects(C.migrate({...options,plan:C.readPlan(tmp)}),/checksum-mismatch/);
  assert.equal((await C.migrate({...options,plan:candidate,approved:false,allowAhead:true})).ahead,1);
  console.log('PASS: real PostgreSQL transactional DDL and ledger rollback, actual tracked migrations, backup/moderator permissions, checksum enforcement and backward-compatible code rollback.');
 }finally{await c.end().catch(()=>{});fs.rmSync(tmp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e.code||e.message);process.exitCode=1});
