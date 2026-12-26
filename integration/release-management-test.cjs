'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),vm=require('node:vm');
const {readReleaseManagement}=require('../release-management');
const {emptyState,release,writeState,transition,approvedRun,verifyRunDetail}=require('../scripts/production-release-core.cjs');
const {createAdminServer}=require('../admin-server');
const patch=require('../scripts/Apply-ReleaseManagement.cjs');
const root=path.resolve(__dirname,'..');
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
const timestamp='2026-01-02T03:04:05.000Z';
async function main(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-releases-fixture-'));
 const prod=path.join(tmp,'Nitefall-Production'),dir=path.join(prod,'Deployment'),stateFile=path.join(dir,'state.json'),ciDir=path.join(dir,'CI');
 const options={environment:'production',productionRoot:prod,checkout:path.join(prod,'Releases',c)};
 const read=()=>readReleaseManagement(options);
 let server;
 try{
  assert.equal(read().status,'not-configured');
  fs.mkdirSync(ciDir,{recursive:true});
  const state={...emptyState(),active:release(b,'release'),previous:release(a,'baseline'),pending:release(c,'release'),history:[
   {time:timestamp,event:'release-healthy',sha:a},{time:timestamp,event:'release-healthy',sha:b},{time:timestamp,event:'startup-pending',sha:c},
   {time:timestamp,event:'simulated-failure',sha:c},{time:timestamp,event:'rollback-healthy',sha:b},
   {time:timestamp,event:'SECRET-TOKEN-DO-NOT-LEAK',sha:b},{time:'<script>',event:'startup-pending',sha:c},{time:timestamp,event:'startup-pending',sha:'../../secret'}
  ],credential:'SECRET-TOKEN-DO-NOT-LEAK'};
  writeState(stateFile,state);
  writeState(path.join(ciDir,b+'.json'),{version:1,sha:b,runId:1234,verifiedAt:timestamp,token:'SECRET-TOKEN-DO-NOT-LEAK'});
  writeState(path.join(ciDir,c+'.json'),{version:1,sha:b,runId:1234,verifiedAt:timestamp});
  writeState(path.join(dir,'controller.lock'),{pid:777,time:timestamp,secret:'SECRET-TOKEN-DO-NOT-LEAK'});
  const r=read();
  assert.equal(r.status,'ready');assert.equal(r.active.sha,b);assert.equal(r.previous.sha,a);assert.equal(r.pending.sha,c);assert.equal(r.runningSha,c);
  assert.equal(r.active.lastHealthy,timestamp);assert.equal(r.active.ci.status,'verified');assert.equal(r.active.ci.runId,1234);
  assert.equal(r.previous.ci.status,'not-recorded');assert.equal(r.pending.ci.status,'unavailable');assert.equal(r.controller,'recorded');
  assert.equal(r.history.length,5);assert.equal(r.history[0].event,'rollback-healthy');assert.equal(r.history[1].result,'test');
  assert.ok(!JSON.stringify(r).includes('SECRET-TOKEN'));assert.ok(!JSON.stringify(r).includes('777'));
  assert.equal(readReleaseManagement({...options,environment:'development'}).status,'not-applicable');
  assert.deepEqual(readReleaseManagement({...options,environment:'development'}).history,[]);
  assert.equal(readReleaseManagement({...options,checkout:tmp}).runningSha,null);
  fs.writeFileSync(path.join(ciDir,b+'.json'),'x'.repeat(3000));assert.equal(read().active.ci.status,'unavailable');
  fs.unlinkSync(path.join(dir,'controller.lock'));assert.equal(read().controller,'not-recorded');
  fs.writeFileSync(stateFile,'invalid-json');assert.equal(read().status,'unavailable');
  fs.writeFileSync(stateFile,'x'.repeat(65537));assert.equal(read().status,'unavailable');
  writeState(stateFile,state);
  // Verify the actual controller's CI function records only a successful exact-commit run.
  const source=fs.readFileSync(path.join(root,'scripts/Production-Release.cjs'),'utf8');
  const fn=source.slice(source.indexOf('function verifyCI('),source.indexOf('function resolveRemote('));
  let conclusion='failure';
  const steps=['Run isolated regression and transport checks','Verify backup retention rules','Run real-browser end-to-end checks','Run real PostgreSQL integration checks'];
  let migrationManifest=false,migrationConclusion='skipped';
  const migrationSteps=['Verify database migration safety','Verify real PostgreSQL migration transactions'];
  const ctx=vm.createContext({fs,path,dev:root,require,deployments:dir,repo:'dmtaheri/nitefall',approvedRun,verifyRunDetail,writeState,safePath:p=>assert.ok(fs.lstatSync(p).isDirectory()),console:{log(){}},run:(exe,args)=>{
   if(exe==='git'&&args[0]==='cat-file')return {status:migrationManifest?0:128,stdout:''};
   if(args[1]==='list')return {stdout:JSON.stringify([{headSha:a,headBranch:'main',event:'push',status:'completed',conclusion,databaseId:42}])};
   return {stdout:JSON.stringify({headSha:a,status:'completed',conclusion:'success',jobs:[{name:'Regression checks',conclusion:'success',steps:[...steps.map(name=>({name,conclusion:'success'})),...migrationSteps.map(name=>({name,conclusion:migrationConclusion}))]}]})};
  }});
  vm.runInContext(fn,ctx);
  assert.throws(()=>vm.runInContext('verifyCI("'+a+'")',ctx));assert.equal(read().previous.ci.status,'not-recorded');
  conclusion='success';vm.runInContext('verifyCI("'+a+'")',ctx);assert.equal(read().previous.ci.runId,42);
  migrationManifest=true;
  fs.unlinkSync(path.join(ciDir,a+'.json'));
  assert.throws(()=>vm.runInContext('verifyCI("'+a+'")',ctx),/migration-ci-checks-required/);
  assert.equal(read().previous.ci.status,'not-recorded');
  migrationConclusion='success';
  vm.runInContext('verifyCI("'+a+'")',ctx);
  assert.equal(read().previous.ci.runId,42);
  const transitionState={...emptyState(),active:release(a,'baseline')};
  await transition({state:transitionState,target:release(b,'release'),persist(){},launch:async r=>r,ready:async()=>{},stop:async()=>{}});
  assert.equal(transitionState.history.at(-1).event,'release-healthy');
  // Real loopback HTTP authentication and method isolation.
  const socket=net.createServer();await new Promise((resolve,reject)=>socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port,password='fixture-password-only-123';
  let calls=0;
  server=createAdminServer({port,password,store:{releases(){calls++;return read()}}});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  let res=await fetch(origin+'/api/releases');assert.equal(res.status,401);assert.equal(calls,0);
  const postHeaders={Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'};
  res=await fetch(origin+'/api/login',{method:'POST',headers:postHeaders,body:JSON.stringify({password})});
  assert.equal(res.status,200);const cookie=res.headers.get('set-cookie').split(';')[0],{csrf}=await res.json();
  res=await fetch(origin+'/api/releases',{headers:{Cookie:cookie}});assert.equal(res.status,200);assert.equal((await res.json()).active.sha,b);assert.equal(calls,1);
  res=await fetch(origin+'/api/releases',{headers:{Cookie:cookie,Origin:'https://example.invalid'}});assert.equal(res.status,403);
  res=await fetch(origin+'/api/releases',{headers:{Cookie:cookie,'X-Forwarded-For':'127.0.0.1'}});assert.equal(res.status,403);
  res=await fetch(origin+'/api/releases',{method:'POST',headers:{...postHeaders,Cookie:cookie,'X-CSRF-Token':csrf},body:'{}'});assert.equal(res.status,404);assert.equal(calls,1);
  const files=[['admin/index.html',patch.html],['admin/admin.js',patch.browser],['admin-store.js',patch.store],['admin-server.js',patch.server],['scripts/Production-Release.cjs',patch.controller],['.github/workflows/nitefall-regression.yml',patch.workflow]];
  for(const [file,fn] of files){const s=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(s),s,'Patch not installed or not repeatable: '+file)}
  const markup=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
  for(const id of ['releases','release-status','release-metrics','release-details','release-history'])assert.equal(markup.split('id="'+id+'"').length,2);
  console.log('PASS: local release journal, exact-commit CI proof, pending versus running checkout, safe bounded output, development isolation, read-only authenticated route, deployment result labels and repeatable dashboard integration.');
 }finally{
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  fs.rmSync(tmp,{recursive:true,force:true});
 }
}
main().catch(e=>{console.error(e);process.exitCode=1});
