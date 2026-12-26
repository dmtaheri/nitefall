'use strict';
const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,100));return s.replace(before,after)}
const section=`      <section id="alerts" class="view" hidden>
        <p id="alert-status" class="panel-note" role="status">Loading production alerts…</p>
        <div id="alert-metrics" class="metrics"></div>
        <section class="panel"><div class="panel-head"><h2>Active alerts</h2></div><div id="alert-active" class="table-wrap"></div><p class="panel-note">Repeated failures trigger alerts; intentional production pauses suppress service outage checks.</p></section>
        <section class="panel"><div class="panel-head"><h2>Notification history</h2></div><div id="alert-history" class="table-wrap"></div><p class="panel-note">Latest 100 local alerts. Discord delivery is confirmed by the webhook response; retries use backoff. No message content from users, secrets or IP addresses.</p></section>
      </section>
`;
const ui=`let alertTicket=0;
function renderAlerts(r){
 const root=$('alert-metrics');root.replaceChildren();
 const states={'ready':'Independent production monitor · Checks every minute','stale':'Monitor heartbeat is stale · Inspect Windows Task Scheduler','not-applicable':'Production only · Development is intentionally isolated.','not-configured':'Production alert monitor is not installed or has not sampled yet.','unavailable':'Alert status unavailable · Inspect local monitor.'};
 $('alert-status').textContent=(states[r.status]||'Alert status unavailable')+(r.paused?' · Production paused':'');
 const rows=r.history||[],active=r.active||[],count=k=>rows.filter(x=>x.delivery===k).length;
 if(['ready','stale'].includes(r.status)){
  const percent=n=>n==null?'—':n+'%';
  for(const [name,value,note] of [
   ['Monitor',r.status==='ready'?'Online':'Stale','Last sample '+dt(r.heartbeat)],
   ['Discord webhook',r.configured?'Configured':'Not configured','Private, encrypted credential'],
   ['Active alerts',String(active.length),'Current conditions'],
   ['Delivered',String(count('delivered')),'Retained history'],
   ['Pending / retrying',String(count('pending')+count('retrying')),'Delivery queue'],
   ['Failed deliveries',String(count('failed')),'Retry limit reached'],
   ['Host CPU',percent(r.usage?.cpu),'90% for three samples'],
   ['Host RAM',percent(r.usage?.ram),'90% for three samples'],
   ['Production drive',percent(r.usage?.disk),'90% for three samples']
  ]){const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card)}
 }
 table('alert-active',['Condition','Status'],active.map(a=>[a.label,pill('Active','warn')]));
 const colors={critical:'bad',warning:'warn',info:'',recovery:'good'},deliveryColors={delivered:'good',pending:'warn',retrying:'warn',failed:'bad'};
 table('alert-history',['Time','Severity','Alert','Delivery','Attempts','Delivery error','Reference'],rows.map(a=>[dt(a.time),pill(label(a.level),colors[a.level]),a.type,pill(label(a.delivery),deliveryColors[a.delivery]),a.attempts,label(a.error),idCell(a.id)]));
}
async function loadAlerts(){
 if(!csrf||activeTab!=='alerts')return;
 const ticket=++alertTicket,session=generation;
 try{const r=await api('alerts');if(ticket===alertTicket&&session===generation&&activeTab==='alerts'){renderAlerts(r);$('updated').textContent='Updated '+new Date(r.timestamp).toLocaleTimeString()}}
 catch(e){if(ticket===alertTicket&&session===generation&&activeTab==='alerts'){renderAlerts({status:'unavailable'});$('updated').textContent='Refresh failed'}}
}
`;
function html(s){s=once(s,'        <button data-tab="releases">Release Management</button>','        <button data-tab="alerts">Alerts</button>\n        <button data-tab="releases">Release Management</button>');return once(s,'      <section id="releases" class="view" hidden>',section+'      <section id="releases" class="view" hidden>')}
function browser(s){
 s=once(s," releases:['Release Management','Production versions, CI approval and deployment history'],"," alerts:['Alerts','Production conditions and Discord notification delivery'],\n releases:['Release Management','Production versions, CI approval and deployment history'],");
 s=once(s," if(tab==='releases')loadReleases();"," if(tab==='alerts')loadAlerts();\n if(tab==='releases')loadReleases();");
 s=once(s,"if(activeTab==='security'){await loadSecurity();return}","if(activeTab==='alerts'){await loadAlerts();return}if(activeTab==='security'){await loadSecurity();return}");
 return once(s,'let releaseTicket=0;',ui+'let releaseTicket=0;');
}
function store(s){s=once(s,"const {readResults}=require('./load-test-results');","const {dashboard:readAlerts}=require('./production-alerts');\nconst {readResults}=require('./load-test-results');");return once(s,'        releases(){return readReleaseManagement()},','        alerts(){return readAlerts()},\n        releases(){return readReleaseManagement()},')}
function server(s){return once(s,"            if(req.method==='GET'&&route==='/api/releases')return json(res,200,await store.releases());","            if(req.method==='GET'&&route==='/api/alerts')return json(res,200,await store.alerts());\n            if(req.method==='GET'&&route==='/api/releases')return json(res,200,await store.releases());")}
function workflow(s){return once(s,'      - name: Verify release management safety','      - name: Verify production alert safety\n        run: node integration/production-alerts-test.cjs\n      - name: Verify release management safety')}
function apply(){
 const specs=[['admin/index.html',html],['admin/admin.js',browser],['admin-store.js',store],['admin-server.js',server],['.github/workflows/nitefall-regression.yml',workflow]];
 const files=specs.map(([name,fn])=>{const p=path.join(root,name),raw=fs.readFileSync(p,'utf8');return {p,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {p,raw,next} of files)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Private production Alerts integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={html,browser,store,server,workflow};
