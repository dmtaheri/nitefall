'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
function once(s,before,after){
 if(s.includes(after))return s;
 if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,100));
 return s.replace(before,after);
}
const section=`      <section id="releases" class="view" hidden>
        <p id="release-status" class="panel-note" role="status">Loading release information…</p>
        <div id="release-metrics" class="metrics"></div>
        <section class="panel"><div class="panel-head"><h2>Release details</h2></div><div id="release-details" class="table-wrap"></div><p class="panel-note">CI approval is the last locally recorded successful verification for that exact commit, not a live GitHub status. Earlier approvals may not have been recorded.</p></section>
        <section class="panel"><div class="panel-head"><h2>Deployment and rollback history</h2></div><div id="release-history" class="table-wrap"></div><p class="panel-note">Latest 50 local journal events. Simulated failures are labeled separately. Deployment and rollback remain local terminal operations.</p></section>
      </section>
`;
const ui=`let releaseTicket=0;
function renderReleases(r){
 const root=$('release-metrics');root.replaceChildren();
 const short=r=>r?.sha?.slice(0,12)||'—';
 const status={'not-applicable':'Production only · Development is intentionally isolated.','not-configured':'No production deployment journal found.','unavailable':'Release information unavailable · Inspect the local deployment journal.','ready':'Production · Read-only local deployment journal'};
 $('release-status').textContent=status[r.status]||'Release information unavailable.';
 if(r.status==='ready'){
  const lock={'recorded':'Recorded','not-recorded':'Not recorded','unavailable':'Unavailable'};
  for(const [name,value,note] of [
   ['Active release',short(r.active),'Last confirmed healthy'],
   ['Previous release',short(r.previous),'Recorded rollback target'],
   ['Pending release',short(r.pending),r.pending?'Awaiting confirmation':'No pending candidate'],
   ['Running checkout',r.runningSha?.slice(0,12)||'Not identified','Serving release folder; not independent Git verification'],
   ['Controller lock',lock[r.controller]||'Unavailable','Recorded lock only; not a liveness check'],
   ['Active CI approval',r.active?.ci?.status==='verified'?'Verified':r.active?.ci?.status==='unavailable'?'Unavailable':'Not recorded','Last local exact-commit CI verification']
  ]){const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card)}
 }
 const details=r.status==='ready'?[['Active',r.active],['Previous',r.previous],['Pending',r.pending]].filter(([,rec])=>rec).map(([name,rec])=>[name,idCell(rec.sha),label(rec.kind),dt(rec.lastHealthy),pill(rec.ci.status==='verified'?'Verified':rec.ci.status==='unavailable'?'Unavailable':'Not recorded',rec.ci.status==='verified'?'good':'warn'),rec.ci.runId??'—',dt(rec.ci.verifiedAt)]):[];
 table('release-details',['Role','Full commit SHA','Type','Last healthy','CI approval','GitHub run ID','Verified at'],details);
 const names={'startup-pending':'Startup pending','release-healthy':'Release healthy','watchdog-startup-healthy':'Watchdog restart healthy','startup-aborted':'Startup aborted','candidate-failed':'Candidate failed','simulated-failure':'Simulated readiness failure','rollback-healthy':'Automatic rollback healthy','rollback-failed':'Rollback failed','recovered-interrupted-state':'Interrupted deployment recovered','application-unhealthy':'Application unhealthy','application-exited-after-readiness':'Application exited','deployment-preflight-failed':'Deployment preparation failed','deployment-requested':'Deployment requested','manual-rollback-requested':'Manual rollback requested'};
 const color={healthy:'good',failed:'bad',warning:'warn',pending:'warn',test:'warn'};
 const outcomes={healthy:'Healthy',failed:'Failed',warning:'Review',pending:'Pending',test:'Simulation'};
 table('release-history',['Time','Event','Commit','Result'],(r.status==='ready'?r.history:[]).map(e=>[dt(e.time),names[e.event]||'Release event',idCell(e.sha),pill(outcomes[e.result]||'Unknown',color[e.result])]));
}
async function loadReleases(){
 if(!csrf||activeTab!=='releases')return;
 const ticket=++releaseTicket,session=generation;
 try{const r=await api('releases');if(ticket===releaseTicket&&session===generation&&activeTab==='releases'){renderReleases(r);$('updated').textContent='Updated '+new Date(r.timestamp).toLocaleTimeString()}}
 catch(e){if(ticket===releaseTicket&&session===generation&&activeTab==='releases'){renderReleases({status:'unavailable'});$('updated').textContent='Refresh failed'}}
}
`;
function html(s){s=once(s,'        <button data-tab="load-tests">Load Testing</button>','        <button data-tab="releases">Release Management</button>\n        <button data-tab="load-tests">Load Testing</button>');return once(s,'      <section id="load-tests" class="view" hidden>',section+'      <section id="load-tests" class="view" hidden>')}
function browser(s){
 s=once(s," 'load-tests':['Load Testing','Local synthetic matchmaking and transport benchmarks'],"," releases:['Release Management','Production versions, CI approval and deployment history'],\n 'load-tests':['Load Testing','Local synthetic matchmaking and transport benchmarks'],");
 s=once(s," if(tab==='load-tests')loadTests();"," if(tab==='releases')loadReleases();\n if(tab==='load-tests')loadTests();");
 s=once(s,"try{if(activeTab==='load-tests')","try{if(activeTab==='releases'){await loadReleases();return}if(activeTab==='load-tests')");
 return once(s,'let loadTestTicket=0;',ui+'let loadTestTicket=0;');
}
function store(s){s=once(s,"const {readResults}=require('./load-test-results');","const {readResults}=require('./load-test-results');\nconst {readReleaseManagement}=require('./release-management');");return once(s,'        loadTests(){return readResults()},','        releases(){return readReleaseManagement()},\n        loadTests(){return readResults()},')}
function server(s){return once(s,"            if(req.method==='GET'&&route==='/api/load-tests')return json(res,200,await store.loadTests());","            if(req.method==='GET'&&route==='/api/releases')return json(res,200,await store.releases());\n            if(req.method==='GET'&&route==='/api/load-tests')return json(res,200,await store.loadTests());")}
function controller(s){
 s=once(s,"  verifyRunDetail(details,sha);console.log('GitHub Actions verified: commit '+sha.slice(0,12)+', run '+id);",`  verifyRunDetail(details,sha);
  if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid CI run identity');
  const proofDir=path.join(deployments,'CI');
  if(!fs.existsSync(proofDir))fs.mkdirSync(proofDir);
  safePath(proofDir);
  if(!fs.lstatSync(proofDir).isDirectory())throw Error('Invalid CI proof directory');
  writeState(path.join(proofDir,sha+'.json'),{version:1,sha,runId:id,verifiedAt:new Date().toISOString()});
  console.log('GitHub Actions verified: commit '+sha.slice(0,12)+', run '+id);`);
 s=once(s,`      const sha=resolveRemote(request);
      if(sha===s.active.sha)throw Error('That commit is already active. Use start or choose a newer commit.');
      checkSchema(s.active.sha,sha);
      target=prepare(sha);`,`      let sha;
      try{sha=resolveRemote(request)}catch(e){note(s,'deployment-preflight-failed',null);persist(s);throw e;}
      if(sha===s.active.sha)throw Error('That commit is already active. Use start or choose a newer commit.');
      try{checkSchema(s.active.sha,sha);target=prepare(sha)}
      catch(e){note(s,'deployment-preflight-failed',sha);persist(s);throw e;}`);
 // Keep the existing watchdog transition anchor and record the operator action separately.
 s=once(s,"  if(quitting)return;\n  await startDb();",`  if(quitting)return;
  if(action==='deploy'||action==='rollback'){note(s,action==='deploy'?'deployment-requested':'manual-rollback-requested',target.sha);persist(s);}
  await startDb();`);
 return s;
}
function workflow(s){return once(s,'      - name: Verify stale-lock recovery safety','      - name: Verify release management safety\n        run: node integration/release-management-test.cjs\n      - name: Verify stale-lock recovery safety')}
function apply(){
 const specs=[['admin/index.html',html],['admin/admin.js',browser],['admin-store.js',store],['admin-server.js',server],['scripts/Production-Release.cjs',controller],['.github/workflows/nitefall-regression.yml',workflow]];
 const files=specs.map(([name,fn])=>{const p=path.join(root,name),raw=fs.readFileSync(p,'utf8');return {p,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {p,raw,next} of files)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Private Release Management integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={html,browser,store,server,controller,workflow};
