'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {createHash,createHmac,pbkdf2Sync,randomBytes}=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const {promisify,parseEnv}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {Client}=require('pg');
const {assertIdentity,migrate,readPlan}=require('../database-migrations');
const {profileFor}=require('../runtime-config');
const {stamp,checkToc,counts,sha256}=require('./production-backup-core.cjs');

const project=path.resolve(__dirname,'..');
const beta=profileFor({NITEFALL_ENV:'beta',NODE_ENV:'production'});
const windows=process.platform==='win32';
const loopback='127.0.0.1';
const roles=Object.freeze({app:'nitefall_app',moderator:'nitefall_moderator',backup:'nitefall_backup',migration:'nitefall_migrator'});
const baseline=Object.freeze(['integration/session-baseline.sql','report-setup.sql','block-setup.sql','ban-setup.sql',
 'remove-fingerprints.sql','admin-setup.sql','analytics-setup.sql','backup-setup.sql','database-cleanup-setup.sql']);
const tables=Object.freeze(['sessions','reports','blocks','bans','moderation_actions','analytics_daily','analytics_presence','analytics_regions']);
const pgFiles=['postgresql.conf','postgresql.auto.conf','pg_hba.conf','pg_ident.conf','PG_VERSION'];
const sha=/^[a-f0-9]{40}$/;
const passwordPattern=/^[a-f0-9]{64}$/;
const unsafeWindowsPath=/[%!^&|<>"\x00-\x1f]/;
const samePath=(a,b)=>typeof a==='string'&&path.isAbsolute(a)&&(windows?path.resolve(a).toLowerCase()===b.toLowerCase():path.resolve(a)===b);
const fail=code=>{throw Object.assign(Error(code),{betaCode:code});};
const generate=()=>randomBytes(32).toString('hex');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function scramVerifier(password){
 // PostgreSQL accepts a precomputed verifier. Generated hex passwords are already normalized ASCII.
 const salt=randomBytes(16),iterations=4096;
 const salted=pbkdf2Sync(password,salt,iterations,32,'sha256');
 const key=label=>createHmac('sha256',salted).update(label).digest();
 const stored=createHash('sha256').update(key('Client Key')).digest('base64');
 return 'SCRAM-SHA-256$'+iterations+':'+salt.toString('base64')+'$'+stored+':'+key('Server Key').toString('base64');
}

function stat(file){
 try{return fs.lstatSync(file);}catch(e){if(e.code!=='ENOENT')throw e;return null;}
}
function directory(dir){
 const s=stat(dir);
 if(!s?.isDirectory()||s.isSymbolicLink()||!samePath(fs.realpathSync.native(dir),dir))fail('unsafe-beta-directory');
 return s;
}
function regular(file,max=1024*1024){
 const s=stat(file);
 if(!s?.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>max)fail('unsafe-beta-file');
 return s;
}
function ownFile(file,body){
 const fd=fs.openSync(file,'wx',0o600);
 try{fs.writeFileSync(fd,body);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
async function removeTemporaryFile(file){
 for(let attempt=0;;attempt++){
  try{fs.unlinkSync(file);return;}
  catch(error){
   if(error.code==='ENOENT')return;
   // The child or a Windows scanner can briefly retain a handle after exit.
   if(!windows||attempt===30||!['EBUSY','EPERM','EACCES'].includes(error.code))fail('beta-temporary-file-cleanup-failed');
   await delay(100);
  }
 }
}
function publish(file,body){
 const temp=file+'.pending';
 ownFile(temp,body);
 fs.linkSync(temp,file);
 fs.unlinkSync(temp);
}
function read(file,max){
 regular(file,max);
 return fs.readFileSync(file,'utf8');
}
function rootPath(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.normalize(root)!==root||path.basename(root)!==beta.dataFolder||
  (windows&&(!/^[A-Za-z]:\\/.test(root)||root.slice(2).includes(':')||unsafeWindowsPath.test(root)))||
  root.split(/[\\/]/).slice(0,-1).some(part=>/^nitefall(?:-production|-beta)?$/i.test(part)))fail('expected-dedicated-beta-root');
 return root;
}
function layout(root,port=beta.dbPort){
 rootPath(root);
 if(!Number.isInteger(port)||port<1024||port>65535||[5432,55432].includes(port))fail('invalid-beta-port');
 const data=path.join(root,'PostgreSQL','data');
 const secrets=path.join(root,'Secrets'),archives=path.join(root,'Backups');
 return {root,port,data,secrets,archives,lock:path.join(root,'operation.lock'),
  intent:path.join(root,'provisioning.json'),ready:path.join(root,'ready.json')};
}

const envKeys=new Set(['PATH','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','XDG_CONFIG_HOME','TEMP','TMP','TMPDIR']);
function childEnv(extra={}){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>envKeys.has(key.toUpperCase())));
 return {...env,LANG:'C',LC_ALL:'C',...extra};
}
async function command(executable,args,options={}){
 try{
  const {stdout}=await promisify(execFile)(executable,args,{timeout:120000,maxBuffer:1024*1024,windowsHide:true,env:childEnv(),...options});
  return stdout;
 }catch{fail('beta-tool-command-failed');}
}
async function requirePrivateRoot(root){
 directory(root);
 await requirePrivatePaths([root],true);
}
async function requirePrivatePaths(paths,protectedAcl=false){
 if(!windows){
  for(const file of paths){
   const info=fs.lstatSync(file);
   if(info.uid!==process.getuid()||(info.mode&0o077)!==0)fail(protectedAcl?'beta-root-permissions':'beta-path-permissions');
  }
  return;
 }
 const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=`$ErrorActionPreference='Stop'
 $me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $allowed=@($me,'S-1-5-18','S-1-5-32-544')
 foreach ($target in (ConvertFrom-Json $env:NITEFALL_ACL_TARGETS)) {
  $a=Get-Acl -LiteralPath $target
  $entries=$a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (($env:NITEFALL_ACL_PROTECTED -eq '1' -and !$a.AreAccessRulesProtected) -or
      ($allowed -notcontains $a.GetOwner([Security.Principal.SecurityIdentifier]).Value) -or !$entries.Count -or
      @($entries | Where-Object { $_.AccessControlType -eq 'Allow' -and $allowed -notcontains $_.IdentityReference.Value }).Count) { exit 2 }
 }`;
 try{await command(ps,['-NoProfile','-NonInteractive','-Command',script],{env:childEnv({
  NITEFALL_ACL_TARGETS:JSON.stringify(paths),NITEFALL_ACL_PROTECTED:protectedAcl?'1':'0'
 }),timeout:10000});}
 catch{fail(protectedAcl?'beta-root-permissions':'beta-path-permissions');}
}
function binTools(bin){
 if(typeof bin!=='string'||!path.isAbsolute(bin)||(windows&&unsafeWindowsPath.test(bin))||
    !samePath(fs.realpathSync.native(bin),bin))fail('expected-absolute-postgres-bin');
 return Object.fromEntries(['initdb','postgres','pg_ctl','pg_dump','pg_restore','pg_controldata'].map(name=>{
  const exe=path.join(bin,name+(windows?'.exe':''));
  const s=fs.lstatSync(exe);
  if(!s.isFile()||s.isSymbolicLink())fail('invalid-postgres-executable');
  return [name,exe];
 }));
}
async function checkClusterPermissions(p){
 const dirs=[path.dirname(p.data),p.data,p.secrets,p.archives];
 const secrets=['postgres-admin.env','application.env','migration.env','backup.env'].map(name=>path.join(p.secrets,name));
 for(const dir of dirs)directory(dir);
 for(const file of secrets)regular(file,8192);
 await requirePrivatePaths([...dirs,...secrets]);
}
async function portFree(port){
 const server=net.createServer();
 await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen({port,host:loopback,exclusive:true},()=>server.close(resolve));
 }).catch(()=>fail('beta-port-unavailable'));
}
function localId(p){
 return JSON.stringify({environment:'beta',database:'nitefall',port:p.port,dataDirectory:p.data});
}
function readIdentity(p,file){
 const record=JSON.parse(read(file,8192));
 if(record.version!==1||JSON.stringify(record.identity)!==localId(p))fail('beta-filesystem-identity-mismatch');
 return record;
}
function configHashes(p){
 directory(path.dirname(p.data));directory(p.data);
 for(const child of ['global','pg_wal','pg_tblspc'])directory(path.join(p.data,child));
 if(fs.readdirSync(path.join(p.data,'pg_tblspc')).length)fail('unexpected-beta-tablespaces');
 return pgFiles.map(name=>digest(read(path.join(p.data,name))));
}
async function systemId(p,tools){
 const result=await command(tools.pg_controldata,['-D',p.data],{timeout:10000});
 const id=/^Database system identifier:\s+(\d+)\r?$/m.exec(result)?.[1];
 if(!id)fail('beta-system-identifier-unavailable');
 return id;
}
function credentials(p,name,role,password,database='nitefall',extra=''){
 ownFile(path.join(p.secrets,name),`PGHOST=${loopback}\nPGPORT=${p.port}\nPGDATABASE=${database}\nPGUSER=${role}\nPGPASSWORD=${password}\n`+extra);
}
function readCredentials(p,name,role,database='nitefall'){
 const env=parseEnv(read(path.join(p.secrets,name),8192));
 if(env.PGHOST!==loopback||env.PGPORT!==String(p.port)||env.PGDATABASE!==database||env.PGUSER!==role||
  !passwordPattern.test(env.PGPASSWORD||''))fail('beta-credential-identity-mismatch');
 return env.PGPASSWORD;
}
async function connect(p,role,password,database='nitefall',timeout=5000){
 const client=new Client({host:loopback,port:p.port,database,user:role,password,ssl:false,
  connectionTimeoutMillis:timeout,statement_timeout:120000,options:'-c search_path=pg_catalog -c timezone=UTC'});
 client.on('error',()=>{});
 try{await client.connect();return client;}catch(e){await client.end().catch(()=>{});throw e;}
}
const close=c=>c.end().catch(()=>{});

async function withServer(p,tools,work){
 if(stat(path.join(p.data,'postmaster.pid')))fail('beta-postmaster-already-present');
 await portFree(p.port);
 if(windows)return withWindowsServer(p,tools,work);
 return withForegroundServer(p,tools,work);
}

function classifyStartup(message){
 if(/administrative permissions|privileged user/i.test(message))return 'beta-postgres-requires-unprivileged-account';
 if(/address already in use|could not bind|could not create any TCP\/IP sockets|forbidden by its access permissions/i.test(message))return 'beta-port-unavailable';
 if(/configuration file|invalid value for parameter|unrecognized configuration parameter/i.test(message))return 'beta-postgres-invalid-configuration';
 if(/permission denied|access is denied/i.test(message))return 'beta-postgres-permission-denied';
 return 'beta-postgres-start-failed';
}

async function withWindowsServer(p,tools,work){
 const pidFile=path.join(p.data,'postmaster.pid'),started=Math.floor(Date.now()/1000);
 const diagnostic=path.join(path.dirname(p.data),'startup-'+randomBytes(12).toString('hex')+'.log');
 ownFile(diagnostic,'');
 const launcher=spawn(tools.pg_ctl,['-D',p.data,'-l',diagnostic,'-w','-t','60','start'],{
  env:childEnv(),windowsHide:true,stdio:'ignore',signal:AbortSignal.timeout(65000)
 });
 const result=await new Promise(resolve=>{
  launcher.once('exit',resolve);launcher.once('error',()=>resolve(null));
 });
 async function verifiedPostmaster(expected){
  const raw=read(pidFile,8192);
  const [pid,dir,start,port]=raw.split(/\r?\n/);
  if((expected&&pid!==expected.pid)||!/^[1-9]\d{0,9}$/.test(pid)||!samePath(dir,p.data)||port!==String(p.port)||
     !/^\d{1,12}$/.test(start)||Number(start)<started-1||Number(start)>Date.now()/1000+1)fail('beta-postmaster-identity-mismatch');
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=`$ErrorActionPreference='Stop'
   $handle=Get-Process -Id ([int]$env:NITEFALL_CHECK_PID)
   try {
   $null=$handle.Handle
   if ($handle.HasExited) { exit 2 }
   $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:NITEFALL_CHECK_PID)
   $owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
   $me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
   $m=[regex]::Match($p.CommandLine,'(?:^|\\s)-D\\s+(?:"([^"]+)"|([^\\s"]+))(?:\\s|$)')
   $dir=if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
   if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $me -or $p.ExecutablePath -ne $env:NITEFALL_CHECK_EXE -or !$m.Success -or
       [IO.Path]::GetFullPath($dir) -ne $env:NITEFALL_CHECK_DATA -or
       [Math]::Abs(([DateTimeOffset]$p.CreationDate).ToUnixTimeSeconds()-[long]$env:NITEFALL_CHECK_START) -gt 5 -or
       [Math]::Abs(($handle.StartTime.ToUniversalTime()-([DateTimeOffset]$p.CreationDate).UtcDateTime).TotalSeconds) -gt 1) { exit 2 }
   $birth=[string]$handle.StartTime.ToUniversalTime().Ticks
   if ($env:NITEFALL_STOP_BIRTH) {
    $original=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:NITEFALL_CHECK_RECORD))
    if ($birth -cne $env:NITEFALL_STOP_BIRTH -or
        [IO.File]::ReadAllText((Join-Path $env:NITEFALL_CHECK_DATA 'postmaster.pid')) -cne $original -or $handle.HasExited) { exit 2 }
    & $env:NITEFALL_PG_CTL -D $env:NITEFALL_CHECK_DATA -m fast -w -t 30 stop | Out-Null
    if ($LASTEXITCODE -ne 0 -or !$handle.WaitForExit(3000)) { exit 3 }
   }
   [Console]::WriteLine($birth)
   } finally { $handle.Dispose() }`;
  let birth;
  try{birth=(await command(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{timeout:expected?40000:10000,env:childEnv({
   NITEFALL_CHECK_PID:pid,NITEFALL_CHECK_EXE:tools.postgres,
   NITEFALL_CHECK_DATA:p.data,NITEFALL_CHECK_START:start,NITEFALL_CHECK_RECORD:Buffer.from(raw).toString('base64'),
   NITEFALL_PG_CTL:tools.pg_ctl,NITEFALL_STOP_BIRTH:expected?.birth||''
  })})).trim();}catch{fail(expected?'beta-postmaster-stop-unverified':'beta-postmaster-identity-mismatch');}
  if(!/^\d{15,20}$/.test(birth))fail('beta-postmaster-identity-mismatch');
  return {pid,birth};
 }
 let owned;
 try{
  if(result!==0){
   let code='beta-postgres-start-failed';
   try{code=classifyStartup(read(diagnostic,32768));}catch{}
   fail(code);
  }
  owned=await verifiedPostmaster();
  return await work();
 }finally{
  if(stat(pidFile)){
   const current=owned||await verifiedPostmaster();
   await verifiedPostmaster(current);
   if(stat(pidFile))fail('beta-postgres-stop-unverified');
   await removeTemporaryFile(diagnostic);
  }else{
   await removeTemporaryFile(diagnostic);
   if(owned)fail('beta-postgres-exited-before-shutdown');
  }
 }
}

async function withForegroundServer(p,tools,work){
 const child=spawn(tools.postgres,['-D',p.data],{env:childEnv(),stdio:['ignore','ignore','pipe'],windowsHide:true});
 let startupMessage='';
 const capture=chunk=>{if(startupMessage.length<4096)startupMessage+=chunk.toString('utf8');};
 child.stderr.on('data',capture);
 let exited=false,ready=false,startedAt=Math.floor(Date.now()/1000);
 const done=new Promise(resolve=>{
  child.once('exit',(code)=>{exited=true;resolve(code);});
  child.once('error',()=>{exited=true;resolve(null);});
 });
 function ownsServer(){
  if(exited||!child.pid)return false;
  try{
   const [pid,dir,start,port]=read(path.join(p.data,'postmaster.pid'),8192).split(/\r?\n/);
   return pid===String(child.pid)&&samePath(dir,p.data)&&Number(start)>=startedAt-1&&Number(start)<=Date.now()/1000+1&&port===String(p.port);
  }catch{return false;}
 }
 try{
  for(let i=0;i<300;i++){
   if(exited)fail(classifyStartup(startupMessage));
   if(ownsServer()&&/\nready\s*$/.test(read(path.join(p.data,'postmaster.pid'),8192))){
    ready=true;startupMessage='';child.stderr.off('data',capture);child.stderr.resume();
    return await work();
   }
   await delay(100);
  }
  fail('beta-postgres-start-timeout');
 }finally{
  if(exited){
   if(ready)fail('beta-postgres-exited-before-shutdown');
  }else{
   if(!ownsServer()){child.stderr.destroy();child.unref();fail('beta-shutdown-identity-unverified');}
   let code;
   try{
    if(!child.kill('SIGINT'))fail('beta-postgres-stop-failed');
    const timer=AbortSignal.timeout(35000);
    code=await new Promise((resolve,reject)=>{
     const abort=()=>reject(Error('beta-postgres-stop-timeout'));
     timer.addEventListener('abort',abort,{once:true});
     done.then(value=>{timer.removeEventListener('abort',abort);resolve(value);});
    });
   }
   catch{child.stderr.destroy();child.unref();fail('beta-postgres-stop-failed');}
   if(code!==0||stat(path.join(p.data,'postmaster.pid')))fail('beta-postgres-stop-unverified');
  }
 }
}

async function bootstrapIdentity(c,p,expectedId,database){
 const {rows:[row]}=await c.query(`SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,
  host(inet_server_addr()) AS address,current_setting('data_directory') AS data,current_setting('cluster_name') AS marker,
  current_setting('server_version_num')::int AS version,system_identifier::text AS id FROM pg_control_system()`);
 if(!row||row.db!==database||row.role!=='postgres'||row.address!==loopback||row.port!==p.port||
  row.marker!=='nitefall-beta'||row.id!==expectedId||!samePath(row.data,p.data)||row.version<160000||row.version>=200000)fail('beta-bootstrap-identity-mismatch');
}
const migrationIdentity=p=>({environment:'beta',port:p.port,role:roles.migration,dataDirectory:p.data});

async function bootstrap(p,passwords,id){
 const admin=await connect(p,'postgres',passwords.admin,'postgres');
 try{
  await bootstrapIdentity(admin,p,id,'postgres');
  const {rows}=await admin.query('SELECT datname FROM pg_database ORDER BY datname');
  if(rows.map(row=>row.datname).join(',')!=='postgres,template0,template1'||
   (await admin.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'nitefall%'")).rows[0].n)fail('beta-cluster-not-empty');
  await admin.query('CREATE DATABASE nitefall TEMPLATE template0');
  await admin.query('REVOKE ALL ON DATABASE postgres, template0, template1 FROM PUBLIC');
 }finally{await close(admin);}
 const db=await connect(p,'postgres',passwords.admin);
 try{
  await bootstrapIdentity(db,p,id,'nitefall');
  const {rows}=await db.query("SELECT nspname FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','pg_toast','information_schema','public')");
  if(rows.length)fail('beta-database-not-empty');
  for(const name of baseline)await db.query(fs.readFileSync(path.join(project,name),'utf8'));
  await db.query(`BEGIN;
    REVOKE ALL ON DATABASE nitefall FROM PUBLIC;
    REVOKE ALL ON SCHEMA public,nitefall FROM PUBLIC;
    CREATE ROLE nitefall_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    CREATE ROLE nitefall_cleanup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    GRANT CONNECT ON DATABASE nitefall TO nitefall_migrator;
    GRANT USAGE, CREATE ON SCHEMA nitefall TO nitefall_migrator;
    ALTER DEFAULT PRIVILEGES FOR ROLE nitefall_migrator IN SCHEMA nitefall GRANT SELECT ON TABLES TO nitefall_backup;
    CREATE TABLE nitefall.environment_identity (
      singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
      environment TEXT NOT NULL CHECK (environment='beta')
    );
    INSERT INTO nitefall.environment_identity(singleton,environment) VALUES(TRUE,'beta');
    GRANT SELECT ON nitefall.environment_identity TO nitefall_app,nitefall_moderator,nitefall_backup,nitefall_migrator;
    CREATE FUNCTION nitefall.beta_data_directory() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO pg_catalog AS $$ SELECT current_setting('data_directory') $$;
    REVOKE ALL ON FUNCTION nitefall.beta_data_directory() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION nitefall.beta_data_directory() TO nitefall_backup,nitefall_migrator,nitefall_moderator;
    COMMIT;`);
  // The marker and the data-directory attestation stay owned by postgres.
  for(const table of tables)await db.query('ALTER TABLE nitefall.'+table+' OWNER TO nitefall_migrator');
  // A table owner can add triggers to tables used by cleanup. Keep that execution
  // inside a non-login role with only the existing cleanup's table privileges.
  await db.query(`BEGIN;
    GRANT USAGE ON SCHEMA nitefall TO nitefall_cleanup;
    GRANT SELECT, UPDATE, DELETE ON nitefall.sessions TO nitefall_cleanup;
    GRANT SELECT, UPDATE ON nitefall.reports,nitefall.bans,nitefall.moderation_actions,nitefall.blocks TO nitefall_cleanup;
    ALTER FUNCTION nitefall.cleanup_expired_sessions() OWNER TO nitefall_cleanup;
    COMMIT;`);
  for(const [key,role] of Object.entries(roles))await db.query('ALTER ROLE '+role+' PASSWORD '+db.escapeLiteral(scramVerifier(passwords[key])));
  for(const key of Object.keys(roles)){
   const role=roles[key],client=await connect(p,role,passwords[key]);
   try{
    if(key==='backup'||key==='migration')await assertIdentity(client,{...migrationIdentity(p),role});
    else{
     const r=await client.query('SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,environment FROM nitefall.environment_identity');
     if(r.rows.length!==1||r.rows[0].db!=='nitefall'||r.rows[0].role!==role||r.rows[0].port!==p.port||r.rows[0].environment!=='beta')fail('beta-role-identity-mismatch');
    }
   }finally{await close(client);}
  }
 }finally{await close(db);}
}

async function verifiedBackup(p,tools,password){
 const client=await connect(p,roles.backup,password);
 try{
  await assertIdentity(client,{...migrationIdentity(p),role:roles.backup});
  const rows=await counts(client);
  const job=fs.mkdtempSync(path.join(p.archives,'beta-'));
  const name='nitefall-'+stamp()+'.dump',partial=path.join(job,name+'.partial'),archive=path.join(job,name);
  const passFile=path.join(job,'dump-auth.tmp');
  ownFile(passFile,[loopback,p.port,'nitefall',roles.backup,password].join(':')+'\n');
  try{
   await command(tools.pg_dump,['--no-password','--host='+loopback,'--port='+p.port,'--username='+roles.backup,
    '--dbname=nitefall','--format=custom','--schema=nitefall','--file='+partial],{env:childEnv({PGPASSFILE:passFile}),timeout:600000});
  }finally{await removeTemporaryFile(passFile);}
  checkToc(await command(tools.pg_restore,['--list',partial]),Object.keys(rows));
  const checksum=await sha256(partial);
  ownFile(archive+'.sha256',checksum+'  '+name+'\n');
  ownFile(archive+'.manifest.json',JSON.stringify({version:1,environment:'beta',database:'nitefall',sourcePort:p.port,archive:name,sha256:checksum}));
  fs.renameSync(partial,archive);
  return name;
 }finally{await close(client);}
}
async function applyPlan(p,tools,releaseSha,plan,passwords,cancelled){
 const client=await connect(p,roles.migration,passwords.migration);
 try{return await migrate({client,plan,releaseSha,identity:migrationIdentity(p),approved:true,cancelled,
  backup:()=>verifiedBackup(p,tools,passwords.backup)});}
 finally{await close(client);}
}

async function verifyProvisioned(p,tools){
 readIdentity(p,p.intent);
 const ready=readIdentity(p,p.ready);
 await checkClusterPermissions(p);
 if(JSON.stringify(configHashes(p))!==JSON.stringify(ready.config)||await systemId(p,tools)!==ready.systemId)fail('beta-cluster-files-changed');
 return ready;
}

async function operate({action,p,bin,releaseSha,plan,cancelled=()=>false}){
 await requirePrivateRoot(p.root);
 if(action==='status'){
  if(stat(p.ready)){readIdentity(p,p.ready);return 'provisioned';}
  if(fs.readdirSync(p.root).length)return 'incomplete-or-occupied';
  return 'unprovisioned';
 }
 if(!['provision','migrate'].includes(action)||!sha.test(releaseSha)||!plan?.supported)fail('invalid-beta-operation');
 if(action==='provision'&&fs.readdirSync(p.root).length)fail('beta-root-not-empty');
 const tools=binTools(bin);
 try{fs.mkdirSync(p.lock,{mode:0o700});}catch{fail('beta-operation-lock-present');}
 try{
  if(cancelled())fail('beta-operation-cancelled');
  if(action==='migrate'){
   await verifyProvisioned(p,tools);
   // Each file is validated against the fixed profile and role before it can be used.
   const passwords={migration:readCredentials(p,'migration.env',roles.migration),backup:readCredentials(p,'backup.env',roles.backup)};
   return (await withServer(p,tools,()=>applyPlan(p,tools,releaseSha,plan,passwords,cancelled))).status;
  }
  if(fs.readdirSync(p.root).some(name=>name!=='operation.lock'))fail('beta-root-not-empty');
  await portFree(p.port);
  const identity=JSON.parse(localId(p));
  ownFile(p.intent,JSON.stringify({version:1,identity}));
  for(const dir of [path.dirname(p.data),p.secrets,p.archives])fs.mkdirSync(dir,{mode:0o700});
  const passwords=Object.fromEntries(['admin','app','moderator','backup','migration','dashboard'].map(name=>[name,generate()]));
  credentials(p,'postgres-admin.env','postgres',passwords.admin,'postgres');
  credentials(p,'application.env',roles.app,passwords.app,'nitefall',
   'NITEFALL_ENV=beta\nNODE_ENV=production\nNITEFALL_ADMIN_DB_PASSWORD='+passwords.moderator+'\nNITEFALL_ADMIN_PASSWORD='+passwords.dashboard+'\n');
  credentials(p,'backup.env',roles.backup,passwords.backup);
  credentials(p,'migration.env',roles.migration,passwords.migration);
  const pwFile=path.join(p.secrets,'initdb-password.tmp');
  ownFile(pwFile,passwords.admin+'\n');
  try{await command(tools.initdb,['-D',p.data,'-U','postgres','--auth=scram-sha-256','--encoding=UTF8','--locale=C','--pwfile='+pwFile]);}
  finally{await removeTemporaryFile(pwFile);}
  fs.appendFileSync(path.join(p.data,'postgresql.conf'),`\nlisten_addresses='127.0.0.1'\nport=${p.port}\nunix_socket_directories=''\ncluster_name='nitefall-beta'
timezone='UTC'\nmax_connections=25\nshared_buffers='64MB'\npassword_encryption='scram-sha-256'
log_statement='none'\nlog_min_error_statement='panic'\nlog_parameter_max_length=0\nlog_parameter_max_length_on_error=0\n`);
  fs.writeFileSync(path.join(p.data,'pg_hba.conf'),`host postgres,nitefall postgres 127.0.0.1/32 scram-sha-256
host nitefall nitefall_app,nitefall_moderator,nitefall_backup,nitefall_migrator 127.0.0.1/32 scram-sha-256\n`);
  await checkClusterPermissions(p);
  const config=configHashes(p),id=await systemId(p,tools);
  await withServer(p,tools,async()=>{
   if(cancelled())fail('beta-operation-cancelled');
   await bootstrap(p,passwords,id);
   await applyPlan(p,tools,releaseSha,plan,passwords,cancelled);
  });
  if(cancelled())fail('beta-operation-cancelled');
  publish(p.ready,JSON.stringify({version:1,identity,systemId:id,config}));
  return 'provisioned';
 }finally{fs.rmdirSync(p.lock);}
}

module.exports={layout,operate,connect,close,readPlan,readCredentials,withServer,binTools,baseline,
 requirePrivateRoot,requirePrivatePaths,directory,regular,read,ownFile,command,portFree,childEnv,removeTemporaryFile,bootstrapIdentity,systemId,verifyProvisioned};
