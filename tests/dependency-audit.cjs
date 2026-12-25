'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {parseAudit,readAuditStatus,scan,runNpm}=require('../dependency-audit');
const {createAdminServer}=require('../admin-server');
const {createAdminStore}=require('../admin-store');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nitefall-audit-test-'));
function fixture(entries={}){
 const c={info:0,low:0,moderate:0,high:0,critical:0,total:0};
 for(const v of Object.values(entries)){c[v.severity]++;c.total++}
 return {auditReportVersion:2,vulnerabilities:entries,metadata:{vulnerabilities:c}};
}
const vulnerable=fixture({
  'example-dependency':{name:'example-dependency',severity:'high',isDirect:true,range:'<2.0.0',fixAvailable:{name:'example-dependency',version:'2.0.0',isSemVerMajor:true},via:[{url:'https://example.invalid/PRIVATE_RAW_ADVISORY',title:'PRIVATE_RAW_ADVISORY'}]},
  '@test/indirect':{name:'@test/indirect',severity:'low',isDirect:false,range:'<1.2.3',fixAvailable:false}
});
async function main(){
 const dir=path.join(root,'state'),project=path.join(root,'project');fs.mkdirSync(project);
 fs.writeFileSync(path.join(project,'package.json'),'{"name":"test","version":"1.0.0"}');
 fs.writeFileSync(path.join(project,'package-lock.json'),'{"name":"test","lockfileVersion":3}');
 let now=Date.now();const npmCli=path.join(root,'fake-npm.cjs');
 fs.writeFileSync(npmCli,'// fixture');
 assert.equal(readAuditStatus({dir,project,now}).status,'not-scanned');
 let parsed=parseAudit(vulnerable);assert.equal(parsed.counts.total,2);assert.equal(parsed.packages[0].severity,'high');assert.equal(parsed.packages[0].fix.major,true);
 assert.ok(!JSON.stringify(parsed).includes('PRIVATE_RAW_ADVISORY'));
 assert.throws(()=>parseAudit({error:{code:'EFAIL'}}));
 assert.throws(()=>parseAudit({...vulnerable,metadata:{vulnerabilities:{...vulnerable.metadata.vulnerabilities,total:0}}}));
 const many={};for(let i=0;i<110;i++){const name='pkg-'+i;many[name]={name,severity:i===109?'critical':'low',isDirect:false,range:'*',fixAvailable:true}}
 let limited=parseAudit(fixture(many));assert.equal(limited.packages.length,100);assert.ok(limited.truncated);assert.equal(limited.packages[0].severity,'critical');
 const opts={dir,project,npmCli,now:()=>now};
 assert.equal(await scan({...opts,run:async()=>{
   assert.equal(readAuditStatus({dir,project,now}).status,'running');return parsed;
 }}),true);
 let report=readAuditStatus({dir,project,now});assert.equal(report.status,'findings');assert.equal(report.latest.counts.high,1);assert.equal(report.latest.packages.length,2);assert.ok(!('fingerprint' in report.latest));
 assert.ok(!fs.readFileSync(path.join(dir,'status.json'),'utf8').includes('PRIVATE_RAW_ADVISORY'));
 now+=1000;assert.equal(await scan({...opts,run:async()=>{throw Object.assign(Error('PRIVATE_ERROR'),{code:'npm-failed'})}}),false);
 report=readAuditStatus({dir,project,now});assert.equal(report.status,'failed');assert.equal(report.latest.counts.total,2);assert.equal(report.attempt.error,'npm-failed');assert.ok(!JSON.stringify(report).includes('PRIVATE_ERROR'));
 now+=1000;assert.equal(await scan({...opts,run:async()=>parseAudit(fixture())}),true);
 assert.equal(readAuditStatus({dir,project,now}).status,'clear');
 assert.equal(readAuditStatus({dir,project,now:now+37*3600000}).status,'stale');
 fs.appendFileSync(path.join(project,'package-lock.json'),'\n');
 assert.equal(readAuditStatus({dir,project,now}).status,'changed');
 assert.equal(await scan({...opts,run:async()=>{fs.appendFileSync(path.join(project,'package-lock.json'),' ');return parsed}}),false);
 assert.equal(readAuditStatus({dir,project,now}).attempt.error,'lockfile-changed');
 // Exercise subprocess behavior and exact read-only args with fake npm CLI.
 fs.writeFileSync(npmCli,`const assert=require('node:assert/strict');assert.equal(process.argv[2],'audit');assert.ok(process.argv.includes('--json'));assert.ok(process.argv.includes('--package-lock-only'));assert.ok(process.argv.includes('--ignore-scripts'));assert.ok(!process.argv.includes('fix'));console.log(${JSON.stringify(JSON.stringify(vulnerable))});process.exitCode=1;`);
 assert.equal((await runNpm(npmCli,project)).counts.total,2);
 fs.writeFileSync(npmCli,"console.log(JSON.stringify({error:{code:'EFAIL',detail:'PRIVATE'}}));process.exitCode=1");
 await assert.rejects(runNpm(npmCli,project),e=>e.code==='npm-failed');
 // Existing private route; no new public endpoint. Admin store preserves existing data.
 const store=createAdminStore(null,()=>({}),()=>({rejected:12}));
 assert.equal(store.security().rejected,12);assert.ok(store.security().dependencyAudit);
 const port=34281,origin='http://127.0.0.1:'+port,password='private-test-password';
 const server=createAdminServer({port,password,store:{security:()=>({rejected:12,dependencyAudit:report})}});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
 try{
   assert.equal((await fetch(origin+'/api/security')).status,401);
   const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Nitefall-Admin':'1'},body:JSON.stringify({password})});
   assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
   const res=await fetch(origin+'/api/security',{headers:{Cookie:cookie}});assert.equal(res.status,200);assert.equal((await res.json()).dependencyAudit.latest.counts.high,1);
   assert.equal((await fetch(origin+'/api/security',{headers:{Cookie:cookie,'X-Forwarded-For':'203.0.113.1'}})).status,403);
 } finally {await new Promise(r=>server.close(r))}
 const admin=fs.readFileSync(path.join(__dirname,'../admin/admin.js'),'utf8');
 const output={},tables={};const $=id=>output[id]||(output[id]={textContent:'',children:[],replaceChildren(...a){this.children=a},append(x){this.children.push(x)}});
 const context={$,fmt:v=>v==null?'—':String(v),dt:v=>v||'—',label:v=>String(v),pill:v=>v,element:(tag,text)=>({tag,text,children:[],append(...a){this.children.push(...a)}}),table:(id,cols,rows)=>tables[id]={cols,rows},report};
 vm.runInNewContext(admin.slice(admin.indexOf('function renderDependencyAudit('),admin.indexOf('function renderSecurity('))+'\nrenderDependencyAudit(report)',context);
 assert.match(output['dependency-audit-status'].textContent,/Last scan failed/);
 assert.equal(output['dependency-audit-metrics'].children.length,6);assert.equal(tables['dependency-audit-packages'].rows.length,2);
 assert.match(tables['dependency-audit-packages'].rows[0][4],/Major change/);
 vm.runInNewContext('renderDependencyAudit({status:"not-scanned"})',context);
 assert.equal(output['dependency-audit-metrics'].children[0].children[1].text,'—');
 console.log('PASS: read-only npm subprocess, severity/fix reporting, findings exit code, failure preservation, missing/stale/changed scans, report bounds, private admin access, dashboard rendering.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
