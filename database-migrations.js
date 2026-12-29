'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const FILE=/^(\d{4})_([a-z][a-z0-9_]{0,47})\.sql$/;
const HASH=/^[a-f0-9]{64}$/,SHA=/^[a-f0-9]{40}$/,ARCHIVE=/^nitefall-\d{8}-\d{9}Z\.dump$/;
const TABLES=['sessions','reports','blocks','bans','moderation_actions','analytics_daily','analytics_presence','analytics_regions'];
const IDENT='[a-z_][a-z0-9_]{0,62}',TABLE='(?:'+TABLES.join('|')+')';
const INDEX=new RegExp('^CREATE INDEX ('+IDENT+') ON nitefall\\.('+TABLE+')\\(('+IDENT+'(?:, '+IDENT+')*)\\)$','i');
const COLUMN=new RegExp('^ALTER TABLE nitefall\\.('+TABLE+') ADD COLUMN ('+IDENT+') (TEXT|BOOLEAN|INTEGER|BIGINT|UUID|TIMESTAMPTZ|DATE)$','i');
const BOOTSTRAP_NAME='0000_baseline',LOCK='72194726011501';
const BOOTSTRAP_SQL=[
 'CREATE TABLE nitefall.schema_migrations (version integer PRIMARY KEY CHECK (version BETWEEN 0 AND 9999), name text NOT NULL UNIQUE, checksum text NOT NULL CHECK (checksum ~ \'^[a-f0-9]{64}$\'), release_sha text NOT NULL CHECK (release_sha ~ \'^[a-f0-9]{40}$\'), applied_at timestamptz NOT NULL DEFAULT now(), backup_archive text NOT NULL)',
 'REVOKE ALL ON nitefall.schema_migrations FROM PUBLIC,nitefall_app,nitefall_moderator,nitefall_backup',
 'GRANT SELECT ON nitefall.schema_migrations TO nitefall_moderator,nitefall_backup'
];
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const BASE_HASH=hash(BOOTSTRAP_SQL.join(';\n'));
function fail(code){throw Object.assign(Error(code),{migrationCode:code})}
// The grammar is intentionally restrictive: no general-purpose SQL interpreter
// or top-level transaction escape, no comments beyond whole-line -- comments.
function parseSql(raw){
 if(typeof raw!=='string'||raw.length>65536||!raw.trim())fail('invalid-migration-sql');
 const stripped=raw.replace(/\r\n/g,'\n').split('\n').filter(l=>!/^\s*--/.test(l)).join('\n').trim();
 if(!stripped.endsWith(';'))fail('invalid-migration-sql');
 const pieces=stripped.slice(0,-1).split(';').map(s=>s.trim().replace(/\s+/g,' ').replace(/\s*,\s*/g,', ').replace(/\s*\(\s*/g,'(').replace(/\s*\)/g,')'));
 if(!pieces.length||pieces.length>30)fail('invalid-migration-sql');
 for(const stmt of pieces){
  const m=INDEX.exec(stmt),c=COLUMN.exec(stmt);
  if(!m&&!c)fail('unsafe-migration-sql');
  // Reconstruct strictly quoted/authored statement grammar, rather than trusting arbitrary SQL.
  if(m&&m[3].split(', ').length>8)fail('unsafe-migration-sql');
 }
 return pieces;
}
function readPlan(project){
 const dir=path.join(project,'db-migrations');
 if(!fs.existsSync(dir))return {supported:false,items:[]};
 const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())fail('invalid-migration-directory');
 const entries=fs.readdirSync(dir);if(entries.length>1001)fail('too-many-migrations');
 const files=entries.filter(n=>n!=='README.md').sort();
 if(files.some(n=>!FILE.test(n)))fail('invalid-migration-filename');
 const items=files.map((name,i)=>{
  const m=FILE.exec(name),version=Number(m[1]);if(version!==i+1)fail('migration-version-gap');
  const f=path.join(dir,name),s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.size<1||s.size>65536)fail('invalid-migration-file');
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(f)).replace(/\r\n/g,'\n');
  return {version,name:name.slice(0,-4),checksum:hash(raw),statements:parseSql(raw)};
 });
 return {supported:true,items};
}
function verifyMigrationChecks(details){
 const j=details.jobs?.find(x=>x.name==='Regression checks'&&x.conclusion==='success');
 for(const name of ['Verify database migration safety','Verify real PostgreSQL migration transactions']){
  if(!j?.steps?.some(x=>x.name===name&&x.conclusion==='success'))fail('migration-ci-checks-required');
 }
}
function schemaDiffAllowed(diff,{rollback=false,schemaChanged}){
 // git --name-status -z --no-renames: status NUL pathname NUL
 const parts=diff.split('\0');if(parts.at(-1)==='')parts.pop();if(parts.length%2)fail('invalid-schema-diff');
 for(let i=0;i<parts.length;i+=2){
  const [status,file]=parts.slice(i,i+2);
  if(!schemaChanged([file]))continue;
  if(!/^db-migrations\/\d{4}_[a-z][a-z0-9_]{0,47}\.sql$/.test(file)||!(status==='A'||rollback&&status==='D'))fail('unmanaged-schema-change');
 }
}
function record(row,i){
 if(!row||row.version!==i||typeof row.name!=='string'||!HASH.test(row.checksum)||!SHA.test(row.release_sha)||!ARCHIVE.test(row.backup_archive)||!Number.isFinite(Date.parse(row.applied_at)))fail('invalid-migration-ledger');
 if(i===0&&(row.name!==BOOTSTRAP_NAME||row.checksum!==BASE_HASH))fail('baseline-checksum-mismatch');
 if(i>0&&(!FILE.test(row.name+'.sql')||Number(row.name.slice(0,4))!==i))fail('invalid-migration-ledger');
 return row;
}
function compare(plan,rows,{allowAhead=false}={}){
 if(!Array.isArray(rows)||rows.length>1001)fail('invalid-migration-ledger');
 rows.forEach(record);
 const applied=rows.slice(1);
 for(let i=0;i<Math.min(plan.items.length,applied.length);i++){
  const m=plan.items[i],r=applied[i];if(m.version!==r.version||m.name!==r.name||m.checksum!==r.checksum)fail('migration-checksum-mismatch');
 }
 if(applied.length>plan.items.length&&!allowAhead)fail('database-ahead-of-release');
 return {bootstrap:plan.supported&&rows.length===0,pending:plan.items.slice(applied.length),ahead:Math.max(0,applied.length-plan.items.length)};
}
async function ledger(c){
 const check=await c.query("SELECT to_regclass('nitefall.schema_migrations') IS NOT NULL AS exists");
 if(check.rows[0]?.exists!==true)return null;
 const r=await c.query('SELECT version,name,checksum,release_sha,applied_at,backup_archive FROM nitefall.schema_migrations ORDER BY version LIMIT 1002');
 if(!r.rows.length)fail('empty-migration-ledger');
 r.rows.forEach(record);if(r.rows.length>1001)fail('invalid-migration-ledger');return r.rows;
}
async function assertIdentity(c,{environment='production',port=55432,role='postgres',dataDirectory}={}){
 const {rows}=await c.query(environment==='beta'?
  'SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,environment,nitefall.beta_data_directory() AS data FROM nitefall.environment_identity WHERE singleton=true':
  "SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,environment,current_setting('data_directory') AS data FROM nitefall.environment_identity WHERE singleton=true");
 const r=rows[0];
 if(rows.length!==1||r.db!=='nitefall'||r.role!==role||Number(r.port)!==port||r.environment!==environment)fail('database-identity-mismatch');
 if(dataDirectory){
  const normalize=p=>process.platform==='win32'||environment!=='beta'?path.resolve(p).toLowerCase():path.resolve(p);
  if(typeof r.data!=='string'||normalize(r.data)!==normalize(dataDirectory))fail('database-directory-mismatch');
 }
}
async function migrate({client:c,plan,releaseSha,approved=false,allowAhead=false,backup,identity,cancelled=()=>false,onStage=()=>{}}){
 if(!SHA.test(releaseSha))fail('invalid-release');
 await assertIdentity(c,identity);
 const lock=await c.query('SELECT pg_try_advisory_lock($1::bigint) AS locked',[LOCK]);if(lock.rows[0]?.locked!==true)fail('migration-lock-busy');
 try{
  const rows=await ledger(c),work=compare(plan,rows||[],{allowAhead});
  if(!work.bootstrap&&!work.pending.length)return {status:'up-to-date',applied:0,ahead:work.ahead};
  if(!approved)fail('migration-approval-required');
  if(cancelled())fail('migration-cancelled');
  onStage('backup');const archive=await backup();
  if(!ARCHIVE.test(archive))fail('invalid-backup-proof');
  if(cancelled())fail('migration-cancelled');
  onStage('applying');await c.query('BEGIN');
  try{
   await c.query("SET LOCAL lock_timeout='5s'");await c.query("SET LOCAL statement_timeout='120s'");await c.query("SET LOCAL search_path=pg_catalog");
   const current=await ledger(c),again=compare(plan,current||[],{allowAhead});
   if(again.bootstrap!==work.bootstrap||again.pending.map(x=>x.checksum).join(',')!==work.pending.map(x=>x.checksum).join(','))fail('migration-plan-changed');
   if(work.bootstrap){
    for(const sql of BOOTSTRAP_SQL)await c.query(sql);
    await c.query('INSERT INTO nitefall.schema_migrations(version,name,checksum,release_sha,backup_archive) VALUES($1,$2,$3,$4,$5)',[0,BOOTSTRAP_NAME,BASE_HASH,releaseSha,archive]);
   }
   for(const m of work.pending){
    if(cancelled())fail('migration-cancelled');
    for(const sql of m.statements){if(cancelled())fail('migration-cancelled');await c.query(sql)}
    await c.query('INSERT INTO nitefall.schema_migrations(version,name,checksum,release_sha,backup_archive) VALUES($1,$2,$3,$4,$5)',[m.version,m.name,m.checksum,releaseSha,archive]);
   }
   if(cancelled())fail('migration-cancelled');
   await c.query('COMMIT');
   return {status:'applied',applied:work.pending.length,bootstrap:work.bootstrap,archive};
  }catch(e){try{await c.query('ROLLBACK')}catch{};throw e}
 }finally{try{await c.query('SELECT pg_advisory_unlock($1::bigint)',[LOCK])}catch{}}
}
function readAttempt({root=path.join(process.env.LOCALAPPDATA||'', 'Nitefall-Production')}={}){
 try{
  const dir=path.join(root,'Deployment'),file=path.join(dir,'migration-status.json');
  for(const p of [root,dir]){const d=fs.lstatSync(p);if(!d.isDirectory()||d.isSymbolicLink())return null}
  const f=fs.lstatSync(file);if(!f.isFile()||f.isSymbolicLink()||f.size>4096)return null;
  const a=JSON.parse(fs.readFileSync(file,'utf8')),states=['checking','backup','applying','up-to-date','applied','failed'];
  if(a?.version!==1||!SHA.test(a.sha)||!states.includes(a.status)||!Number.isFinite(Date.parse(a.updatedAt)))return null;
  const codes=['invalid-migration-sql','unsafe-migration-sql','invalid-migration-directory','too-many-migrations','invalid-migration-filename','migration-version-gap','invalid-migration-file','invalid-migration-ledger','baseline-checksum-mismatch','empty-migration-ledger','migration-checksum-mismatch','database-ahead-of-release','database-identity-mismatch','database-directory-mismatch','migration-lock-busy','migration-approval-required','migration-cancelled','invalid-backup-proof','migration-plan-changed','migration-operation-failed','invalid-release'];
  return {status:a.status,sha:a.sha,updatedAt:new Date(a.updatedAt).toISOString(),code:codes.includes(a.code)?a.code:null,backup:ARCHIVE.test(a.backup)?a.backup:null};
 }catch{return null}
}
async function readDashboard(pool,{environment=process.env.NITEFALL_ENV||'development',project=__dirname,root}={}){
 const result={status:'not-applicable',applied:[],pending:[],ahead:0,initialized:false};
 if(environment!=='production')return result;
 const attempt=readAttempt({root});
 try{
  const plan=readPlan(project),rows=await ledger(pool);
  const w=compare(plan,rows||[],{allowAhead:true});
  return {status:!rows?'not-initialized':w.pending.length?'pending':w.ahead?'compatible-ahead':'up-to-date',initialized:!!rows,ahead:w.ahead,attempt,
   applied:(rows||[]).slice().reverse().map(r=>({version:r.version,name:r.name,checksum:r.checksum,releaseSha:r.release_sha,appliedAt:new Date(r.applied_at).toISOString(),backup:r.backup_archive})),
   pending:w.pending.map(m=>({version:m.version,name:m.name,checksum:m.checksum}))};
 }catch(e){return {...result,attempt,status:e.migrationCode==='migration-checksum-mismatch'||e.migrationCode==='baseline-checksum-mismatch'?'checksum-mismatch':'unavailable'}}
}
module.exports={verifyMigrationChecks,parseSql,readPlan,schemaDiffAllowed,compare,ledger,migrate,assertIdentity,readDashboard,readAttempt,BASE_HASH,BOOTSTRAP_NAME};
