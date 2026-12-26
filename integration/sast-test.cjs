'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),{spawnSync}=require('node:child_process');
const R=require('../sast-rules'),S=require('../sast-scan'),patch=require('../scripts/Apply-Sast.cjs'),{createAdminServer}=require('../admin-server');
const root=path.resolve(__dirname,'..');
function git(cwd,args){
 const r=spawnSync('git',args,{cwd,encoding:'utf8',windowsHide:true,timeout:15000});assert.equal(r.status,0,'Fixture Git operation failed');return (r.stdout||'').trim();
}
const samples=[
 ['dynamic-code','eval(req.body.code);'],
 ['dynamic-code','new Function("return 1");'],
 ['shell-execution','const { execSync: run }=require("node:child_process");run("test");'],
 ['shell-execution','const cp=require("node:child_process");cp.spawn("git",[],{shell:true});'],
 ['raw-command-input','const {spawn}=require("child_process");spawn(req.body.command,[]);'],
 ['raw-sql-input','const q=req.query.name; db.query("SELECT * FROM users WHERE name="+q);'],
 ['raw-sql-input','db.query({text:request.body.sql});'],
 ['raw-html-input','element.innerHTML = location.hash;'],
 ['raw-html-input','element.insertAdjacentHTML("beforeend",req.body.html);'],
 ['tls-verification-disabled','const opt={rejectUnauthorized:false};'],
 ['tls-verification-disabled','process.env.NODE_TLS_REJECT_UNAUTHORIZED="0";'],
 ['raw-file-path','const fs=require("node:fs");fs.readFile(req.params.path,()=>{});'],
 ['raw-redirect','res.redirect(req.query.next);'],
 ['prototype-write','target["__proto__"]=x;'],
 ['weak-hash','const {createHash}=require("crypto");createHash("md5");'],
 ['weak-secret-randomness','const sessionToken=Math.random().toString();'],
 ['dynamic-module','require(config.modulePath);'],
 ['dynamic-html','el.innerHTML=renderTemplate(data);'],
 ['dynamic-sql','db.query(sqlFromConfig);'],
 ['cookie-http-only-disabled','const options={httpOnly:false};']
];
async function main(){
 const parser=R.loadParser();
 for(const [id,code] of samples){const f=R.analyzeSource(code,{parser,file:'fixture.js'});assert.ok(f.some(x=>x.rule===id),'Expected '+id)}
 const safe=[
 'db.query("SELECT * FROM users WHERE id=$1",[req.query.id]);',
 'const SQL="SELECT 1";db.query(SQL);',
 'el.textContent=req.body.html;',
 'el.innerHTML="<span>fixed</span>";',
 'const cp=require("node:child_process");cp.spawn("git",["status"],{shell:false});',
 'const re=/abc/;re.exec(value);',
 'const text="eval(req.body.code)"; // el.innerHTML=location.hash',
 'const {createHash}=require("crypto");createHash("sha256");',
 'navigator.permissions.query({name:"camera"});'
 ];
 for(const code of safe)assert.deepEqual(R.analyzeSource(code,{parser,file:'fixture.js'}),[]);
 assert.throws(()=>R.analyzeSource('const invalid =',{parser,file:'fixture.js'}),/parse-error/);
 assert.equal(S.scope('tests/risk.cjs'),'excluded');assert.equal(S.scope('public/js/app.js'),'source');assert.equal(S.scope('src/app.ts'),'unsupported');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-sast-test-'));let server;
 try{
  const repo=path.join(tmp,'repo');fs.mkdirSync(repo);
  git(repo,['init','-q']);git(repo,['config','user.name','SAST Fixture']);git(repo,['config','user.email','fixture@example.invalid']);
  const file=path.join(repo,'app.js');fs.writeFileSync(file,safe[0]);fs.mkdirSync(path.join(repo,'tests'));fs.writeFileSync(path.join(repo,'tests','fixture.cjs'),samples[0][1]);
  git(repo,['add','.']);git(repo,['commit','-qm','baseline']);
  let r=S.scanGit({cwd:repo,mode:'head',parser});assert.equal(r.status,'clear');assert.equal(r.checked,1);
  fs.writeFileSync(file,samples[0][1]);assert.equal(S.scanGit({cwd:repo,mode:'head',parser}).status,'clear','Working file must not be scanned as committed source');
  git(repo,['add','app.js']);r=S.scanGit({cwd:repo,mode:'staged',parser,locations:true});assert.equal(r.status,'blocked');assert.equal(r.block,1);assert.ok(!JSON.stringify(r).includes(samples[0][1]));
  fs.writeFileSync(file,samples[17][1]);git(repo,['add','app.js']);git(repo,['commit','-qm','review fixture']);
  const review=S.scanGit({cwd:repo,mode:'head',parser});assert.equal(review.status,'review');assert.equal(review.block,0);assert.equal(review.review,1);
  fs.writeFileSync(file,'const invalid =');git(repo,['add','app.js']);assert.throws(()=>S.scanGit({cwd:repo,mode:'staged',parser}),/parse-error/);
  const details={jobs:[{name:'Regression checks',conclusion:'success',steps:S.STEPS.map(name=>({name,conclusion:'success'}))}]};
  S.verifyChecks(details);details.jobs[0].steps[2].conclusion='skipped';assert.throws(()=>S.verifyChecks(details),/did not pass/);
  const dir=path.join(tmp,'production','Sast');fs.mkdirSync(path.dirname(dir));
  // Exercise the actual local deployment gate before receipt tamper checks.
  S.deploymentCheck({cwd:repo,sha:review.sha,runId:42,dir});
  git(repo,['reset','-q','HEAD','app.js']);fs.writeFileSync(file,samples[0][1]);git(repo,['add','app.js']);git(repo,['commit','-qm','blocking fixture']);
  const badSha=S.head(repo);
  assert.throws(()=>S.deploymentCheck({cwd:repo,sha:badSha,runId:43,dir}),/refused candidate: blocked/);
  assert.equal(S.readDashboard({environment:'production',project:path.join(tmp,badSha),dir}).status,'blocked');
  git(repo,['checkout','-q','--detach',review.sha]);
  const candidate={...review,scope:'candidate',raw:'NEVER-STORE-SOURCE'};
  S.saveReport(candidate,{environment:'production',dir,runId:42});
  const read=()=>S.readDashboard({environment:'production',project:path.join(tmp,review.sha),dir});
  const d=read();assert.equal(d.status,'review');assert.equal(d.ci,'verified');assert.equal(d.report.runId,42);assert.ok(!JSON.stringify(d).includes('NEVER-STORE'));
  const dev=path.join(tmp,'development','Sast');fs.mkdirSync(path.dirname(dev));S.saveReport(review,{dir:dev});
  assert.equal(S.readDashboard({environment:'development',project:repo,dir:dev}).status,'review');
  fs.writeFileSync(path.join(dir,review.sha+'.json'),JSON.stringify({...candidate,block:999,runId:42}));assert.equal(read().status,'unavailable');
  // Real authenticated local HTTP route. No database or actual prod credentials.
  const socket=net.createServer();await new Promise(ok=>socket.listen(0,'127.0.0.1',ok));const port=socket.address().port;await new Promise(ok=>socket.close(ok));
  const origin='http://127.0.0.1:'+port,password='fixture-password-only-123';
  let reads=0;server=createAdminServer({port,password,store:{sast(){reads++;return d}}});await new Promise(ok=>server.listen(port,'127.0.0.1',ok));
  let res=await fetch(origin+'/api/sast');assert.equal(res.status,401);assert.equal(reads,0);
  const headers={Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'};
  res=await fetch(origin+'/api/login',{method:'POST',headers,body:JSON.stringify({password})});assert.equal(res.status,200);
  const cookie=res.headers.get('set-cookie').split(';')[0],{csrf}=await res.json();
  res=await fetch(origin+'/api/sast',{headers:{Cookie:cookie}});assert.equal(res.status,200);assert.equal((await res.json()).status,'review');
  res=await fetch(origin+'/api/sast',{headers:{Cookie:cookie,Origin:'https://example.invalid'}});assert.equal(res.status,403);
  res=await fetch(origin+'/api/sast',{method:'POST',headers:{...headers,Cookie:cookie,'X-CSRF-Token':csrf},body:'{}'});assert.equal(res.status,404);assert.equal(reads,1);
  for(const [file,fn] of [['scripts/Production-Release.cjs',patch.controller],['admin-store.js',patch.store],['admin-server.js',patch.server],['admin/index.html',patch.html],['admin/admin.js',patch.browser],['.github/workflows/nitefall-regression.yml',patch.workflow]]){
   const source=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(source),source);
  }
  const controller=fs.readFileSync(path.join(root,'scripts','Production-Release.cjs'),'utf8');assert.ok(controller.includes("require(path.join(dev,'sast-scan.js')).verifyChecks(details)"));assert.ok(controller.includes("deploymentCheck({cwd:dev,sha,runId:sastProof.runId"));
  console.log('PASS: syntax-tree security rules, safe parameterized queries, staged/committed isolation, blocking and review distinction, parse failure, exact CI gate, sanitized receipts, authenticated read-only dashboard and repeatable integration.');
 }finally{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok))}fs.rmSync(tmp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
