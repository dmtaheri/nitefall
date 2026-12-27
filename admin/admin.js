'use strict';
const $=id=>document.getElementById(id);
let csrf=null, data=null, activeTab='overview', busy=false, refreshBusy=false, generation=0;
const tabs={
 overview:['Overview','Live moderation and service activity'],
 analytics:['Analytics','Usage, matchmaking and growth'],
 schedule:['Schedule','Friday matchmaking availability and private testing'],
 connections:['Connections','WebRTC setup and recovery diagnostics'],
 security:['Security','Request limits, rejected activity and dependency scans'],
 'system-health':['System Health','Server resources, database, backups and operational events'],
 alerts:['Alerts','Production conditions and Discord notification delivery'],
 releases:['Release Management','Production versions, CI approval and deployment history'],
 'load-tests':['Load Testing','Local synthetic matchmaking and transport benchmarks'],
 reports:['Reports','Review submissions from anonymous sessions'],
 sessions:['Sessions','Inspect recent session activity'],
 bans:['Bans','Manage temporary and indefinite session restrictions'],
 activity:['Activity log','Administrator actions recorded by this dashboard']
};
const label=v=>String(v??'—').replaceAll('_',' ').replaceAll('-',' ');
const dt=v=>v?new Date(v).toLocaleString():'—';
function element(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node}
function pill(text,kind){return element('span',text,'pill '+(kind||''))}
function idCell(v){return element('code',v||'—')}
function button(text,fn,kind){const b=element('button',text,kind);b.type='button';b.addEventListener('click',fn);return b}
function controls(...buttons){const div=element('div');for(const b of buttons)if(b)div.append(b);return div}
function table(target,columns,rows){
 const root=$(target);root.replaceChildren();
 if(!rows.length){root.append(element('p','Nothing to display.','empty'));return}
 const t=element('table'),head=element('thead'),hr=element('tr'),body=element('tbody');
 columns.forEach(c=>hr.append(element('th',c)));head.append(hr);t.append(head);
 rows.forEach(row=>{const tr=element('tr');row.forEach((value,i)=>{const td=element('td');if(i===row.length-1&&value instanceof HTMLElement&&value.tagName==='DIV')td.className='actions';if(value instanceof Node)td.append(value);else td.textContent=String(value??'—');tr.append(td)});body.append(tr)});
 t.append(body);root.append(t);
}
async function api(route,body){
 const options={credentials:'same-origin',cache:'no-store'};
 if(body!==undefined)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json','X-Nitefall-Admin':'1',...(csrf?{'X-CSRF-Token':csrf}:{})},body:JSON.stringify(body)});
 const r=await fetch('/api/'+route,options);let result={};
 try{result=await r.json()}catch{}
 if(!r.ok){if(r.status===401&&route!=='login')showLogin();throw Error(result.error||'Request failed ('+r.status+').')}
 return result;
}
function notice(message='',error=false){const n=$('notice');n.hidden=!message;n.textContent=message;n.className='notice'+(error?' bad':'')}
function showLogin(){generation++;csrf=null;data=null;$('dashboard').hidden=true;$('login').hidden=false;$('password').value='';if($('ban-dialog').open)$('ban-dialog').close();}
function showDashboard(token){generation++;csrf=token;$('login').hidden=true;$('dashboard').hidden=false;notice();switchTab('overview');refresh()}
function switchTab(tab){if(!Object.hasOwn(tabs,tab))return;activeTab=tab;for(const key of Object.keys(tabs))$(key).hidden=key!==tab;
 $('page-title').textContent=tabs[tab][0];$('page-description').textContent=tabs[tab][1];
 for(const b of document.querySelectorAll('.sidebar [data-tab]'))b.classList.toggle('selected',b.dataset.tab===tab);
 if(data)render();
 if(tab==='analytics')loadAnalytics();
 if(tab==='security')loadSecurity();
 if(tab==='connections')loadConnections();
 if(tab==='schedule')loadSchedule();
 if(tab==='system-health')loadSystemHealth();
 if(tab==='alerts')loadAlerts();
 if(tab==='releases')loadReleases();
 if(tab==='load-tests')loadTests();
}
function reportStatus(status){return pill(label(status),status==='pending'?'warn':status==='actioned'?'good':'')}
function banStatus(row){return row.active?pill('Active','bad'):pill(row.lifted_at?'Lifted':'Expired','good')}
function reportRows(items,full=false){return items.map(r=>{
 const action=controls(
  r.reported_session_id?button('Ban session',()=>openBan(r.reported_session_id)):null,
  r.status!=='actioned'?button('Actioned',()=>review(r,'actioned')):null,
  r.status!=='dismissed'?button('Dismiss',()=>review(r,'dismissed')):null,
  r.status!=='pending'?button('Reopen',()=>review(r,'pending')):null);
 return full?[idCell(r.id),label(r.reason),reportStatus(r.status),idCell(r.reporter_session_id),idCell(r.reported_session_id),dt(r.created_at),action]:
 [label(r.reason),idCell(r.reported_session_id),dt(r.created_at),action];
})}
function activityRows(items){return items.map(a=>[label(a.action),idCell(a.session_id),idCell(a.report_id),label(a.reason),dt(a.created_at)])}
function render(){
 if(!data)return;const s=data.stats;
 $('online').textContent=s.onlineSessions;$('calls').textContent=s.conversations;$('waiting').textContent=s.waiting;$('pending').textContent=s.pending_reports;$('active-bans').textContent=s.active_bans;$('database').textContent=s.database==='online'?'Online':'Unavailable';$('browsers').textContent='Connected browsers: '+s.connectedBrowsers;$('nav-pending').textContent=s.pending_reports||'';
 if(activeTab==='overview'){
  table('overview-reports',['Reason','Reported session','Received','Actions'],reportRows(data.reports.filter(r=>r.status==='pending').slice(0,5)));
  table('overview-actions',['Action','Session','Report','Reason','Time'],activityRows(data.actions.slice(0,5)));
 }else if(activeTab==='reports'){
  const filter=$('report-filter').value;table('report-table',['Report ID','Reason','Status','Reporter session','Reported session','Received','Actions'],reportRows(data.reports.filter(r=>filter==='all'||r.status===filter),true));
 }else if(activeTab==='sessions'){
  const filter=$('session-search').value.trim().toLowerCase();
  table('session-table',['Session ID','State','Location source','Last seen','Expires','Actions'],data.sessions.filter(r=>r.id.toLowerCase().includes(filter)).map(r=>{
   const ban=data.bans.find(b=>b.session_id===r.id&&b.active);
   const valid=!r.revoked_at&&Date.parse(r.expires_at)>Date.now();
   return [idCell(r.id),r.online?pill('Online','good'):pill(valid?'Offline':'Expired'),({ip:'IP estimate',gps:'GPS (reported)',manual:'Manual city'})[r.locationSource]||'—',dt(r.last_seen_at),dt(r.expires_at),controls(ban?button('Lift ban',()=>lift(ban)):valid?button('Ban',()=>openBan(r.id)):null)];
  }));
 }else if(activeTab==='bans'){
  table('ban-table',['Session ID','Reason','Status','Issued','Expires','Actions'],data.bans.map(r=>[idCell(r.session_id),label(r.reason),banStatus(r),dt(r.created_at),r.expires_at?dt(r.expires_at):'Indefinite',controls(r.active?button('Lift ban',()=>lift(r)):null)]));
 }else if(activeTab==='activity'){
  table('activity-table',['Action','Session','Report','Reason','Time'],activityRows(data.actions));
  loadBetaActivity();
 }
}
async function refresh(){
 if(!csrf||refreshBusy||busy)return;const ticket=generation;refreshBusy=true;$('refresh').disabled=true;
 try{if(activeTab==='releases'){await loadReleases();return}if(activeTab==='load-tests'){await loadTests();return}if(activeTab==='system-health'){await loadSystemHealth();return}if(activeTab==='alerts'){await loadAlerts();return}if(activeTab==='security'){await loadSecurity();return}const result=await api('overview');if(ticket!==generation)return;data=result;render();if(activeTab==='analytics')loadAnalytics();if(activeTab==='security')loadSecurity();if(activeTab==='connections')loadConnections();if(activeTab==='schedule')loadSchedule();$('updated').textContent='Updated '+new Date(result.stats.timestamp).toLocaleTimeString()}
 catch(e){if(csrf){$('updated').textContent='Refresh failed · Data may be stale';notice(e.message,true)}}
 finally{refreshBusy=false;$('refresh').disabled=false}
}
function openBan(id=''){
 $('ban-session').value=id;$('ban-reason').value='rule_violation';$('ban-duration').value='7';$('ban-error').textContent='';$('ban-dialog').showModal();
}
async function mutate(route,body,success){if(busy)return;busy=true;
 try{await api(route,body);notice(success)}
 catch(e){notice(e.message,true)}
 finally{busy=false;await refresh()}
}
async function lift(row){if(!confirm('Lift the restriction for session '+row.session_id+'?'))return;await mutate('lift',{sessionId:row.session_id},'Ban lifted. The user can check status to reconnect.')}
async function review(row,status){if(!confirm('Mark report '+row.id+' as '+status+'? This does not issue a ban.'))return;await mutate('review',{reportId:row.id,status},'Report status updated.')}
let analyticsTicket=0;
const fmt=v=>v==null?'—':Number(v).toLocaleString();
function elapsed(v){if(v==null)return '—';return Number(v)<60?v+'s':Math.floor(v/60)+'m '+v%60+'s'}
function renderAnalytics(result){
 const s=result.summary,root=$('analytics-metrics');root.replaceChildren();
 const cards=[
 ['Active sessions today',fmt(s.today_sessions),'Authenticated sessions'],
 ['Active sessions · 7 days',fmt(s.weekly_sessions),'Distinct sessions, not people'],
 ['Unique sessions · selected range',fmt(s.unique_sessions),'Deduplicated within the range'],
 ['Peak online',fmt(s.peak),'Highest observed concurrent sessions'],
 ['Conversations matched',fmt(s.matches),'Server-created pairs'],
 ['Average matched wait',elapsed(s.wait_seconds),'Successful searches only'],
 ['Match success',s.success==null?'—':s.success+'%','Matched / resolved searches'],
 ['Left before matching',fmt(s.abandoned),'Cancelled or disconnected searches'],
 ['Average match duration',elapsed(s.duration_seconds),'Ended server matches only'],
 ['Friday returns',fmt(s.friday_returns),'Same session on consecutive Fridays'],
 ['Reports submitted',fmt(s.reports),'All reports · '+fmt(s.reports_per_100)+' per 100 matches on recorded dates'],
 ['Bans issued',fmt(s.bans),'Dashboard bans · '+fmt(s.bans_per_100)+' per 100 matches on recorded dates']
 ];
 for(const [name,value,note] of cards){const a=element('article');a.append(element('span',name),element('strong',value),element('small',note));root.append(a)}
 const chart=$('analytics-chart');chart.replaceChildren();
 const max=Math.max(1,...result.daily.map(r=>Number(r.visitors)||0));
 for(const r of result.daily){const row=element('div',undefined,'analytics-bar');const date=element('span',r.day.slice(5));
  const meter=element('meter');meter.min=0;meter.max=max;meter.value=r.recorded?Number(r.visitors):0;meter.setAttribute('aria-label',r.day+' active sessions');if(!r.recorded)meter.hidden=true;
  row.append(date,meter,element('strong',r.recorded?fmt(r.visitors):'—'));chart.append(row);
 }
 table('analytics-regions',['Approximate area','Searches'],result.regions.map(r=>[r.region,fmt(r.searches)]));
 table('analytics-devices',['Device','Session-days'],result.devices.map(r=>[label(r.device),fmt(r.session_days)]));
 table('analytics-daily',['Date (ET)','Active sessions','Peak online','Matches','Friday returns','Reports','Bans'],result.daily.slice().reverse().map(r=>[r.day,r.recorded?fmt(r.visitors):'—',r.recorded?fmt(r.peak_online):'—',r.recorded?fmt(r.matches):'—',r.recorded?fmt(r.friday_returns):'—',fmt(r.reports),fmt(r.bans)]));
 $('analytics-status').textContent=s.recorded_days+' of '+result.days+' days recorded · Updated '+new Date(result.timestamp).toLocaleTimeString()+' · Historical estimates may be incomplete after downtime.';
}
async function loadAnalytics(){
 if(!csrf||activeTab!=='analytics')return;
 const ticket=++analyticsTicket,session=generation,range=$('analytics-range').value;
 try{const result=await api('analytics?days='+range);if(ticket===analyticsTicket&&session===generation&&activeTab==='analytics')renderAnalytics(result)}
 catch(e){if(ticket===analyticsTicket&&session===generation)$('analytics-status').textContent='Analytics unavailable. Data may be stale. '+e.message}
}
$('analytics-range').addEventListener('change',()=>{$('analytics-status').textContent='Loading selected date range…';loadAnalytics()});
let betaActivityTicket=0;
async function loadBetaActivity(){
 const ticket=++betaActivityTicket,session=generation;
 try{
  const result=await api('schedule-activity');
  if(ticket!==betaActivityTicket||session!==generation||activeTab!=='activity')return;
  table('beta-activity-table',['Time','Event','Duration'],(result.events||[]).map(e=>[dt(e.time),label(e.event),e.minutes?e.minutes+' minutes':'—']));
  $('beta-activity-status').textContent=result.status==='ready'?'Latest 50 retained test events (14-day local log).':'Activity logging is '+label(result.status)+'. History may be incomplete.';
 }catch(e){if(ticket===betaActivityTicket&&session===generation&&activeTab==='activity')$('beta-activity-status').textContent='Test activity unavailable. '+e.message}
}
let scheduleTicket=0,scheduleBusy=false,scheduleMode='disabled';
const easternDate=value=>new Date(value).toLocaleString('en-US',{timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function renderSchedule(r){
 const root=$('schedule-metrics');root.replaceChildren();
 const cards=[
 ['Matchmaking',r.matchingOpen?'Open':'Closed',r.testUntil?'Private testing override active':'Normal Friday schedule'],
 ['Friday session',r.scheduledOpen?'Live':'Upcoming',easternDate(r.start)+' – '+easternDate(r.end)],
 [r.scheduleMode==='beta'?'Beta test window':'Testing override',r.testUntil?'Enabled':'Off',r.testUntil?'Expires '+easternDate(r.testUntil)+' · '+Math.max(0,Math.ceil((r.testUntil-r.serverNow)/60000))+' min left':'Restarts always disable override']
 ];
 for(const [name,value,note] of cards){const a=element('article');a.append(element('span',name),element('strong',value),element('small',note));root.append(a)}
 $('schedule-status').textContent='Server time: '+easternDate(r.serverNow)+' · Fridays, 8–10 PM ET'+(r.lastChangedAt?' · Last override change: '+easternDate(r.lastChangedAt):'');
 scheduleMode=r.scheduleMode||'disabled';
 const beta=scheduleMode==='beta',dev=scheduleMode==='development',active=beta?!!r.betaTestUntil:!!r.testUntil;
 $('schedule-control-title').textContent=dev?'Development test override':'Private Beta Test Window';
 $('schedule-control-note').textContent=beta?'Cloudflare Access and invitation authentication remain required. Test windows expire automatically, close test calls and reset on restart. Normal Friday sessions are unchanged. TURN usage is metered; stop the window when finished. Refresh tester pages before a new window.':dev?'Development only: enable the existing one-hour local test override. Existing conversations can finish; waiting searches end when matchmaking closes.':'Private beta testing is not configured for this environment.';
 $('schedule-duration-label').hidden=!beta;
 $('schedule-duration').disabled=scheduleBusy||!beta||active;
 $('schedule-enable').textContent=dev?'Enable 1-hour test':'Start test window';
 $('schedule-disable').textContent=dev?'Return to Friday schedule':'End test window';
 $('schedule-enable').disabled=scheduleBusy||(!beta&&!dev)||active||(beta&&r.scheduledOpen);
 $('schedule-disable').disabled=scheduleBusy||(!beta&&!dev)||!active;
}
async function loadSchedule(){
 if(!csrf||activeTab!=='schedule'||scheduleBusy)return;
 const ticket=++scheduleTicket,session=generation;
 try{const result=await api('schedule');if(ticket===scheduleTicket&&session===generation&&activeTab==='schedule')renderSchedule(result)}
 catch(e){if(ticket===scheduleTicket&&session===generation){$('schedule-status').textContent='Schedule unavailable. '+e.message;scheduleMode='disabled';$('schedule-duration').disabled=true;$('schedule-enable').disabled=true;$('schedule-disable').disabled=true}}
}
async function changeSchedule(enabled){
 if(scheduleBusy||!csrf||scheduleMode==='disabled')return;
 const beta=scheduleMode==='beta',minutes=Number($('schedule-duration').value);
 if(!confirm(enabled?(beta?'Open private beta matchmaking for '+minutes+' minutes?':'Open development matchmaking for one hour?'):(beta?'End the private beta window and active test calls?':'Return to the normal Friday schedule?')))return;
 scheduleBusy=true;++scheduleTicket;$('schedule-duration').disabled=true;$('schedule-enable').disabled=true;$('schedule-disable').disabled=true;
 try{await api('schedule',beta?(enabled?{action:'start-beta',minutes:String(minutes)}:{action:'stop-beta'}):{enabled});notice(enabled?'Private test window enabled.':'Normal Friday schedule restored.')}
 catch(e){notice(e.message,true)}
 finally{scheduleBusy=false;loadSchedule()}
}
$('schedule-enable').addEventListener('click',()=>changeSchedule(true));
$('schedule-disable').addEventListener('click',()=>changeSchedule(false));
let connectionTicket=0;
function renderConnections(r){
 $('connections-ice').textContent=r.betaRelayEnabled===true?'Private Cloudflare beta · TURN relay required · Local matching disabled while hosted beta is enabled. Check Realtime usage in Cloudflare; diagnostics do not store network addresses, SDP, media or chat content.':'Cloudflare STUN · Direct local WebRTC · No TURN relay configured. Direct connections may expose IP addresses to partners. Diagnostics do not store network addresses, SDP, media or chat content.';
 const root=$('connections-metrics');root.replaceChildren();
 const cards=[
 ['Browser attempts',fmt(r.attempts),fmt(r.matches)+' matched pairs'],
 ['Connected',fmt(r.connected),fmt(r.bothConnected)+' pairs with both browsers reporting connected'],
 ['Setup failed',fmt(r.failed),'Browser-reported initial failures'],
 ['Success rate',r.successRate==null?'—':r.successRate+'%','Among reported initial outcomes'],
 ['Average setup',r.avgSetupMs==null?'—':(r.avgSetupMs/1000).toFixed(2)+'s','Server match creation to connected report'],
 ['Ended before result',fmt(r.endedBeforeResult),'Includes skips, stops and missing reports'],
 ['Pending now',fmt(r.pending),'Awaiting first report'],
 ['Connected now',fmt(r.connectedNow),'Active browser endpoints'],
 ['Interruptions',fmt(r.interruptions),fmt(r.interruptedNow)+' interrupted now'],
 ['Recovered',fmt(r.recovered),'Returned to connected after interruption'],
 ['Lost after setup',fmt(r.lost),'Browser-reported terminal failures']
 ];
 for(const [name,value,note] of cards){const a=element('article');a.append(element('span',name),element('strong',value),element('small',note));root.append(a)}
 const names={setup:'WebRTC setup',signaling:'Signaling',timeout:'Setup timed out','ice-failed':'Connection failed','transport-lost':'Connection lost during setup',device:'Device change'};
 table('connections-failures',['Reason','Browser attempts'],Object.entries(r.failures).map(([reason,n])=>[names[reason]||label(reason),fmt(n)]));
 $('connections-status').textContent='Since server start · '+dt(r.startedAt)+' · Updated '+new Date(r.timestamp).toLocaleTimeString();
}
async function loadConnections(){
 if(!csrf||activeTab!=='connections')return;
 const ticket=++connectionTicket,session=generation;
 try{const result=await api('connections');if(ticket===connectionTicket&&session===generation&&activeTab==='connections')renderConnections(result)}
 catch(e){if(ticket===connectionTicket&&session===generation&&activeTab==='connections')$('connections-status').textContent='Connection data unavailable. Data may be stale. '+e.message}
}
let securityTicket=0;
function renderDependencyAudit(audit){
 const a=audit||{status:'not-scanned'},latest=a.latest,attempt=a.attempt,c=latest?.counts;
 const names={'not-scanned':'No scan recorded',unavailable:'Audit state unavailable',running:'Scan in progress',interrupted:'Last scan interrupted',failed:'Last scan failed',changed:'Dependencies changed; rescan needed',stale:'Scan overdue',findings:'Known vulnerabilities found',clear:'No known vulnerabilities found'};
 $('dependency-audit-status').textContent=(names[a.status]||'Unknown scan status')+(a.stale?' · Previous results may be stale':'')+(a.lockfileChanged?' · Lockfile or manifest changed':'');
 const root=$('dependency-audit-metrics');root.replaceChildren();
 for(const level of ['total','critical','high','moderate','low','info']){
  const card=element('article');card.append(element('span',level==='total'?'Affected packages':level[0].toUpperCase()+level.slice(1)),element('strong',fmt(c?.[level])),element('small',latest?'Last successful scan':'Awaiting scan'));root.append(card);
 }
 table('dependency-audit-details',['Check','Result'],[
  ['Last successful scan',dt(latest?.completedAt)],['Last attempt',dt(attempt?.startedAt)],['Result',attempt?pill(label(attempt.status),attempt.status==='success'?'good':attempt.status==='failed'?'bad':'warn'):'—'],
  ['Scan issue',attempt?.error?label(attempt.error):'—'],['Scope','Locked npm dependencies · Daily'],['Automatic fixes','Disabled']
 ]);
 function fixText(f){if(f?.status==='version')return f.name+' '+f.version+(f.major?' · Major change; review':' · Review');if(f?.status==='available')return 'Available; review npm audit';if(f?.status==='none')return 'No fix reported';return 'Review npm audit'}
 const rows=(latest?.packages||[]).map(row=>[row.name,pill(label(row.severity),['critical','high'].includes(row.severity)?'bad':row.severity==='moderate'?'warn':''),row.direct?'Direct':'Indirect',row.range||'—',fixText(row.fix)]);
 if(!rows.length){$('dependency-audit-packages').replaceChildren(element('p',latest?'No affected packages in last successful scan.':'No successful scan yet.','panel-note'))}
 else table('dependency-audit-packages',['Package','Severity','Dependency','Affected range','Suggested fix'],rows);
 if(latest?.truncated)$('dependency-audit-status').textContent+=' · Showing 100 highest-severity packages';
}
function renderSecretScan(data){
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
function renderSecurity(result){
 renderSecretScan(result.secretScan);
 renderDependencyAudit(result.dependencyAudit);
 const root=$('security-metrics');root.replaceChildren();
 const cards=[
 ['Rejected requests',fmt(result.rejected),'Observed rejected actions'],
 ['Rate-limit violations',fmt(result.limited),'Session and shared limits'],
 ['Rate-limited sessions',fmt(result.limitedSessions)+(result.limitedSessionsCapped?'+':''),'Distinct known anonymous sessions'],
 ['Oversized inputs',fmt(result.oversized),'Observed application or transport rejections'],
 ['Invalid requests',fmt(result.invalid),'Invalid input or origin'],
 ['Other rejections',fmt(result.rejected-result.limited-result.oversized-result.invalid),'Capacity or duplicate searches']
 ];
 for(const [name,value,note] of cards){const a=element('article');a.append(element('span',name),element('strong',value),element('small',note));root.append(a)}
 const names=Object.fromEntries(result.rules.map(r=>[r.action,r.label]));
 table('security-actions',['Action','Rejections'],Object.entries(result.byAction).sort((a,b)=>b[1]-a[1]).map(([action,count])=>[names[action]||label(action),fmt(count)]));
 table('security-recent',['Time','Action','Reason','Session'],result.recent.map(r=>[dt(r.timestamp),names[r.action]||label(r.action),pill(label(r.reason),r.reason==='oversized'?'bad':'warn'),idCell(r.sessionId||'Not authenticated')]));
 const duration=ms=>ms/1000+'s';
 table('security-rules',['Action','Per anonymous session','Server-wide'],result.rules.map(r=>[r.label,r.limit?r.limit+' / '+duration(r.window)+(r.minGap?' · '+r.minGap+' ms gap':''):'—',r.global?r.global+' / '+duration(r.globalWindow):'—']));
 $('security-status').textContent='Protection active · Recent 60 minute buckets · Server started '+dt(result.startedAt)+' · Updated '+new Date(result.timestamp).toLocaleTimeString();
}
async function loadSecurity(){
 if(!csrf||activeTab!=='security')return;
 const ticket=++securityTicket,session=generation;
 try{const result=await api('security');if(ticket===securityTicket&&session===generation&&activeTab==='security'){renderSecurity(result);$('updated').textContent='Updated '+new Date(result.timestamp).toLocaleTimeString()}}
 catch(e){if(ticket===securityTicket&&session===generation)$('security-status').textContent='Security data unavailable. '+e.message}
}
let sastTicket=0;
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
let healthTicket=0;
function healthBytes(n){
 if(n==null||!Number.isFinite(n))return '—';
 if(n<1024)return n+' B';
 const units=['KiB','MiB','GiB','TiB'];let value=n/1024,i=0;
 while(value>=1024&&i<units.length-1){value/=1024;i++}
 return value.toFixed(value>=10?1:2)+' '+units[i];
}
function healthUptime(n){
 if(n==null)return '—';
 const day=Math.floor(n/86400),hour=Math.floor(n/3600)%24,min=Math.floor(n/60)%60;
 return (day?day+'d ':'')+hour+'h '+min+'m';
}
function renderSystemHealth(r){
 const sys=r.system||{},db=r.database||{},backup=r.backup||{},logs=r.logs||{},live=r.live||{};
 const root=$('health-metrics');root.replaceChildren();
 const ramPct=sys.ramTotalBytes?Math.round(sys.ramUsedBytes/sys.ramTotalBytes*100):null;
 const cards=[
  ['Server uptime',healthUptime(sys.uptimeSeconds),'Node process · Started '+dt(r.startedAt)],
  ['CPU usage',sys.cpuPercent==null?'—':sys.cpuPercent+'%','Host-wide sample, all logical cores'],
  ['System RAM',ramPct==null?'—':ramPct+'%',healthBytes(sys.ramUsedBytes)+' of '+healthBytes(sys.ramTotalBytes)],
  ['Node memory',healthBytes(sys.nodeRssBytes),'Resident memory · Heap '+healthBytes(sys.nodeHeapBytes)],
  ['PostgreSQL',db.status==='online'?'Online':db.status==='checking'?'Checking…':'Unavailable',r.restrictionReady?'Restriction store ready':'Restriction store unavailable'],
  ['Database response',db.latencyMs==null?'—':db.latencyMs+' ms','Size probe, including connection wait'],
  ['Database size',healthBytes(db.sizeBytes),'Current Nitefall database, on disk'],
  ['Connected browsers',fmt(live.connectedBrowsers),fmt(live.onlineSessions)+' distinct authenticated sessions'],
  ['Active conversations',fmt(live.conversations),fmt(live.waiting)+' searching now'],
  ['Backup storage',healthBytes(backup.bytes),fmt(backup.archives)+' completed dump/checksum pairs'],
  ['Recorded errors',fmt(logs.errors),fmt(logs.warnings)+' warnings · retained log window'],
  ['Log storage',healthBytes(logs.bytes),fmt(logs.files)+' daily log files']
 ];
 for(const [name,value,note] of cards){const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));root.append(card)}
 const age=r.sampledAt?Math.max(0,Math.round((Date.parse(r.timestamp)-Date.parse(r.sampledAt))/1000)):null;
 $('health-status').textContent=age==null?'Collecting initial sample…':(age>90?'Sample may be stale · ':'')+'Sampled '+dt(r.sampledAt)+' · Every '+r.sampleIntervalSeconds+' seconds · Host CPU is an interval average';
 const statuses={ready:'Ready',stale:'Overdue',failed:'Last attempt failed',started:'Last attempt started; no result recorded',missing:'Latest successful archive missing',unknown:'No recent success recorded','not-configured':'Not found',unavailable:'Unavailable',checking:'Checking…'};
 table('health-backups',['Check','Result'],[
  ['Backup status',pill(statuses[backup.status]||'Unknown',backup.status==='ready'?'good':backup.status==='failed'||backup.status==='missing'?'bad':'warn')],
  ['Last success',dt(backup.latestSuccess)],
  ['Last attempt',dt(backup.latestAttempt)],
  ['Last failure',dt(backup.latestFailure)],
  ['Latest success file pair',backup.latestSuccess?(backup.latestFilePresent?'Present':'Not found'):'—'],
  ['14-day retention',backup.retentionEnabled?'Enabled':backup.status==='checking'?'Checking…':'Not enabled or not found'],
  ['Inventory',backup.inventoryLimited?'Limited to newest 1,000 dumps':'Completed file pairs']
 ]);
 const watch=r.watchdog||{};
 const watchNames={healthy:'Healthy',starting:'Starting',waiting:'Waiting to restart',cooldown:'Restart limit reached',paused:'Paused',stale:'Heartbeat stale',stopping:'Stopping',unresponsive:'Unresponsive','port-in-use':'Port occupied',failed:'Launch failed','not-configured':'Not configured'};
 table('health-watchdog',['Check','Result'],[
  ['Watchdog status',pill(watchNames[watch.status]||'Not configured',watch.status==='healthy'?'good':watch.status==='stale'||watch.status==='unresponsive'?'bad':'warn')],
  ['Last heartbeat',dt(watch.updatedAt)],['Last successful probe',dt(watch.lastHealthy)],
  ['Launches (last 15 min)',watch.launchesLast15Min==null?'—':fmt(watch.launchesLast15Min)+' / 3'],
  ['Consecutive failed probes',fmt(watch.failures)]
 ]);
 table('health-watchdog-events',['Time','Event'],(watch.events||[]).slice(-10).reverse().map(e=>[dt(e.time),label(e.event)]));
 const c=logs.latestCleanup;
 table('health-cleanup',['Check','Result'],[
  ['Last recorded cleanup',c?dt(c.time):'No event recorded in retention window'],
  ['Result',c?pill(c.event==='cleanup-success'?'Completed':'Deferred',c.event==='cleanup-success'?'good':'warn'):'—'],
  ['Sessions removed',c?.event==='cleanup-success'?fmt(c.sessions):'—'],
  ['Blocks removed',c?.event==='cleanup-success'?fmt(c.blocks):'—'],
  ['Deferred code',c?.event==='cleanup-deferred'?c.code:'—']
 ]);
 $('health-log-note').textContent='Storage: '+label(logs.status)+' · '+(logs.retentionDays||14)+' UTC days · 1 MiB/day cap · '+fmt(logs.suppressed)+' suppressed since Node start · Last recorded error '+dt(logs.lastError);
 table('health-events',['Time','Level','Event','Code / details'],(logs.recent||[]).map(x=>[dt(x.time),pill(label(x.level),x.level==='error'?'bad':x.level==='warn'?'warn':'good'),label(x.event),x.event==='cleanup-success'?fmt(x.sessions)+' sessions, '+fmt(x.blocks)+' blocks':x.code||'—']));
}
async function loadSystemHealth(){
 if(!csrf||activeTab!=='system-health')return;
 const ticket=++healthTicket,session=generation;
 try{const result=await api('system-health');if(ticket===healthTicket&&session===generation&&activeTab==='system-health'){renderSystemHealth(result);$('updated').textContent='Updated '+new Date(result.timestamp).toLocaleTimeString()}}
 catch(e){if(ticket===healthTicket&&session===generation&&activeTab==='system-health'){$('health-status').textContent='System health unavailable. Data may be stale. '+e.message;$('updated').textContent='Refresh failed'}}
}
let alertTicket=0;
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
let releaseTicket=0;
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
let loadTestTicket=0;
let migrationTicket=0;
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

function renderLoadTests(result){
 const latest=result.latest,stages=latest?.stages||[],last=stages.at(-1),max=stages.length?Math.max(...stages.map(s=>s.peakOnline)):null;
 const names={'not-run':'No load test recorded',running:'Test running',completed:'Workload completed',partial:'Partial result',failed:'Test failed',cancelled:'Test cancelled',interrupted:'Test interrupted',unavailable:'Results unavailable'};
 $('load-test-status').textContent=(names[result.status]||'Unknown')+(latest?' · '+label(latest.profile)+' · '+dt(latest.updatedAt):'');
 if(result.status==='running'&&latest?.progress?.elapsedMs!=null)$('load-test-status').textContent+=' · '+Math.floor(latest.progress.elapsedMs/60000)+' min '+Math.floor(latest.progress.elapsedMs/1000%60)+' s · '+fmt(latest.progress.joinAttempts)+' starts · '+fmt(latest.progress.nextActions)+' next';
 const metrics=$('load-test-metrics');metrics.replaceChildren();
 const total=k=>stages.length?stages.reduce((n,s)=>n+s[k],0):null;
 for(const [name,value,note] of [
  ['Peak concurrent clients',fmt(max),'Across latest test stages'],
  ['Successful match events',fmt(total('matchedSearches')),'Across all completed/partial stages'],
  ['Messages delivered',fmt(total('chatReceived')),'Synthetic chat events received'],
  ['Unexpected errors',fmt(total('errors')),'Plus '+fmt(total('timeouts'))+' acknowledgement timeouts'],
  ['Expected rate-limits',fmt(total('expectedRateLimited')),'Intentional burst rejections'],
  ['Latest match p95',last?.matchP95Ms==null?'—':fmt(last.matchP95Ms)+' ms','Successful match events in latest stage']
 ]){const card=element('article');card.append(element('span',name),element('strong',value),element('small',note));metrics.append(card)}
 const ms=v=>v==null?'—':fmt(v)+' ms';const ratio=(a,b)=>fmt(a)+' / '+fmt(b);
 table('load-test-stages',['Clients','Result','Duration','Connect p95','Join p95','Match p95','Chat p95','CPU','Peak RAM','Event loop p95','DB p95'],stages.map(s=>[s.users,pill(s.status==='failed'?'Failed':s.errors||s.timeouts||s.dbFailures?'Check results':'Completed',s.status==='failed'?'bad':s.errors||s.timeouts||s.dbFailures?'warn':'good'),fmt(Math.round(s.durationMs/100)/10)+' s',ms(s.connectP95Ms),ms(s.joinP95Ms),ms(s.matchP95Ms),ms(s.chatP95Ms),s.cpuPercent==null?'—':fmt(s.cpuPercent)+'%',s.peakRssMiB==null?'—':fmt(s.peakRssMiB)+' MiB',ms(s.loopP95Ms),ms(s.dbP95Ms)]));
 table('load-test-traffic',['Clients','Connected','Initial matched','Peak calls','Joins accepted','Chat ACK / sent','Chat received','Signals relayed','Next','Reconnects','Rate limits (total)','Expected limits','Errors / timeouts','DB success / failed'],stages.map(s=>[s.users,ratio(s.connected,s.users),fmt(s.initialMatched),fmt(s.peakCalls),ratio(s.joinAccepted,s.joinAttempts),ratio(s.chatAcked,s.chatAttempts),fmt(s.chatReceived),ratio(s.signalRelayed,s.signalAttempts),fmt(s.nextActions),ratio(s.reconnected,s.reconnectAttempts),fmt(s.rateLimited),fmt(s.expectedRateLimited),ratio(s.errors,s.timeouts),ratio(s.dbSamples,s.dbFailures)]));
 const scenarios=[['rapid-skip','Rapid skipping'],['friday-rush','Friday rush'],['start-stop','Repeated Start / Stop'],['refresh','Page refresh'],['disconnect','Transport disconnect'],['duplicate-tabs','Duplicate tabs'],['idle-queue','Idle queue'],['click-limits','Excessive clicks'],['endurance','Endurance']];
 const rows=scenarios.map(([key,name])=>{const r=result.byProfile?.[key]||(latest?.profile===key&&latest.status!=='running'?latest:null);return {key,name,r,s:r?.stages?.at(-1)}});
 const verdict=(r,s)=>!r?'Not run':r.status!=='completed'?label(r.status):!s||s.errors||s.timeouts||s.dbFailures||s.cleanupRemaining!==0?'Check results':'Passed';
 table('load-test-behaviors',['Scenario','Result','Last run','Clients','Start','Next','Stop','Expected limits','Errors / timeouts','Duration'],rows.map(({name,r,s})=>[name,pill(verdict(r,s),verdict(r,s)==='Passed'?'good':r?'warn':'neutral'),r?dt(r.updatedAt):'—',s?fmt(s.users):'—',s?fmt(s.joinAttempts):'—',s?fmt(s.nextActions):'—',s?fmt(s.stopActions):'—',s?fmt(s.expectedRateLimited):'—',s?ratio(s.errors,s.timeouts):'—',s?fmt(Math.round(s.durationMs/1000))+' s':'—']));
 const checks=({key,s})=>!s?'—':key==='duplicate-tabs'?ratio(s.duplicateRejected,s.duplicateAttempts)+' rejected':key==='idle-queue'?(s.idleVerified?'Stayed waiting':'Failed')+' · '+fmt(s.idleWaitMs/1000)+' s':key==='click-limits'?fmt(s.startLimitHits)+' Start limits · Next '+(s.nextLimitVerified?'verified':'not verified'):key==='refresh'?fmt(s.refreshes)+' refreshes':key==='disconnect'?fmt(s.forcedDisconnects)+' transport closes':key==='endurance'?fmt(s.refreshes)+' refreshes': '—';
 table('load-test-cleanup',['Scenario','Scenario check','Reconnects','Peer-end events','Remaining entries','RSS start','RSS end'],rows.map(o=>[o.name,checks(o),o.s?ratio(o.s.reconnected,o.s.reconnectAttempts):'—',o.s?fmt(o.s.peerEnds):'—',o.s?.cleanupRemaining==null?'—':pill(fmt(o.s.cleanupRemaining),o.s.cleanupRemaining===0?'good':'bad'),o.s?.rssStartMiB==null?'—':fmt(o.s.rssStartMiB)+' MiB',o.s?.rssEndMiB==null?'—':fmt(o.s.rssEndMiB)+' MiB']));
 table('load-test-history',['Started','Profile','Status','Stages','Peak clients'],(result.history||[]).map(r=>[dt(r.startedAt),label(r.profile),label(r.status),r.stages.length+' / '+r.requested.length,r.stages.length?fmt(Math.max(...r.stages.map(s=>s.peakOnline))):'—']));
}
async function loadTests(){
 if(!csrf||activeTab!=='load-tests')return;
 const ticket=++loadTestTicket,session=generation;
 try{const result=await api('load-tests');if(ticket===loadTestTicket&&session===generation&&activeTab==='load-tests'){renderLoadTests(result);$('updated').textContent='Updated '+new Date().toLocaleTimeString()}}
 catch(e){if(ticket===loadTestTicket&&session===generation&&activeTab==='load-tests')$('load-test-status').textContent='Load test results unavailable. '+e.message}
}
$('login-form').addEventListener('submit',async e=>{
 e.preventDefault();const submit=e.currentTarget.querySelector('button');submit.disabled=true;$('login-error').textContent='';
 try{const result=await api('login',{password:$('password').value});$('password').value='';showDashboard(result.csrf)}
 catch(error){$('login-error').textContent=error.message;$('password').value=''}
 finally{submit.disabled=false}
});
$('logout').addEventListener('click',async()=>{try{await api('logout',{});showLogin()}catch(e){if(csrf)notice(e.message,true)}});
$('refresh').addEventListener('click',()=>{notice();refresh()});
$('report-filter').addEventListener('change',render);$('session-search').addEventListener('input',render);
$('new-ban').addEventListener('click',()=>openBan());
$('cancel-ban').addEventListener('click',()=>$('ban-dialog').close());
$('ban-form').addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;busy=true;$('confirm-ban').disabled=true;$('ban-error').textContent='';
 try{await api('ban',{sessionId:$('ban-session').value.trim(),reason:$('ban-reason').value,duration:$('ban-duration').value});if($('ban-dialog').open)$('ban-dialog').close();notice('Ban issued. Active sessions are disconnected on the next enforcement cycle.')}
 catch(error){$('ban-error').textContent=error.message}
 finally{busy=false;$('confirm-ban').disabled=false;await refresh()}
});
document.addEventListener('click',e=>{const b=e.target.closest('[data-tab]');if(b)switchTab(b.dataset.tab)});
setInterval(()=>{if(csrf&&!document.hidden&&!$('ban-dialog').open)refresh()},10000);
api('session').then(r=>showDashboard(r.csrf)).catch(()=>showLogin());
let dastTicket=0;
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
