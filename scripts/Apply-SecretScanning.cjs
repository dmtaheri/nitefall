'use strict';
const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,100));return s.replace(before,after)}
function controller(s){
 // Keep historical patch anchors intact. Legacy direct test calls to verifyCI
 // can opt out, but the only actual deploy resolver always requests the gate.
 s=once(s,'function verifyCI(sha) {','function verifyCI(sha, requireSecrets=false) {');
 s=once(s,'  // Migration-capable releases must have executed both migration checks, not merely a green workflow.',`  if(requireSecrets)require(path.join(dev,'secret-scan.js')).verifyChecks(details);
  // Migration-capable releases must have executed both migration checks, not merely a green workflow.`);
 s=once(s,'  verifyCI(sha);return sha;',`  verifyCI(sha,true);
  const proof=JSON.parse(fs.readFileSync(path.join(deployments,'CI',sha+'.json'),'utf8'));
  if(proof.sha!==sha||!Number.isSafeInteger(proof.runId)||proof.runId<1)throw Error('Exact-commit CI proof unavailable for secret scan');
  require(path.join(dev,'secret-scan.js')).deploymentCheck({cwd:dev,sha,runId:proof.runId,dir:path.join(prod,'SecretScan')});
  return sha;`);
 return s;
}
function store(s){
 s=once(s,"const { readAuditStatus } = require('./dependency-audit');","const {readDashboard:readSecretScan}=require('./secret-scan');\nconst { readAuditStatus } = require('./dependency-audit');");
 return once(s,'security(){return {...securitySnapshot(),dependencyAudit:readAuditStatus()}},','security(){return {...securitySnapshot(),dependencyAudit:readAuditStatus(),secretScan:readSecretScan()}},');
}
const panel=`        <section class="panel"><div class="panel-head"><h2>Credential leak prevention</h2></div><p id="secret-scan-status" class="panel-note" role="status">Loading secret scan results…</p>
          <div id="secret-scan-metrics" class="metrics"></div><div id="secret-scan-details" class="table-wrap"></div><div id="secret-scan-rules" class="table-wrap"></div>
          <p class="panel-note">GitHub Actions checks committed snapshots and pushed/PR commit ranges. Local pre-commit checks staged files. Production requires a successful exact-commit CI scan and repeats a local snapshot scan. No credential values, paths or snippets are stored. Pattern-based detection is not a guarantee.</p></section>
`;
function html(s){return once(s,'        <section class="panel"><div class="panel-head"><h2>Rejections by action</h2>',panel+'        <section class="panel"><div class="panel-head"><h2>Rejections by action</h2>')}
const ui=`function renderSecretScan(data){
 const d=data||{status:'not-scanned'},r=d.report;
 const names={clear:'No findings detected',findings:'Potential credential leak detected',failed:'Scan incomplete · fail closed','different-commit':'Recorded scan is for a different commit','not-scanned':'No scan recorded',unavailable:'Scan report unavailable'};
 $('secret-scan-status').textContent=(names[d.status]||'Scan unavailable')+(r?' · Commit '+r.sha.slice(0,12):'');
 const root=$('secret-scan-metrics');root.replaceChildren();
 for(const [name,value,note] of [['Secret findings',r&&r.status!=='failed'?fmt(r.total):'—','Last recorded snapshot'],['Git blobs checked',r&&r.status!=='failed'?fmt(r.objects):'—','Unique content objects'],['CI approval',d.ci==='verified'?'Verified':'Not recorded',d.ci==='verified'?'Required checks passed for this release':'Local scan only']]){
  const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card);
 }
 table('secret-scan-details',['Check','Result'],[['Last scan',dt(r?.completedAt)],['Result',r?pill(label(r.status),r.status==='clear'?'good':'bad'):'—'],['Scope',r?label(r.scope):'—'],['GitHub run ID',r?.runId?String(r.runId):'—'],['Scan issue',r?.error?label(r.error):'—']]);
 const rows=Object.entries(r?.counts||{}).filter(([,v])=>v>0).map(([k,v])=>[label(k),fmt(v)]);
 if(rows.length)table('secret-scan-rules',['Detection rule','Findings'],rows);
 else $('secret-scan-rules').replaceChildren(element('p',r?.status==='clear'?'No matches in the recorded snapshot.':'No finding breakdown available.','panel-note'));
}
`;
function browser(s){return once(s,'function renderSecurity(result){\n renderDependencyAudit(result.dependencyAudit);',ui+'function renderSecurity(result){\n renderSecretScan(result.secretScan);\n renderDependencyAudit(result.dependencyAudit);')}
function workflow(s){
 s=once(s,'          persist-credentials: false','          persist-credentials: false\n          fetch-depth: 0');
 return once(s,'      - name: Install exact locked dependencies',`      - name: Scan for committed secrets
        env:
          NITEFALL_SCAN_BASE: \${{ github.event.pull_request.base.sha || github.event.before || '' }}
        run: node scripts/Scan-NitefallSecrets.cjs --ci
      - name: Verify secret scanning safety
        run: node integration/secret-scanning-test.cjs
      - name: Install exact locked dependencies`);
}
function apply(){
 const files=[['scripts/Production-Release.cjs',controller],['admin-store.js',store],['admin/index.html',html],['admin/admin.js',browser],['.github/workflows/nitefall-regression.yml',workflow]];
 const edits=files.map(([name,fn])=>{const file=path.join(root,name),raw=fs.readFileSync(file,'utf8');return {file,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {file,raw,next} of edits)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(file,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Secret scanning integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={controller,store,html,browser,workflow};
