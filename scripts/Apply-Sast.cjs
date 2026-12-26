'use strict';
const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,100));return s.replace(before,after)}
function controller(s){
 s=once(s,"  if(requireSecrets)require(path.join(dev,'secret-scan.js')).verifyChecks(details);",`  if(requireSecrets)require(path.join(dev,'sast-scan.js')).verifyChecks(details);
  if(requireSecrets)require(path.join(dev,'secret-scan.js')).verifyChecks(details);`);
 return once(s,"function prepare(sha) {\n  const target=release(sha,'release'),dir=dirFor(target);",`function prepare(sha) {
  const sastProof=JSON.parse(fs.readFileSync(path.join(deployments,'CI',sha+'.json'),'utf8'));
  if(sastProof.sha!==sha||!Number.isSafeInteger(sastProof.runId)||sastProof.runId<1)throw Error('Exact-commit CI proof unavailable for SAST');
  require(path.join(dev,'sast-scan.js')).deploymentCheck({cwd:dev,sha,runId:sastProof.runId,dir:path.join(prod,'Sast')});
  const target=release(sha,'release'),dir=dirFor(target);`);
}
function store(s){
 s=once(s,"const {readDashboard:readSecretScan}=require('./secret-scan');","const {readDashboard:readSast}=require('./sast-scan');\nconst {readDashboard:readSecretScan}=require('./secret-scan');");
 return once(s,'        migrations(){return readMigrations(pool)},','        sast(){return readSast()},\n        migrations(){return readMigrations(pool)},');
}
function server(s){return once(s,"            if(req.method==='GET'&&route==='/api/migrations')return json(res,200,await store.migrations());","            if(req.method==='GET'&&route==='/api/sast')return json(res,200,await store.sast());\n            if(req.method==='GET'&&route==='/api/migrations')return json(res,200,await store.migrations());")}
const panel=`        <section class="panel"><div class="panel-head"><h2>Static application security testing</h2></div><p id="sast-status" class="panel-note" role="status">Loading code security scan…</p>
          <div id="sast-metrics" class="metrics"></div><div id="sast-details" class="table-wrap"></div><div id="sast-rules" class="table-wrap"></div>
          <p class="panel-note">Syntax-tree analysis of committed JavaScript and operational scripts. Blocking patterns and incomplete scans prevent deployment; review findings require human inspection and are not confirmed vulnerabilities. No source snippets are stored. CI approval is the locally verified run for the deployed commit.</p></section>
`;
function html(s){return once(s,'        <section class="panel"><div class="panel-head"><h2>Credential leak prevention</h2>',panel+'        <section class="panel"><div class="panel-head"><h2>Credential leak prevention</h2>')}
const ui=`let sastTicket=0;
function renderSast(data){
 const d=data||{status:'not-scanned'},r=d.report,root=$('sast-metrics');
 const labels={clear:'No matching patterns',review:'Review findings detected · No blocking patterns',blocked:'Blocking patterns detected',failed:'Scan incomplete · Deployment blocked','different-commit':'Recorded scan is for a different commit','not-scanned':'No scan recorded',unavailable:'Scan report unavailable'};
 $('sast-status').textContent=(labels[d.status]||'Scan unavailable')+(r?' · Commit '+r.sha.slice(0,12):'');
 root.replaceChildren();
 const measured=r&&r.status!=='failed';
 for(const [name,value,note] of [
 ['Blocking findings',measured?fmt(r.block):'—','Deployment-blocking rules'],
 ['Review findings',measured?fmt(r.review):'—','Requires manual inspection'],
 ['Source files checked',measured?fmt(r.checked):'—','JavaScript and operational scripts']]){
  const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card);
 }
 table('sast-details',['Check','Result'],[
  ['Last scan',dt(r?.completedAt)],['Result',r?pill(label(r.status),r.status==='clear'?'good':r.status==='review'?'warn':'bad'):'—'],
  ['Scope',r?label(r.scope):'—'],['Engine',r?.parser||'—'],['CI approval',d.ci==='verified'?pill('Verified','good'):'Not recorded'],['GitHub run ID',r?.runId?String(r.runId):'—'],['Scan issue',r?.error?label(r.error):'—']
 ]);
 const rows=(d.rules||[]).filter(x=>r?.counts?.[x.id]>0).map(x=>[x.label,x.cwe,pill(x.level,x.level==='block'?'bad':'warn'),fmt(r.counts[x.id])]);
 if(rows.length)table('sast-rules',['Rule','CWE','Policy','Findings'],rows);
 else $('sast-rules').replaceChildren(element('p',measured?'No matching patterns in the recorded scan.':'No finding breakdown available.','panel-note'));
}
async function loadSast(){
 if(!csrf||activeTab!=='security')return;
 const ticket=++sastTicket,session=generation;
 try{const r=await api('sast');if(ticket===sastTicket&&session===generation&&activeTab==='security')renderSast(r)}
 catch{if(ticket===sastTicket&&session===generation&&activeTab==='security')renderSast({status:'unavailable'})}
}
const loadSecurityWithoutSast=loadSecurity;
loadSecurity=async function(){await Promise.all([loadSecurityWithoutSast(),loadSast()])};
`;
function browser(s){return once(s,'let healthTicket=0;',ui+'let healthTicket=0;')}
function workflow(s){return once(s,'      - name: Run isolated regression and transport checks',`      - name: Install pinned SAST parser
        run: npm ci --prefix tools/sast --ignore-scripts --no-audit --no-fund
      - name: Scan application code for security risks
        run: node scripts/Scan-NitefallSast.cjs --ci
      - name: Verify SAST safety
        run: node integration/sast-test.cjs
      - name: Run isolated regression and transport checks`)}
function apply(){
 const files=[['scripts/Production-Release.cjs',controller],['admin-store.js',store],['admin-server.js',server],['admin/index.html',html],['admin/admin.js',browser],['.github/workflows/nitefall-regression.yml',workflow]];
 const edits=files.map(([name,fn])=>{const file=path.join(root,name),raw=fs.readFileSync(file,'utf8');return {file,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {file,raw,next} of edits)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(file,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Static application security testing integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={controller,store,server,html,browser,workflow};
