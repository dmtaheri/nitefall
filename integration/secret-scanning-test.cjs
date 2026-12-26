'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const S=require('../secret-scan'),patch=require('../scripts/Apply-SecretScanning.cjs'),root=path.resolve(__dirname,'..');
const sha='a'.repeat(40);
function git(repo,args,ok=true){
 const r=spawnSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'}});
 if(ok)assert.equal(r.status,0,'Fixture Git operation failed');return r;
}
const fixtures={
 'github-token':'gh'+'p_'+'aB9'.repeat(13),
 'discord-webhook':'https://discord.com/api/'+'webhooks/'+'1'.repeat(18)+'/'+'aB9'.repeat(20),
 'private-key':'-----BEGIN '+'PRIVATE KEY-----',
 'aws-access-key':'AK'+'IA'+'AB12'.repeat(4),
 'openai-key':'s'+'k-'+'aB9'.repeat(17),
 'credential-url':'postgres'+'ql://user:'+'testpass'+'123@localhost/db',
 'credential-assignment':'PG'+'PASSWORD='+'T3st'+'Only123!',
};
function main(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-secret-test-'));
 try{
  for(const [rule,v] of Object.entries(fixtures))assert.ok(S.scanText(v).some(h=>h.rule===rule),rule);
  assert.equal(S.scanText('PGPASSWORD=$pw\nPOSTGRES_PASSWORD: nitefall-ci-disposable-only').length,0);
  assert.equal(S.scanText("NITEFALL_ADMIN_PASSWORD:prod.PGPASSWORD").length,0);
  assert.ok(S.pathForbidden('secrets/.env.local'));assert.ok(S.pathForbidden('postgres-admin.env'));assert.ok(!S.pathForbidden('.env.example'));
  const repo=path.join(tmp,'repo');fs.mkdirSync(repo);git(repo,['init','-q']);git(repo,['config','user.name','Test Fixture']);git(repo,['config','user.email','test@example.invalid']);
  fs.writeFileSync(path.join(repo,'safe.txt'),'hello world\n');git(repo,['add','.']);git(repo,['commit','-qm','baseline']);
  const first=git(repo,['rev-parse','HEAD']).stdout.trim();
  assert.equal(S.scanGit({cwd:repo}).status,'clear');
  // An untracked private file is outside scanning scope.
  fs.writeFileSync(path.join(repo,'.env'),fixtures['credential-assignment']);
  assert.equal(S.scanGit({cwd:repo,mode:'staged'}).status,'clear');
  git(repo,['add','-f','.env']);
  let r=S.scanGit({cwd:repo,mode:'staged',locations:true});assert.equal(r.status,'findings');assert.ok(r.counts['credential-file']>0);assert.ok(r.counts['credential-assignment']>0);
  assert.ok(!JSON.stringify(r).includes(fixtures['credential-assignment']));
  git(repo,['reset','-q','HEAD','.env']);fs.unlinkSync(path.join(repo,'.env'));
  const f=path.join(repo,'probe.txt');fs.writeFileSync(f,fixtures['github-token']);git(repo,['add','.']);git(repo,['commit','-qm','synthetic leak']);
  fs.unlinkSync(f);git(repo,['add','-A']);git(repo,['commit','-qm','remove synthetic leak']);
  assert.equal(S.scanGit({cwd:repo}).status,'clear');
  r=S.scanGit({cwd:repo,mode:'ci',base:first});assert.equal(r.status,'findings');assert.ok(r.counts['github-token']>0);assert.ok(r.commits>=2);
  assert.ok(!JSON.stringify(r).includes(fixtures['github-token']));
  // Explicit exact-step CI proof.
  const steps=[S.STEP,S.TEST_STEP].map(name=>({name,conclusion:'success'}));
  const details={jobs:[{name:'Regression checks',conclusion:'success',steps}]};
  S.verifyChecks(details);steps[1].conclusion='skipped';assert.throws(()=>S.verifyChecks(details),/did not pass/);
  steps[1].conclusion='success';
  const clean=S.scanGit({cwd:repo,mode:'candidate'}),prod=path.join(tmp,'production','SecretScan');
  fs.mkdirSync(path.dirname(prod));S.saveReport({...clean,raw:fixtures['github-token']},{environment:'production',dir:prod,runId:42});
  let d=S.readDashboard({environment:'production',project:path.join(tmp,clean.sha),dir:prod});assert.equal(d.status,'clear');assert.equal(d.ci,'verified');assert.equal(d.report.runId,42);assert.ok(!JSON.stringify(d).includes(fixtures['github-token']));
  assert.equal(S.readDashboard({environment:'production',project:path.join(tmp,sha),dir:prod}).status,'not-scanned');
  const receipt=path.join(prod,clean.sha+'.json');fs.writeFileSync(receipt,JSON.stringify({...clean,total:999,runId:42}));assert.equal(S.readDashboard({environment:'production',project:path.join(tmp,clean.sha),dir:prod}).status,'unavailable');
  // Install the actual hook in the isolated repo and prove a real commit is blocked.
  fs.mkdirSync(path.join(repo,'scripts'));fs.mkdirSync(path.join(repo,'.githooks'));
  for(const name of ['secret-scan.js','scripts/Scan-NitefallSecrets.cjs','scripts/Install-NitefallSecretHook.cjs','.githooks/pre-commit'])fs.copyFileSync(path.join(root,name),path.join(repo,name));
  let install=spawnSync(process.execPath,[path.join(repo,'scripts','Install-NitefallSecretHook.cjs')],{cwd:repo,encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'}});
  assert.equal(install.status,0,'Fixture hook install failed');
  fs.writeFileSync(f,fixtures['discord-webhook']);git(repo,['add','-A']);
  const blocked=git(repo,['commit','-qm','must be refused'],false);assert.notEqual(blocked.status,0);assert.ok(!((blocked.stdout||'')+(blocked.stderr||'')).includes(fixtures['discord-webhook']));
  fs.unlinkSync(f);git(repo,['add','-A']);git(repo,['commit','-qm','clean change']);
  // Integration preserves old patch anchors and refuses missing/skipped CI checks.
  for(const [file,fn] of [['scripts/Production-Release.cjs',patch.controller],['admin-store.js',patch.store],['admin/index.html',patch.html],['admin/admin.js',patch.browser],['.github/workflows/nitefall-regression.yml',patch.workflow]]){
   const s=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');assert.equal(fn(s),s);
  }
  const controller=fs.readFileSync(path.join(root,'scripts','Production-Release.cjs'),'utf8');
  assert.ok(controller.includes('verifyCI(sha,true)'));assert.ok(controller.includes('deploymentCheck({cwd:dev,sha,runId:proof.runId'));
  console.log('PASS: known credential patterns, staged/untracked isolation, removed-secret commit range, real Git hook rejection, sanitized per-commit receipts, exact CI gate, dashboard and repeatable integration.');
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
try{main()}catch(e){console.error(e.message);process.exitCode=1}
