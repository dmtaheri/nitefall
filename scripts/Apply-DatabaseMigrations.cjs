'use strict';
const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,120));return s.replace(before,after)}
function controller(s){
 s=once(s,'  verifyRunDetail(details,sha);',`  // Migration-capable releases must have executed both migration checks, not merely a green workflow.
  const manifest=run('git',['cat-file','-e',sha+':db-migrations'],{allowFailure:true,quiet:true});
  if(manifest.status===0)require(path.join(dev,'database-migrations.js')).verifyMigrationChecks(details);
  else if(manifest.status!==128)throw Error('Unable to verify candidate migration manifest');
  verifyRunDetail(details,sha);`);
 s=once(s,`function checkSchema(from,to){
  const diff=run('git',['diff','--name-only','--no-renames','-z',from,to],{quiet:true}).stdout.split('\\0').filter(Boolean);
  if(schemaChanged(diff))throw Error('SQL or schema changes found; automatic code-only deployment refused. Review migrations and back up production separately.');
}`,`function checkSchema(from,to,rollback=false){
  const diff=run('git',['diff','--name-status','--no-renames','-z',from,to],{quiet:true}).stdout;
  require(path.join(dev,'database-migrations.js')).schemaDiffAllowed(diff,{rollback,schemaChanged});
}`);
 s=once(s,"  if(!['status','start','deploy','rollback','test-rollback','recover'].includes(action)||rest.length||(!['deploy','test-rollback'].includes(action)&&request))throw Error('Use status | start | deploy [main|full SHA] | rollback | test-rollback [main|full SHA] | recover');",
 `  const approveMigrations=action==='deploy'&&rest.length===1&&rest[0]==='--migrate';
  if(!['status','start','deploy','rollback','test-rollback','recover'].includes(action)||(rest.length&&!approveMigrations)||(!['deploy','test-rollback'].includes(action)&&request))throw Error('Use status | start | deploy [main|full SHA] [--migrate] | rollback | test-rollback [main|full SHA] | recover');`);
 s=once(s,'target=s.previous;verifyCheckout(dirFor(target),target.sha);checkSchema(s.active.sha,target.sha);','target=s.previous;verifyCheckout(dirFor(target),target.sha);checkSchema(s.active.sha,target.sha,true);');
 s=once(s,'  await startDb();\n  let result;',`  await startDb();
  // Only the explicitly invoked local release controller may ever access DDL credentials.
  // A normal watchdog restart launches the confirmed release with the already-applied schema.
  if(!supervised){
    try {
      const {runProductionMigrations}=require(path.join(dev,'scripts','production-db-migrations.cjs'));
      await runProductionMigrations({target,project:dirFor(target),productionRoot:prod,dataDirectory:data,secret:path.join(path.dirname(secrets),'postgres-admin.env'),action,approve:approveMigrations,run,writeState,childEnv,cancelled:()=>quitting});
    }catch(e){note(s,'deployment-preflight-failed',target.sha);persist(s);throw e;}
  }
  let result;`);
 return s;
}
const ui=`let migrationTicket=0;
function migrationPanel(){
 if($('migration-status'))return;
 const section=element('section',undefined,'panel'),head=element('div',undefined,'panel-head');
 head.append(element('h2','Database migrations'));section.append(head);
 const status=element('p','Loading migration status…','panel-note');status.id='migration-status';status.setAttribute('role','status');section.append(status);
 const summary=element('div',undefined,'metrics');summary.id='migration-metrics';section.append(summary);
 const history=element('div',undefined,'table-wrap');history.id='migration-history';section.append(history);
 const pending=element('div',undefined,'table-wrap');pending.id='migration-pending';section.append(pending);
 section.append(element('p','Applied versions are recorded in PostgreSQL. Code rollback retains compatible additive schema changes. Migration operations remain terminal-only.','panel-note'));
 $('releases').append(section);
}
function renderMigrations(r){
 migrationPanel();
 const status={'up-to-date':'Up to date','not-initialized':'Not initialized','pending':'Pending migrations','compatible-ahead':'Database ahead · Compatible additive changes retained','checksum-mismatch':'Checksum mismatch · Deployment blocked','unavailable':'Migration status unavailable','not-applicable':'Production only · Development is intentionally isolated.'};
 $('migration-status').textContent=status[r.status]||'Migration status unavailable';
 const root=$('migration-metrics');root.replaceChildren();
 const applied=r.applied||[],pending=r.pending||[],a=r.attempt;
 if(r.status!=='not-applicable'){
  const cards=[['Schema version',r.initialized?String(applied[0]?.version??0).padStart(4,'0'):'—',r.initialized?'Baseline registered':'Baseline not registered'],['Pending migrations',r.status==='unavailable'||r.status==='checksum-mismatch'?'—':String(pending.length),'For this release checkout'],['Last migration check',a?label(a.status):'Not recorded',a?dt(a.updatedAt):'No attempt recorded']];
  for(const [name,value,note] of cards){const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card)}
  if(a?.code)$('migration-status').textContent+=' · Last check: '+label(a.code);
  if(a?.sha)$('migration-status').textContent+=' · Commit '+a.sha.slice(0,12);
 }
 table('migration-history',['Version','Migration','Applied at','Commit','Checksum','Pre-migration backup'],applied.map(x=>[String(x.version).padStart(4,'0'),x.name,dt(x.appliedAt),idCell(x.releaseSha.slice(0,12)),idCell(x.checksum.slice(0,12)),x.backup]));
 table('migration-pending',['Version','Pending migration','Checksum'],pending.map(x=>[String(x.version).padStart(4,'0'),x.name,idCell(x.checksum.slice(0,12))]));
 $('migration-pending').hidden=pending.length===0;
}
async function loadMigrations(){
 if(!csrf||activeTab!=='releases')return;
 migrationPanel();const ticket=++migrationTicket,session=generation;
 try{const r=await api('migrations');if(ticket===migrationTicket&&session===generation&&activeTab==='releases')renderMigrations(r)}
 catch(e){if(ticket===migrationTicket&&session===generation&&activeTab==='releases')renderMigrations({status:'unavailable'})}
}
const loadReleaseJournal=loadReleases;
loadReleases=async function(){await Promise.all([loadReleaseJournal(),loadMigrations()])};
`;
function browser(s){return once(s,'let loadTestTicket=0;','let loadTestTicket=0;\n'+ui)}
function store(s){
 s=once(s,"const {dashboard:readAlerts}=require('./production-alerts');","const {readDashboard:readMigrations}=require('./database-migrations');\nconst {dashboard:readAlerts}=require('./production-alerts');");
 return once(s,'        alerts(){return readAlerts()},','        migrations(){return readMigrations(pool)},\n        alerts(){return readAlerts()},');
}
function server(s){return once(s,"            if(req.method==='GET'&&route==='/api/alerts')return json(res,200,await store.alerts());","            if(req.method==='GET'&&route==='/api/migrations')return json(res,200,await store.migrations());\n            if(req.method==='GET'&&route==='/api/alerts')return json(res,200,await store.alerts());")}
function workflow(s){
 s=once(s,'      - name: Verify production alert safety','      - name: Verify database migration safety\n        run: node integration/database-migrations-test.cjs\n      - name: Verify production alert safety');
 return once(s,'        run: node integration/postgres.cjs','        run: node integration/postgres.cjs\n      - name: Verify real PostgreSQL migration transactions\n        env:\n          NITEFALL_CI_DATABASE_PORT: ${{ job.services.postgres.ports[5432] }}\n          NITEFALL_CI_DATABASE_MODE: disposable-postgres\n        run: node integration/database-migrations-postgres.cjs');
}
function apply(){
 const specs=[['scripts/Production-Release.cjs',controller],['admin/admin.js',browser],['admin-store.js',store],['admin-server.js',server],['.github/workflows/nitefall-regression.yml',workflow]];
 const files=specs.map(([name,fn])=>{const p=path.join(root,name),raw=fs.readFileSync(p,'utf8');return {p,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {p,raw,next} of files)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Production database migration management integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={controller,browser,store,server,workflow};
