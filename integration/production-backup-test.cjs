'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const C=require('../scripts/production-backup-core.cjs');
const names=C.REQUIRED,counts=Object.fromEntries(names.map(n=>[n,n==='environment_identity'?'1':'0']));
const now=Date.parse('2026-12-25T18:00:00Z'),day=86400000;
const archive=(t)=>'nitefall-'+C.stamp(new Date(t))+'.dump';
async function main(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-backup-unit-'));
 try{
  assert.equal(C.timestamp(archive(now)),now);
  assert.ok(Number.isNaN(C.timestamp('nitefall-20260230-180000000Z.dump')));
  assert.ok(Number.isNaN(C.timestamp('../'+archive(now))));
  const id={db:'nitefall',role:'nitefall_backup',port:55432,environment:'production'};
  C.verifyIdentity(id,55432,'nitefall_backup');
  for(const bad of [{port:5432},{environment:'development'},{db:'postgres'},{role:'postgres'}])
   assert.throws(()=>C.verifyIdentity({...id,...bad},55432,'nitefall_backup'));
  const fake={async query(q){if(q.includes('pg_class'))return {rows:names.map(name=>({name}))};const name=q.match(/"([^"]+)"$/)[1];return {rows:[{n:counts[name]}]}}};
  C.compareCounts(counts,await C.counts(fake));
  assert.throws(()=>C.compareCounts(counts,{...counts,sessions:'1'}));
  assert.throws(()=>C.validateCounts({...counts,environment_identity:'0'}));
  assert.throws(()=>C.validateCounts({...counts,'unsafe name':'0'}));
  const toc=names.map((n,i)=>i+'; 0 1 TABLE DATA nitefall '+n+' postgres').join('\n');
  C.checkToc(toc,names);assert.throws(()=>C.checkToc(toc.replace('TABLE DATA nitefall sessions','TABLE nitefall sessions'),names));
  const all=[];
  for(const age of [0,1,15,20,30]){
   const name=archive(now-age*day),partial=path.join(dir,name+'.partial');
   fs.writeFileSync(partial,'fake archive bytes '+age);
   await C.publish({dir,name,partial,counts,serverMajor:19});
   assert.ok(!fs.existsSync(partial));const p=await C.verifyPair(dir,name);
   for(const file of [p.dump,p.side,p.manifest])fs.utimesSync(file,new Date(now-age*day),new Date(now-age*day));
   all.push(name);
  }
  const {good,invalid}=await C.inventory(dir);assert.equal(good.length,5);assert.equal(invalid.length,0);
  assert.deepEqual(C.retentionPlan(good,null,now),[]);
  assert.deepEqual(C.retentionPlan(good,all[3],now).map(x=>x.name),[all[2],all[4]]);
  assert.deepEqual(C.retentionPlan(good.slice(2),all[4],now),[]);
  const futureWrite={...good[2],latestWrite:now};
  assert.deepEqual(C.retentionPlan([good[0],good[1],futureWrite,good[3],good[4]],all[3],now).map(x=>x.name),[all[4]]);
  const p=good[0];const original=fs.readFileSync(p.dump);
  fs.writeFileSync(p.dump,Buffer.alloc(original.length,65));await assert.rejects(C.verifyPair(dir,p.name),/checksum/i);
  fs.writeFileSync(p.dump,original);const side=fs.readFileSync(p.side);fs.writeFileSync(p.side,'0'.repeat(64)+'  '+p.name);await assert.rejects(C.verifyPair(dir,p.name));fs.writeFileSync(p.side,side);
  const meta=fs.readFileSync(p.manifest);fs.writeFileSync(p.manifest,JSON.stringify({...p.m,sourcePort:5432}));await assert.rejects(C.verifyPair(dir,p.name));fs.writeFileSync(p.manifest,meta);
  fs.writeFileSync(path.join(dir,'unrelated.dump'),'test');fs.writeFileSync(path.join(dir,archive(now+day)+'.partial'),'test');
  assert.equal(C.candidateNames(dir).length,5);
  const duplicate=path.join(dir,'duplicate.partial');fs.writeFileSync(duplicate,'duplicate');
  await assert.rejects(C.publish({dir,name:p.name,partial:duplicate,counts,serverMajor:19}));
  assert.equal((await C.verifyPair(dir,p.name)).m.sha256,p.m.sha256);
  if(process.platform!=='win32'){
   const symlink=path.join(dir,archive(now+day));fs.symlinkSync(p.dump,symlink);
   assert.throws(()=>C.safeFile(symlink));assert.equal((await C.inventory(dir)).invalid.length,1);
  }
  console.log('PASS: production identity, snapshot count validation, archive publication, SHA-256 and corruption rejection, safe retention, incomplete and unrelated file protection.');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
