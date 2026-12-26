'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const D=require('../dast-status'),patch=require('../scripts/Apply-Dast.cjs'),{createAdminServer}=require('../admin-server');
const sha='a'.repeat(40),other='b'.repeat(40),date='2026-01-01T00:00:00.000Z';
const run=()=>({headSha:sha,status:'completed',conclusion:'success',jobs:[{name:'Regression checks',conclusion:'success',steps:D.STEPS.map(name=>({name,conclusion:'success'}))}]});
async function main(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-dast-test-'));let server;
 try{
  const proof=D.verifyChecks(run(),sha);
  assert.throws(()=>D.verifyChecks(run(),other));
  for(let i=0;i<D.STEPS.length;i++){const r=run();r.jobs[0].steps[i].conclusion='skipped';assert.throws(()=>D.verifyChecks(r,sha))}
  const failure=run();failure.conclusion='failure';assert.throws(()=>D.verifyChecks(failure,sha));
  // Exercise the patched controller's exact CI entry point with fake GH output.
  const source=fs.readFileSync(path.join(__dirname,'../scripts/Production-Release.cjs'),'utf8');
  const ciFunction=source.slice(source.indexOf('function verifyCI('),source.indexOf('function resolveRemote('));
  let details=run(),writes=[];
  const c=vm.createContext({fs,path,dev:path.resolve(__dirname,'..'),repo:'fixture/repo',deployments:tmp,console:{log(){}},
   require:p=>p.endsWith('dast-status.js')?D:{verifyChecks(){}},
   run:(exe,args)=>exe==='git'?{status:128}:args[1]==='list'?{stdout:'[]'}:{stdout:JSON.stringify(details)},
   approvedRun:()=>123,verifyRunDetail:(r,expected)=>assert.equal(r.headSha,expected),safePath(){},writeState:(file,data)=>writes.push({file,data})});
  vm.runInContext(ciFunction,c);
  details.jobs[0].steps[0].conclusion='failure';
  assert.throws(()=>vm.runInContext('verifyCI("'+sha+'",true)',c),/DAST/);assert.equal(writes.length,0);
  details=run();vm.runInContext('verifyCI("'+sha+'",true)',c);
  assert.equal(writes.at(-1).data.runId,123);assert.equal(writes.at(-1).data.dast.steps.length,D.STEPS.length);
  const dir=path.join(tmp,'Deployment','CI');fs.mkdirSync(dir,{recursive:true});
  const f=path.join(dir,sha+'.json'),read=()=>D.readDashboard({environment:'production',project:path.join(tmp,sha),dir});
  assert.equal(read().status,'not-tested');
  const receipt={version:1,sha,runId:123,verifiedAt:date,dast:proof,extra:'PRIVATE-FIXTURE-VALUE'};
  fs.writeFileSync(f,JSON.stringify(receipt));const d=read();assert.equal(d.status,'passed');assert.equal(d.results.length,D.STEPS.length);assert.equal(d.runId,123);assert.ok(!JSON.stringify(d).includes('PRIVATE-FIXTURE-VALUE'));
  fs.writeFileSync(f,JSON.stringify({...receipt,sha:other}));assert.equal(read().status,'unavailable');
  fs.writeFileSync(f,JSON.stringify({...receipt,dast:{version:1,steps:[]}}));assert.equal(read().status,'unavailable');
  fs.writeFileSync(f,JSON.stringify({...receipt,dast:undefined}));assert.equal(read().status,'not-tested');
  fs.writeFileSync(f,'x'.repeat(8193));assert.equal(read().status,'unavailable');
  const repo=path.join(tmp,'repo');fs.mkdirSync(repo);
  function git(args){const r=spawnSync('git',args,{cwd:repo,encoding:'utf8',timeout:5000});assert.equal(r.status,0);return r.stdout.trim()}
  git(['init','-q']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture']);const id=git(['rev-parse','HEAD']);
  const local=path.join(tmp,'Dast'),results=D.CHECKS.map(name=>({name,status:'passed'})),readLocal=()=>D.readDashboard({environment:'development',project:repo,dir:local});
  D.saveLocal({version:1,sha:id,completedAt:date,outcome:'passed',results,extra:'PRIVATE-FIXTURE-VALUE'},local);
  assert.equal(readLocal().status,'passed');assert.ok(!JSON.stringify(readLocal()).includes('PRIVATE-FIXTURE-VALUE'));
  results[0].status='failed';assert.throws(()=>D.saveLocal({version:1,sha:id,completedAt:date,outcome:'passed',results},local));
  D.saveLocal({version:1,sha:id,completedAt:date,outcome:'failed',results},local);assert.equal(readLocal().status,'failed');
  git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','next']);assert.equal(readLocal().status,'different-commit');
  // Actual private HTTP route: no DB, no production.
  const reserve=net.createServer();await new Promise(ok=>reserve.listen(0,'127.0.0.1',ok));const port=reserve.address().port;await new Promise(ok=>reserve.close(ok));
  assert.ok(![3000,3001,3100,3101,5432,55432,55434].includes(port));
  const origin='http://127.0.0.1:'+port,password='fixture-only-admin-password';let reads=0;
  server=createAdminServer({port,password,store:{dast(){reads++;return d}}});await new Promise((ok,no)=>server.once('error',no).listen(port,'127.0.0.1',ok));
  const get=(p,o)=>fetch(origin+p,{signal:AbortSignal.timeout(3000),...o});
  assert.equal((await get('/api/dast')).status,401);assert.equal(reads,0);
  const headers={Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'};
  const login=await get('/api/login',{method:'POST',headers,body:JSON.stringify({password})});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json();
  const response=await get('/api/dast',{headers:{Cookie:cookie}});assert.equal(response.status,200);assert.deepEqual(await response.json(),d);
  assert.equal((await get('/api/dast',{headers:{Cookie:cookie,Origin:'https://invalid.example'}})).status,403);
  assert.equal((await get('/api/dast',{method:'POST',headers:{...headers,Cookie:cookie,'X-CSRF-Token':csrf},body:'{}'})).status,404);assert.equal(reads,1);
  const root=path.resolve(__dirname,'..');for(const [file,fn] of patch.changes){const s=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(s),s,'Patch must be idempotent: '+file)}
  console.log('PASS: all required CI steps, exact commit, bad and skipped runs, bounded sanitized receipts, stale local reports, authenticated read-only route and idempotent integration.');
 }finally{if(server?.listening){server.closeAllConnections();await new Promise(ok=>server.close(ok))}fs.rmSync(tmp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
