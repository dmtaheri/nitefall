'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const assert=require('node:assert/strict');
const NAME=/^nitefall-(\d{8}-\d{9}Z)\.dump$/;
const REQUIRED=['analytics_daily','analytics_presence','analytics_regions','bans','blocks','environment_identity','moderation_actions','reports','sessions'].sort();
const IDENT=/^[a-z_][a-z0-9_]{0,62}$/;
const COUNT=/^(0|[1-9][0-9]*)$/;
const HASH=/^[a-f0-9]{64}$/;
function stamp(d=new Date()){return d.toISOString().replace(/[-:]/g,'').replace('T','-').replace('.','')}
function timestamp(name){
  const m=NAME.exec(name);if(!m)return NaN;
  const s=m[1],iso=s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8)+'T'+s.slice(9,11)+':'+s.slice(11,13)+':'+s.slice(13,15)+'.'+s.slice(15,18)+'Z';
  const t=Date.parse(iso);if(!Number.isFinite(t)||stamp(new Date(t))!==s)return NaN;return t;
}
function safeFile(p,max=Infinity){
  const s=fs.lstatSync(p);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=max,'Invalid backup file');return s;
}
function safeDir(p){const s=fs.lstatSync(p);assert.ok(s.isDirectory()&&!s.isSymbolicLink(),'Unsafe backup directory');return p;}
async function sha256(p){safeFile(p);const h=crypto.createHash('sha256');await pipeline(fs.createReadStream(p),h);return h.digest('hex');}
function validateCounts(o){
  assert.ok(o&&typeof o==='object'&&!Array.isArray(o),'Invalid table counts');
  const keys=Object.keys(o).sort();assert.ok(keys.length<=100&&REQUIRED.every(k=>keys.includes(k)),'Missing required tables');
  assert.ok(keys.every(k=>IDENT.test(k)&&typeof o[k]==='string'&&COUNT.test(o[k])),'Invalid table name or count');assert.equal(o.environment_identity,'1');
  return keys;
}
const production={environment:'production',sourcePort:55432};
function validateManifest(m,name,source=production){
  assert.ok(m&&m.version===1&&m.environment===source.environment&&m.database==='nitefall'&&m.sourcePort===source.sourcePort&&m.archive===name,'Wrong backup identity');
  assert.ok(Number.isFinite(timestamp(name))&&Date.parse(m.createdAt)===timestamp(name),'Invalid backup timestamp');
  assert.ok(HASH.test(m.sha256)&&Number.isSafeInteger(m.bytes)&&m.bytes>0&&Number.isInteger(m.serverMajor)&&m.serverMajor>=16&&m.serverMajor<=19,'Invalid backup metadata');
  validateCounts(m.counts);return m;
}
async function verifyPair(dir,name,source){
  safeDir(dir);assert.ok(NAME.test(name),'Invalid archive name');
  const dump=path.join(dir,name),stat=safeFile(dump),side=dump+'.sha256',manifest=dump+'.manifest.json';
  safeFile(side,512);safeFile(manifest,65536);
  const m=validateManifest(JSON.parse(fs.readFileSync(manifest,'utf8')),name,source);
  const line=fs.readFileSync(side,'ascii').trim();
  assert.equal(line.toLowerCase(),(m.sha256+'  '+name).toLowerCase(),'Checksum sidecar mismatch');
  assert.equal(stat.size,m.bytes,'Backup length mismatch');assert.equal(await sha256(dump),m.sha256,'Backup checksum mismatch');
  return {name,dump,side,manifest,m,latestWrite:Math.max(stat.mtimeMs,fs.statSync(side).mtimeMs,fs.statSync(manifest).mtimeMs)};
}
function candidateNames(dir){safeDir(dir);return fs.readdirSync(dir).filter(n=>Number.isFinite(timestamp(n))).sort().reverse();}
async function inventory(dir,source){const good=[],invalid=[];for(const n of candidateNames(dir)){try{good.push(await verifyPair(dir,n,source))}catch{invalid.push(n)}}return {good,invalid};}
function retentionPlan(good,restoreVerifiedName,now=Date.now()){
  // Require an actual restored checksum-verified copy; protect it and newest two.
  const sorted=[...good].sort((a,b)=>b.name.localeCompare(a.name));
  if(!sorted.some(x=>x.name===restoreVerifiedName))return [];
  const cutoff=now-14*86400000;
  return sorted.filter((x,i)=>i>=2&&x.name!==restoreVerifiedName&&timestamp(x.name)<cutoff&&x.latestWrite<cutoff);
}
function verifyIdentity(row,port,role){
  assert.ok(row&&row.db==='nitefall'&&row.role===role&&Number(row.port)===port&&row.environment==='production','Database identity mismatch');
}
async function counts(c){
  const r=await c.query("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='nitefall' AND c.relkind IN ('r','p') ORDER BY c.relname");
  const names=r.rows.map(x=>x.name);
  assert.ok(names.length<=100&&names.every(n=>IDENT.test(n))&&REQUIRED.every(n=>names.includes(n)),'Unexpected schema or missing required table');
  const out={};for(const n of names){const r=await c.query('SELECT count(*)::text AS n FROM nitefall."'+n+'"');out[n]=r.rows[0].n}
  validateCounts(out);return out;
}
function compareCounts(expected,actual){
  const a=validateCounts(expected),b=validateCounts(actual);
  assert.deepEqual(b,a,'Restored schema differs');
  for(const n of a)assert.equal(actual[n],expected[n],'Restored row count differs: '+n);
}
function checkToc(toc,names){
  for(const n of names)assert.ok(new RegExp('\\bTABLE DATA nitefall '+n+'(?:\\s|$)').test(toc),'Missing archive data: '+n);
}
async function publish({dir,name,partial,counts:rows,serverMajor,source=production}){
  safeDir(dir);const stat=safeFile(partial),digest=await sha256(partial);
  const final=path.join(dir,name),m=validateManifest({version:1,environment:source.environment,database:'nitefall',sourcePort:source.sourcePort,archive:name,createdAt:new Date(timestamp(name)).toISOString(),sha256:digest,bytes:stat.size,serverMajor,counts:rows},name,source);
  const s=final+'.sha256',j=final+'.manifest.json';
  assert.ok(![final,s,j].some(p=>fs.existsSync(p)),'Archive name already exists');
  // Write sidecars first. The archive name is published last, only after checks.
  const written=[];try{
    fs.writeFileSync(s,digest+'  '+name+'\n',{flag:'wx',mode:0o600});written.push(s);
    fs.writeFileSync(j,JSON.stringify(m,null,2)+'\n',{flag:'wx',mode:0o600});written.push(j);
    // hard link is exclusive and atomic on the same NTFS volume
    fs.linkSync(partial,final);written.push(final);fs.unlinkSync(partial);
    return m;
  }catch(e){for(const p of written.reverse())try{fs.unlinkSync(p)}catch{}throw e}
}
module.exports={NAME,REQUIRED,stamp,timestamp,safeDir,safeFile,sha256,validateCounts,validateManifest,verifyPair,candidateNames,inventory,retentionPlan,verifyIdentity,counts,compareCounts,checkToc,publish};
