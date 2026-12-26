'use strict';
const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected integration anchor not found: '+before.slice(0,100));return s.replace(before,after)}
function controller(s){
 const anchor="  if(requireSecrets)require(path.join(dev,'sast-scan.js')).verifyChecks(details);";
 s=once(s,anchor,"  const dast=requireSecrets?require(path.join(dev,'dast-status.js')).verifyChecks(details,sha):null;\n"+anchor);
 // Keep the historical CI journal write/log anchor intact for earlier regression tests.
 const tail="  console.log('GitHub Actions verified: commit '+sha.slice(0,12)+', run '+id);";
 return once(s,tail,tail+"\n  if(dast)writeState(path.join(proofDir,sha+'.json'),{version:1,sha,runId:id,verifiedAt:new Date().toISOString(),dast});");
}
function store(s){
 s=once(s,"const {readDashboard:readSast}=require('./sast-scan');","const {readDashboard:readDast}=require('./dast-status');\nconst {readDashboard:readSast}=require('./sast-scan');");
 return once(s,'        sast(){return readSast()},','        dast(){return readDast()},\n        sast(){return readSast()},');
}
function server(s){return once(s,"            if(req.method==='GET'&&route==='/api/sast')return json(res,200,await store.sast());","            if(req.method==='GET'&&route==='/api/dast')return json(res,200,await store.dast());\n            if(req.method==='GET'&&route==='/api/sast')return json(res,200,await store.sast());")}
function html(s){const anchor='        <section class="panel"><div class="panel-head"><h2>Static application security testing</h2>';
 return once(s,anchor,`        <section class="panel"><div class="panel-head"><h2>Dynamic application security testing</h2></div><p id="dast-status" class="panel-note" role="status">Loading runtime security checks…</p>
          <div id="dast-metrics" class="metrics"></div><div id="dast-details" class="table-wrap"></div><div id="dast-results" class="table-wrap"></div>
          <p class="panel-note">Runtime security checks run on isolated loopback fixtures. Browser escaping and PostgreSQL input checks run in separate CI steps. Production shows verified CI step results for the serving commit, not a live scan or individual probe counts. No production traffic, credentials or payloads are recorded.</p></section>
`+anchor)}
const ui=`let dastTicket=0;
function renderDast(d){
 d=d||{status:'not-tested'};
 const labels={'passed':'All recorded checks passed','failed':'Runtime checks failed or incomplete','different-commit':'Local report is for a different commit','not-tested':'No results recorded for this commit','unavailable':'DAST results unavailable'};
 $('dast-status').textContent=(labels[d.status]||'DAST results unavailable')+(d.sha?' · Commit '+d.sha.slice(0,12):'');
 const root=$('dast-metrics');root.replaceChildren();
 const measured=Array.isArray(d.results),results=measured?d.results:[];
 const passed=results.filter(r=>r.status==='passed').length,failed=results.filter(r=>r.status==='failed').length;
 for(const [name,value,note] of [
 [d.scope==='ci'?'CI steps passed':'Local groups passed',measured?passed+' / '+results.length:'—',d.scope==='ci'?'Exact-commit workflow verification':'Synthetic loopback security checks'],
 ['Failed '+(d.scope==='ci'?'steps':'groups'),measured?fmt(failed):'—',d.status==='failed'?'Check logs; may include setup failure':'No live production scanning'],
 ['CI approval',d.scope==='ci'?'Verified':'Not recorded',d.runId?'Run '+d.runId:'Local report only']]){
  const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card);
 }
 table('dast-details',['Check','Result'],[
  [d.scope==='ci'?'CI verified at':'Last local run',dt(d.verifiedAt||d.completedAt)],
  ['Result',pill(labels[d.status]||'Unavailable',d.status==='passed'?'good':d.status==='failed'?'bad':'warn')],
  ['Scope',d.scope==='ci'?'Isolated GitHub Actions':d.scope==='local'?'Local isolated fixture':'—'],
  ['GitHub run ID',d.runId?String(d.runId):'—']
 ]);
 if(measured)table('dast-results',[d.scope==='ci'?'Required workflow step':'Runtime test group','Result'],results.map(r=>[r.name,pill(label(r.status),r.status==='passed'?'good':r.status==='failed'?'bad':'warn')]));
 else $('dast-results').replaceChildren(element('p','No recorded check results.','panel-note'));
}
async function loadDast(){
 if(!csrf||activeTab!=='security')return;
 const ticket=++dastTicket,session=generation;
 try{const r=await api('dast');if(ticket===dastTicket&&session===generation&&activeTab==='security')renderDast(r)}
 catch{if(ticket===dastTicket&&session===generation&&activeTab==='security')renderDast({status:'unavailable'})}
}
const loadSecurityWithoutDast=loadSecurity;
loadSecurity=async function(){await Promise.all([loadSecurityWithoutDast(),loadDast()])};
`;
function browser(s){if(s.includes(ui))return s;if(!s.includes('loadSecurityWithoutSast'))throw Error('Install SAST first');return s.trimEnd()+'\n'+ui}
function workflow(s){const anchor='      - name: Install pinned SAST parser';
 return once(s,anchor,`      - name: Run isolated DAST HTTP and WebSocket checks
        run: node integration/dast.cjs
      - name: Verify DAST reporting safety
        run: node integration/dast-status-test.cjs
`+anchor)}
function postgres(s){const anchor="        assert.deepEqual(await admin.ban({sessionId:b.id,reason:'test',duration:'7'}),{status:'banned'});";
 return once(s,anchor,`        // DAST companion: validate hostile-shaped inputs before SQL execution.
        const beforeBans=await count(root,'SELECT count(*) AS n FROM nitefall.bans');
        const beforeAudit=await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions');
        await assert.rejects(()=>admin.ban({sessionId:"' OR '1'='1",reason:'test',duration:'7'}),e=>e.status===400);
        await assert.rejects(()=>admin.ban({sessionId:b.id,reason:"' OR '1'='1",duration:'7'}),e=>e.status===400);
        await assert.rejects(()=>admin.review({reportId,status:"' OR '1'='1"}),e=>e.status===400);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.bans'),beforeBans);
        assert.equal(await count(root,'SELECT count(*) AS n FROM nitefall.moderation_actions'),beforeAudit);
`+anchor)}
const changes=[['scripts/Production-Release.cjs',controller],['admin-store.js',store],['admin-server.js',server],['admin/index.html',html],['admin/admin.js',browser],['.github/workflows/nitefall-regression.yml',workflow],['integration/postgres.cjs',postgres]];
function apply(dir=root){
 const ready=changes.map(([file,fn])=>{const p=path.join(dir,file);const raw=fs.readFileSync(p,'utf8');return [p,raw,fn(raw.replace(/\r\n/g,'\n'))]});
 for(const [p,raw,next] of ready)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
}
if(require.main===module){try{apply();console.log('DAST integration applied.')}catch(e){console.error(e.message);process.exitCode=1}}
module.exports={changes,apply};
