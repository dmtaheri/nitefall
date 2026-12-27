const $=s=>document.querySelector(s);
const icons={pin:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',video:'<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 9 5-3v12l-5-3"/>',mic:'<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',shield:'<path d="m12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6l8-4Z"/><path d="m8 12 3 3 5-6"/>',next:'<path d="m5 5 11 7-11 7V5ZM19 5v14"/>',flag:'<path d="M5 21V3m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7h.01"/>',send:'<path d="m3 3 18 9-18 9 4-9-4-9Zm4 9h14"/>',check:'<path d="m4 12 5 5 11-11"/>',settings:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="10" cy="18" r="2" fill="currentColor"/>',user:'<circle cx="12" cy="8" r="4"/><path d="M3 21a9 9 0 0 1 18 0"/>',off:'<path d="m3 3 18 18"/>',expand:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',collapse:'<path d="M3 8h5V3m13 5h-5V3M3 16h5v5m13-5h-5v5"/>',share:'<path d="M12 16V3m-5 5 5-5 5 5M5 12v8h14v-8"/>',volume:'<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>'};
const ic=name=>'<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24">'+(icons[name]||'')+'</svg></span>';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const people=[
{id:0,name:'Guest 01',city:'Bethesda, MD',radius:5,reply:'Hey! I usually hang out at coffee shops around here.'},
{id:1,name:'Guest 02',city:'College Park, MD',radius:15,reply:'Nice! I listen to a lot of music lately.'},
{id:2,name:'Guest 03',city:'Arlington, VA',radius:10,reply:'For sure, I love trying new food spots.'},
{id:3,name:'Guest 04',city:'Rockville, MD',radius:25,reply:'That sounds fun. I like getting outside when I can.'},
{id:4,name:'Guest 05',city:'Fairfax, VA',radius:5,reply:'That is interesting, tell me more.'},
{id:5,name:'Guest 06',city:'Washington, DC',radius:50,reply:'I’m always up for finding something new to do nearby.'}];
const defaults={radius:25,adult:false,rules:false};
const GUEST_KEY='nitefall-anonymous-demo-v1';
const POLICY_ARCHIVE_V3='assets/Archived-Policy-2026-12-24.3.html';
const LEGAL_VERSION='2026-12-24.9';
let acceptedLegal=null;
function recordLegalAcceptance(){acceptedLegal={version:LEGAL_VERSION,acceptedAt:new Date().toISOString()}}
function readLocal(key,fallback){try{let x=localStorage.getItem(key);if(x===null&&key.startsWith('nitefall-')){const previous='night'+'fall-'+key.slice(9);x=localStorage.getItem(previous);if(x!==null){localStorage.setItem(key,x);try{localStorage.removeItem(previous)}catch{}}}return x===null?fallback:JSON.parse(x)}catch{return fallback}}
function writeLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
const METRIC_KEY='nitefall-product-metrics-v1';
const emptyMetrics=()=>({enabled:false,matched:0,waitTotalMs:0,fridayEvents:[],campaignMatches:{}});
function cleanMetrics(raw){
 const m=emptyMetrics(),safe=n=>Number.isSafeInteger(n)&&n>=0?n:0;if(!raw||typeof raw!=='object')return m;
 m.enabled=raw.enabled===true;m.matched=safe(raw.matched);m.waitTotalMs=safe(raw.waitTotalMs);
 m.fridayEvents=Array.isArray(raw.fridayEvents)?[...new Set(raw.fridayEvents.filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)))].sort().slice(-52):[];
 const keys=['umd-poster','gwu-poster','gmu-poster','local-partner','friend','direct'];
 for(const k of keys){const n=safe(raw.campaignMatches?.[k]);if(n)m.campaignMatches[k]=n}
 return m
}
let productMetrics=cleanMetrics(readLocal(METRIC_KEY,null)),waitMetricStart=null;
function saveMetrics(){writeLocal(METRIC_KEY,productMetrics)}
function clearProductMetrics(){productMetrics=emptyMetrics();waitMetricStart=null;saveMetrics()}
function beginMetricWait(carried=null){
 if(!productMetrics.enabled){waitMetricStart=null;return}
 waitMetricStart=Number.isFinite(carried)?carried:Date.now();
 if(eventMode){const e=fridayEvent();if(e.open){const parts=easternParts(e.start),date=String(parts.year).padStart(4,'0')+'-'+String(parts.month).padStart(2,'0')+'-'+String(parts.day).padStart(2,'0');if(!productMetrics.fridayEvents.includes(date)){productMetrics.fridayEvents.push(date);productMetrics.fridayEvents.sort();productMetrics.fridayEvents=productMetrics.fridayEvents.slice(-52);saveMetrics()}}}
}
function finishMetricWait(){
 if(!productMetrics.enabled||!Number.isFinite(waitMetricStart)){waitMetricStart=null;return}
 const ms=Math.max(0,Math.round(Date.now()-waitMetricStart));waitMetricStart=null;
 // Round to seconds. Cap unusually long samples at 24 hours, avoiding overflow.
 productMetrics.matched++;productMetrics.waitTotalMs+=Math.min(86400000,Math.round(ms/1000)*1000);
 const code=referralSource()||'direct';productMetrics.campaignMatches[code]=(productMetrics.campaignMatches[code]||0)+1;saveMetrics()
}
function metricSnapshot(){
 const n=productMetrics.matched,fridays=productMetrics.fridayEvents.length;
 return {schema:'nitefall-local-demo-metrics-v1',source:'single-browser-simulated',matched:n,waitTotalMs:productMetrics.waitTotalMs,averageMatchSeconds:n?Math.round(productMetrics.waitTotalMs/n/1000):null,distinctFridaySessions:fridays,returnFridaySessions:Math.max(0,fridays-1),campaignMatches:{...productMetrics.campaignMatches}}
}
function metricsMarkup(){
 const m=metricSnapshot(),on=productMetrics.enabled;
 return '<p class="utility-note">Optional local measurements for simulated chats. No identity, IP, GPS, chat content or phone number is recorded. Nothing is sent to Nitefall. Wait time begins after permissions and includes retries; only completed simulated matches are counted. Friday returns are distinct scheduled Friday sessions joined on this browser, not unique people.</p><div class="camera-checks">'+cameraCheckRow('Local metrics','metrics-enabled',on?'Enabled':'Off')+cameraCheckRow('Simulated matches','metrics-matches',String(m.matched))+cameraCheckRow('Average successful wait','metrics-wait',m.averageMatchSeconds===null?'No samples':m.averageMatchSeconds+' sec')+cameraCheckRow('Friday sessions joined','metrics-fridays',String(m.distinctFridaySessions))+cameraCheckRow('Return Friday sessions','metrics-returns',String(m.returnFridaySessions))+'</div><div class="utility-actions">'+btn('Back','support-back','outline')+btn(on?'Turn off measurement':'Enable local measurement','metrics-toggle')+btn('Export aggregate JSON','metrics-export','outline')+btn('Clear metrics','metrics-clear','outline')+'</div>'
}
function openMetrics(){rememberSupportReturn();openUtility('metrics','Product metrics',metricsMarkup())}
function refreshMetricsPopup(){if(dialogContext==='metrics')dialogContents('<h2 id="utility-title">Product metrics</h2>'+metricsMarkup())}
function toggleMetrics(){if(dialogContext!=='metrics')return;productMetrics.enabled=!productMetrics.enabled;waitMetricStart=null;saveMetrics();refreshMetricsPopup()}
function exportMetrics(){
 if(dialogContext!=='metrics')return;
 const url=URL.createObjectURL(new Blob([JSON.stringify(metricSnapshot(),null,2)],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download='Nitefall-Demo-Metrics.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notify('Aggregate local demo metrics prepared.')
}
const guestState=readLocal(GUEST_KEY,{})||{};
let saved=guestState;
let prefs={radius:[5,10,15,20,25,30,35,40,45,50].includes(saved.prefs?.radius)?saved.prefs.radius:25,adult:false,rules:false},blocked=Array.isArray(saved.blocked)?saved.blocked:[],approved=false,page='home',step=0,current=null,seen=[],waitTimeout=null,muted=true,camera=false,chat=[],promptIndex=0,toastTimer,dialogContext=null,editingSnapshot=null,eventMode=false,rsvp=/^\d{4}$/.test(saved.reminderLast4||'')?saved.rsvp||null:null,reminderLast4=/^\d{4}$/.test(saved.reminderLast4||'')?saved.reminderLast4:'',onboardPurpose='practice',returnPage='home',resultRecorded=false,sessionStartedAt=0,desiredCamera=false,desiredMuted=true,cameraStream=null,cameraStatus='idle',cameraMessage='',cameraRequest=0,micStream=null,micStatus='idle',micMessage='',micRequest=0,micContext=null,micSource=null,micAnalyser=null,micTimer=null,micLevel=0;

let servicePreview=null,installPrompt=null,installedHint=false,verifiedOnlineCount=null;
let gateKeepWaiting=false,pendingStartPurpose=null,queueStartedAt=null;
const mediaConsentKey='nitefall-media-access-v1';
let rememberedMediaAccess=readLocal(mediaConsentKey,false)===true,autoMediaStart=null;
let connectionPhase='idle',connectionNotice='',expandedTile='',cameraChoice='',micChoice='',cameraFacing='user',cameraSwitching=false,partnerVolume=80,deviceList=[],deviceDialogTicket=0,deviceListMessage='';
let locationAnchor=null,locationStatus="idle",locationMessage="",locationRequest=0,ipAnchor=null,ipCity="",ipStatus="idle",ipRequest=0,ipProvider="",ipAttempt="",ipFailure="",locationSource="none",manualCity="",gpsCity="",cityQuery="",locationPopupSnapshot=null,locationNextPurpose=null;
const easternClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function easternParts(ts){return Object.fromEntries(easternClock.formatToParts(new Date(ts)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]))}
function easternEpoch(y,m,d,h){let target=Date.UTC(y,m-1,d,h,0,0),guess=target;for(let i=0;i<3;i++){let p=easternParts(guess);let observed=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);guess+=target-observed;}return guess;}
// Server timestamp + elapsed monotonic browser time, resynced by Socket.IO.
let liveSchedule=null,liveScheduleAt=0;
function scheduleTick(){return typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now()}
function scheduleNow(){return liveSchedule?liveSchedule.serverNow+Math.max(0,scheduleTick()-liveScheduleAt):Date.now()}
function acceptLiveSchedule(state){
 if(!state||!Number.isFinite(state.serverNow)||!Number.isFinite(state.start)||!Number.isFinite(state.end)||
    typeof state.matchingOpen!=='boolean'||(state.matchingOpen&&!Number.isFinite(state.openUntil)))return false;
 liveSchedule=state;liveScheduleAt=scheduleTick();return true;
}
function fridayEvent(now=scheduleNow()){
 const p=easternParts(now),day=new Date(Date.UTC(p.year,p.month-1,p.day)),weekday=day.getUTCDay();
 day.setUTCDate(day.getUTCDate()+((5-weekday+7)%7));
 const fromDay=()=>easternEpoch(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate(),20);
 let start=fromDay(),end=start+7200000;
 if(now>=end){day.setUTCDate(day.getUTCDate()+7);start=fromDay();end=start+7200000;}
 return {start,end,open:now>=start&&now<end};
}
const dateFormatter=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'long',month:'long',day:'numeric'});
function eventDate(ts){return dateFormatter.format(new Date(ts))}
function eventPanelDate(ts){return eventDate(ts).replace(/^Friday, /,'')}
function countdown(ms){let t=Math.max(0,Math.ceil(ms/60000)),d=Math.floor(t/1440),h=Math.floor((t%1440)/60),m=t%60;const unit=(n,name)=>n+' '+name+(n===1?'':'s');return [...(d?[unit(d,'day')]:[]),...(d||h?[unit(h,'hour')]:[]),unit(m,'minute')].join(', ')}
function reminderEvent(now=scheduleNow()){const next=fridayEvent(now);return now<next.start-600000?next:fridayEvent(next.end+1)}
function reminderSaved(){return rsvp===reminderEvent().start&&/^\d{4}$/.test(reminderLast4)}
function onlineCountText(){return Number.isSafeInteger(verifiedOnlineCount)&&verifiedOnlineCount>=0?verifiedOnlineCount.toLocaleString('en-US')+' people nearby':'Online count unavailable · Demo'}
function eventBanner(){
 const e=fridayEvent(),reserved=reminderSaved();
 return '<section id="friday" class="studio-event" aria-label="Friday night linkup"><div class="studio-event-status" id="event-status">'+(e.open?'<span class="event-dot live"></span>Friday session open · Demo':'Friday night.')+'</div><div class="studio-event-hours">8–10 PM ET</div><div class="studio-event-date"><strong id="event-date">'+eventPanelDate(e.start)+'</strong><span aria-hidden="true">·</span><span id="event-count-label">'+(e.open?'Ends in':'Starts in')+'</span></div><div class="studio-event-count"><strong id="event-count" role="timer" aria-label="'+(e.open?'Time remaining':'Time until next session')+'">'+countdown((e.open?e.end:e.start)-scheduleNow())+'</strong></div><button id="event-cta" type="button" class="btn studio-rsvp" data-action="friday-event">'+(e.open?'Join Friday session':reserved?'View text reminder':'Text me a reminder')+'</button><span id="event-disclaimer" class="studio-event-note">'+(e.open?onlineCountText():reserved?'Demo reminder saved · No SMS sent':'10 min before · SMS demo only')+'</span></section>';
}

function refreshEvent(){
 if(localMatchMode&&page==='queue'&&!mediaReady()&&!cameraSwitching&&cameraStatus!=='requesting'&&micStatus!=='requesting'){
  closeDialog();stopCamera();stopMic();go('lobby');notify('Camera and microphone are required to search.');return
 }
 const wait=$('#queue-wait-detail');if(wait)wait.textContent=queueWaitText();
 const e=fridayEvent(),now=scheduleNow();
 const status=$('#event-status'),label=$('#event-count-label'),count=$('#event-count'),date=$('#event-date'),cta=$('#event-cta'),disclaimer=$('#event-disclaimer');
 if(status){status.hidden=false;const next=e.open?'Friday session open · Demo':'Friday night.';if(status.textContent!==next)status.innerHTML=(e.open?'<span class="event-dot live"></span>':'')+next;}
 if(label){label.hidden=false;label.textContent=e.open?'Ends in':'Starts in';}
 if(count){count.textContent=countdown((e.open?e.end:e.start)-now);count.setAttribute('aria-label',(e.open?'Time remaining: ':'Time until next session: ')+count.textContent)}
 if(date)date.textContent=eventPanelDate(e.start);
 const reserved=reminderSaved();
 if(cta)cta.textContent=e.open?'Join Friday session':reserved?'View text reminder':'Text me a reminder';
 if(disclaimer)disclaimer.textContent=e.open?onlineCountText():reserved?'Demo reminder saved · No SMS sent':'10 min before · SMS demo only';
 const rc=$('#reservation-count');if(rc)rc.textContent=countdown(reminderEvent(now).start-600000-now);const remaining=$('#event-remaining');if(remaining)remaining.textContent=e.open?'Friday session':'Friday matching closed · Current chat can continue';
 if(localMatchMode&&liveSchedule&&!matchingAllowed()&&page==='queue'){endClosedSearch();return}
 if(eventMode&&!matchingAllowed()&&['lobby','queue','none'].includes(page)){closeDialog();recordOutcome('Session ended');eventMode=false;go('home');notify('The Friday session has ended. See you next week!');}
}
function fridayAction(){const e=fridayEvent();if(e.open){beginFlow('event');return;}openReminderPopup()}
function showFriday(){eventMode=false;closeDialog();if(page!=='home')go('home');$('#friday').scrollIntoView({behavior:'smooth'});}

const save=()=>writeLocal(GUEST_KEY,{prefs:{radius:prefs.radius},blocked,rsvp,reminderLast4});
const demo=msg=>'<span class="demo">'+ic('info')+' '+msg+'</span>';
function notify(msg){clearTimeout(toastTimer);$('#toast').textContent=msg;$('#toast').classList.add('visible');toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),3500)}
function btn(label,action,kind='',icon=''){return '<button type="button" class="btn '+kind+'" data-action="'+action+'">'+(icon?ic(icon):'')+label+'</button>'}
function photo(p,cls=''){return 'photo p'+p.id+' '+cls}
function nav(){if(page==='banned')return '<header class="nav near-nav"><span class="brand">nitefall<span>.</span></span></header>';return '<header class="nav near-nav"><button class="brand" data-action="home" aria-label="Nitefall home">nitefall<span>.</span></button><button type="button" class="studio-share" data-action="share-open" aria-label="Share Nitefall">'+ic('share')+'<span>Share</span></button></header>'}
function foot(){return '<footer class="foot"><span>© 2026 Nitefall · 18+ concept prototype</span><button class="safety" data-action="privacy">Safety &amp; privacy</button><span>'+(localMatchMode?'Private local video test':'Fictional guests · No live chats')+'</span></footer>'}
function panelTool(action,icon,label){return '<button type="button" class="studio-icon-button" data-action="'+action+'" aria-label="'+label+'" title="'+label+'">'+ic(icon)+'</button>'}
function panelExpand(tile){const active=expandedTile===tile;return panelTool('expand-'+tile,active?'collapse':'expand',active?'Exit fullscreen':'Fullscreen '+(tile==='self'?'your video':'other video'))}
function selfTools(active){return '<span class="studio-label-tools"><span class="'+(active?'studio-active':'')+'">'+(active?'Camera on':'Camera off')+'</span>'+panelTool('devices-open','settings','Camera and microphone selection')+'</span>'}
function applyExpandedTile(){
 const doc=globalThis.document,body=doc.body;body?.classList.toggle('nitefall-expanded',!!expandedTile);
 const active=expandedTile?doc.querySelector(expandedTile==='self'?'.studio-you':'.studio-date-partner'):null;
 for(const el of doc.querySelectorAll?.('.near-nav,.foot,.studio-bottom,.nitefall-skip,.studio-video')||[]){el.inert=!!active&&el!==active;if(el.classList.contains('studio-video'))el.classList.toggle('studio-expanded',el===active)}
}
function toggleExpanded(tile){expandedTile=expandedTile===tile?'':tile;render();document.querySelector('[data-action="expand-'+tile+'"]')?.focus?.()}
function networkAvailable() {
    if (localMatchMode && liveSocket?.connected) {
        return true;
    }
    return globalThis.navigator?.onLine !== false;
}
function browserNetworkQuality(){
 if(!networkAvailable())return {kind:'offline',label:'Offline'};
 if(connectionPhase==='reconnecting')return {kind:'limited',label:localMatchMode?'Reconnecting':'Reconnecting (demo)'};
 const c=navigator.connection||navigator.mozConnection||navigator.webkitConnection;
 if(!c)return {kind:'unknown',label:'Online · quality unavailable'};
 const t=String(c.effectiveType||'');
 if(['slow-2g','2g','3g'].includes(t)||(Number.isFinite(c.downlink)&&c.downlink>0&&c.downlink<1)||(Number.isFinite(c.rtt)&&c.rtt>=500))return {kind:'limited',label:'Limited network estimate'};
 if(t==='4g')return {kind:'good',label:'Good network estimate'};
 return {kind:'unknown',label:'Online · quality unavailable'}
}
function networkQualityMarkup(){
 const q=browserNetworkQuality();return '<span id="network-quality-dot" class="studio-net-dot" data-quality="'+q.kind+'" role="img" aria-label="Network: '+esc(q.label)+'" title="'+esc(q.label)+' (not measured call quality)"></span>'
}
function refreshNetworkQuality(){
 const q=browserNetworkQuality(),dot=$('#network-quality-dot'),detail=$('#network-quality-detail');
 if(dot){dot.setAttribute('data-quality',q.kind);dot.setAttribute('aria-label','Network: '+q.label);dot.setAttribute('title',q.label+' (not measured call quality)')}
 if(detail)detail.textContent=q.label
}
function connectionLine(label,kind=''){return '<div class="studio-connection-note state-'+kind+'" role="status"><span class="status-dot"></span><span>'+esc(label)+'</span></div>'}
function home(){
 const active=cameraLive(),mic=micLive(),mediaActive=active||mic||cameraStatus==='requesting'||micStatus==='requesting';
 return '<main class="studio-home"><section class="studio-stage" aria-label="Video chat room"><div class="studio-video studio-partner"><div class="studio-video-label"><span>Other person</span><span>Not connected</span></div><div class="studio-center"><div class="studio-wordmark" aria-label="Nitefall">nitefall<span>.</span></div><h1 class="studio-landing-title">Meet people nearby.</h1><p class="studio-launch-details">No account needed · DMV only</p>'+eventBanner()+'</div><div class="studio-video-bottom">Friday night video chat · 18+</div></div><div class="studio-video studio-you '+(active?'studio-live':'')+'">'+(active?videoMarkup('studio-live-video'):'')+'<div class="studio-video-label"><span>You</span>'+selfTools(active)+'</div>'+(active?'':'<div class="studio-self-placeholder">'+ic('video')+'<strong>Your camera is off.</strong><span>Enable your camera and microphone.</span></div>')+'<div class="studio-media-strip">'+previewMediaButton()+'</div><div class="studio-video-bottom">Local preview only · '+(mic?'Mic on':'Mic off')+'</div></div></section><section class="studio-bottom"><div class="studio-dock" id="nitefall-controls" tabindex="-1"><div class="studio-controls"><button type="button" class="studio-control studio-start" data-action="demo-start">'+ic('video')+'<strong>Start</strong><span>Find someone</span></button><button type="button" class="studio-control studio-stop" data-action="stop-preview" '+(mediaActive?'':'disabled')+'>'+ic('close')+'<strong>Stop</strong><span>Media preview</span></button>'+roomControl('Location',locationLabel(),'home-area','pin')+'</div>'+cameraNotice()+micNotice()+'</div><section class="studio-chat" aria-label="Chat preview"><div class="studio-chat-head"><strong>Chat</strong><span>Waiting for someone</span></div><div class="studio-chat-content"><div class="studio-chat-message"><span class="studio-chat-brand">n<span>.</span></span><div><strong>Nitefall</strong><button type="button" class="text-button" data-action="safety">Community rules &amp; safety</button></div></div></div><div class="studio-chat-input"><input type="text" placeholder="Start to chat" aria-label="Chat unavailable before connecting" disabled><span>'+ic('send')+'</span></div></section></section></main>';
}


function roomCameraTile(){
 const active=cameraLive(),mic=micLive();
 return '<div class="studio-video studio-you '+(active?'studio-live':'')+'">'+(active?videoMarkup('studio-live-video'):'')+'<div class="studio-video-label"><span>You</span>'+selfTools(active)+'</div>'+(active?'':'<div class="studio-self-placeholder">'+ic('video')+'<strong>Your camera is off.</strong><span>Enable it for a live preview.</span></div>')+'<div class="studio-media-strip">'+(['lobby','none'].includes(page)?previewMediaButton():cameraButton('preview-camera')+micButton('preview-mic'))+'</div><div class="studio-video-bottom">'+(active?(current?.live?'You · Sharing in match':'You · Local live video'):'Local preview only')+' · '+(mic?'Mic on':'Mic off')+'</div></div>';
}
function roomControl(label,detail,action,icon,kind='studio-pref',disabled=false){
 return '<button type="button" class="studio-control '+kind+'" data-action="'+action+'" '+(action==='next'?'aria-keyshortcuts="Space" ':'')+(disabled?'disabled':'')+'>'+ic(icon)+'<strong>'+esc(label)+'</strong><span>'+esc(detail)+'</span></button>';
}
function roomSessionNote(){return '<span class="room-session-note">'+(eventMode?'<span id="event-remaining">'+(fridayEvent().open?'Friday session':'Friday matching closed · Current chat can continue')+'</span>':(localMatchMode?'Private test':'Practice mode'))+' · '+'Within '+prefs.radius+' miles · 18+</span>'}
function roomDock(controls,extra=''){return '<div class="studio-dock" id="nitefall-controls" tabindex="-1"><div class="studio-controls">'+controls+'</div>'+cameraNotice()+micNotice()+extra+'</div>'}
function roomChatWaiting(head,body){return '<section class="studio-chat room-details"><div class="studio-chat-head"><strong>'+esc(head)+'</strong>'+roomSessionNote()+'</div><div class="studio-chat-content">'+body+'</div><div class="studio-chat-input"><input type="text" placeholder="Chat opens when you connect" aria-label="Chat unavailable before connecting" disabled><span>'+ic('send')+'</span></div></section>'}

let demoCities=[["Adelphi, MD",39,-76.95],["Alexandria, VA",38.8,-77.05],["Annandale, VA",38.85,-77.2],["Annapolis, MD",39,-76.5],["Arlington, VA",38.9,-77.1],["Ashburn, VA",39.05,-77.5],["Baltimore, MD",39.3,-76.6],["Beltsville, MD",39.05,-76.9],["Berwyn Heights, MD",39,-76.9],["Bethesda, MD",39,-77.1],["Bladensburg, MD",38.95,-76.95],["Bowie, MD",38.95,-76.75],["Brentwood, MD",38.95,-76.95],["Burke, VA",38.8,-77.25],["Capitol Heights, MD",38.9,-76.9],["Centreville, VA",38.85,-77.45],["Chantilly, VA",38.9,-77.45],["Charlottesville, VA",38.05,-78.5],["Cheverly, MD",38.95,-76.9],["Chevy Chase, MD",39,-77.1],["Clarksburg, MD",39.25,-77.3],["Clinton, MD",38.75,-76.9],["College Park, MD",39,-76.95],["Columbia, MD",39.2,-76.85],["Crofton, MD",39,-76.7],["Damascus, MD",39.3,-77.2],["District Heights, MD",38.85,-76.9],["Dumfries, VA",38.55,-77.35],["Ellicott City, MD",39.25,-76.8],["Fair Oaks, VA",38.85,-77.35],["Fairfax, VA",38.85,-77.3],["Falls Church, VA",38.9,-77.2],["Forestville, MD",38.85,-76.85],["Fort Belvoir, VA",38.7,-77.15],["Fort Washington, MD",38.7,-77],["Frederick, MD",39.4,-77.4],["Fredericksburg, VA",38.3,-77.45],["Gaithersburg, MD",39.15,-77.2],["Germantown, MD",39.15,-77.25],["Glen Burnie, MD",39.15,-76.6],["Great Falls, VA",39,-77.3],["Greenbelt, MD",39,-76.85],["Hagerstown, MD",39.65,-77.7],["Hampton, VA",37.05,-76.35],["Harrisonburg, VA",38.45,-78.85],["Herndon, VA",38.95,-77.4],["Hyattsville, MD",38.95,-76.95],["Kensington, MD",39.05,-77.1],["Landover, MD",38.95,-76.9],["Lanham, MD",38.95,-76.85],["Largo, MD",38.9,-76.85],["Laurel, MD",39.1,-76.85],["Leesburg, VA",39.1,-77.55],["Lorton, VA",38.7,-77.25],["Lynchburg, VA",37.4,-79.15],["Manassas, VA",38.75,-77.5],["McLean, VA",38.95,-77.2],["Merrifield, VA",38.9,-77.25],["Mount Rainier, MD",38.95,-76.95],["Norfolk, VA",36.85,-76.3],["North Bethesda, MD",39.05,-77.1],["Oakton, VA",38.9,-77.3],["Olney, MD",39.15,-77.05],["Oxon Hill, MD",38.8,-77],["Portsmouth, VA",36.85,-76.3],["Potomac, MD",39,-77.2],["Reston, VA",38.95,-77.35],["Richmond, VA",37.55,-77.45],["Riverdale Park, MD",38.95,-76.95],["Roanoke, VA",37.25,-79.95],["Rockville, MD",39.1,-77.15],["Salisbury, MD",38.35,-75.6],["Severn, MD",39.15,-76.7],["Silver Spring, MD",39,-77],["Springfield, VA",38.8,-77.2],["Stafford, VA",38.4,-77.4],["Sterling, VA",39,-77.45],["Takoma Park, MD",39,-77],["Towson, MD",39.4,-76.6],["Tysons, VA",38.9,-77.25],["Upper Marlboro, MD",38.8,-76.75],["Vienna, VA",38.9,-77.25],["Virginia Beach, VA",36.85,-75.95],["Waldorf, MD",38.65,-76.9],["Washington, DC",38.9,-77.05],["Wheaton, MD",39.05,-77.05],["Winchester, VA",39.2,-78.15],["Woodbridge, VA",38.65,-77.25]];
function locationLabel(){return (locationSource==='manual'?manualCity:locationSource==='gps'?(gpsCity||'GPS'):locationSource==='ip'?(ipCity||'IP location'):ipStatus==='loading'?'Detecting…':'Choose DMV city')+' · '+prefs.radius+' mi'}
function locationTitle(){return locationSource==='manual'?manualCity:locationSource==='gps'?(gpsCity||'Device location enabled'):locationSource==='ip'?(ipCity||'Approximate IP location'):ipStatus==='loading'?'Detecting your area…':ipStatus==='outside'?'IP estimate outside DMV':'Choose a DMV city'}
function locationDetail(){
 if(locationMessage)return locationMessage;
 if(ipStatus==='loading')return (locationAnchor?'Current location is kept. ':'')+(ipAttempt==='IP.SB'&&!localMatchMode?'Trying backup IP lookup…':'Checking your approximate area by IP…');
 if(locationSource==='manual')return 'Manually selected city · approximate city center.'+(ipFailure?' IP lookup did not change your selection.':'');
 if(locationSource==='gps')return 'Device location · more accurate for matching. The city label is approximate.'+(ipFailure?' IP lookup did not change your location.':'');
 if(locationSource==='ip')return 'Approximate estimate from '+(ipProvider||'your public IP')+'. Wrong city? Search below or use GPS.';
 return ipStatus==='outside'?'IP estimate is outside the DMV. Choose your city if this is wrong.':(ipFailure||'IP lookup unavailable. Search for your city below or use GPS.')
}
function validCoordinates(lat,lon){return Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180}
function roundedLocation(lat,lon){return {lat:Math.round(lat*20)/20,lon:Math.round(lon*20)/20}}
function locationEditing(){return page==='onboard'||dialogContext==='location'}
function refreshLocationView(){if(dialogContext==='location')renderLocationPopup();else render()}
function paintLocation(){if(locationEditing()){const focused=document.activeElement?.name==='citySearch';captureForm();refreshLocationView();if(focused){const field=$('#city-search');try{field?.focus();field?.setSelectionRange(cityQuery.length,cityQuery.length)}catch{}}}else if(['home','lobby','queue','none'].includes(page))render()}
// These unauthenticated lookup endpoints are for prototype evaluation only. No GPS or manual city is sent.
const IP_PROVIDERS=[{name:'ipapi.co',url:'https://ipapi.co/json/'},{name:'IP.SB',url:'https://api.ip.sb/geoip'}];
function parseIpLocation(data){
 if(!data||typeof data!=='object'||data.error||data.success===false)throw Error('Provider returned an error');
 const country=String(data.country_code||data.country||data.country_name||'').trim().toUpperCase();
 if(!country)throw Error('Missing country');
 if(!['US','USA','UNITED STATES','UNITED STATES OF AMERICA'].includes(country))return {outside:true};
 const code=String(data.region_code||data.region||data.region_name||'').trim().toUpperCase().replace(/^US-/,'');
 const name=String(data.region||data.region_name||'').trim().toUpperCase();
 const translate={MD:'MD',MARYLAND:'MD',VA:'VA',VIRGINIA:'VA',DC:'DC','DISTRICT OF COLUMBIA':'DC','WASHINGTON DC':'DC','WASHINGTON, DC':'DC','D.C.':'DC'};
 const region=translate[code]||translate[name];
 if(!region){if(code||name)return {outside:true};throw Error('Missing state');}
 const city=String(data.city||'').trim().slice(0,60);
 const number=value=>typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
 let lat=number(data.latitude??data.lat),lon=number(data.longitude??data.lon);
 const matched=city?demoCities.find(c=>normalizeCity(c[0])===normalizeCity(city+', '+region)||(region==='DC'&&c[0]==='Washington, DC'&&['washington','washington dc','district of columbia'].includes(normalizeCity(city)))):null;
 if(!validCoordinates(lat,lon)){
  if(!matched)throw Error('Missing or invalid coordinates');
  lat=matched[1];lon=matched[2];
 }
 // The location is rounded before any application state receives it.
 const label=matched?matched[0]:city?city.replace(/,?\s+(MD|VA|DC)$/i,'')+', '+region:({MD:'Maryland',VA:'Virginia',DC:'Washington, DC'}[region]);
 return {outside:false,anchor:roundedLocation(lat,lon),city:label}
}
async function fetchIp(provider,timeoutMs=4500){
 let timer,controller;
 try{
  controller=typeof AbortController==='function'?new AbortController():null;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller?.abort();reject(Error('IP lookup timed out'))},timeoutMs)});
  const lookup=(async()=>{
   const response=await fetch(provider.url,{method:'GET',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',...(controller?{signal:controller.signal}:{})});
   if(!response.ok)throw Error('IP lookup response '+response.status);
   return parseIpLocation(await response.json())
  })();
  return await Promise.race([lookup,timeout])
 }finally{clearTimeout(timer)}
}
async function loadLocationCatalog(){
 try{
  const res=await fetch('/api/location/cities',{cache:'no-store',credentials:'same-origin'});
  if(!res.ok)return;
  const data=await res.json();
  if(Array.isArray(data.cities)&&data.cities.length>0&&data.cities.length<=200&&data.cities.every(c=>Array.isArray(c)&&c.length===3&&typeof c[0]==='string'&&validCoordinates(c[1],c[2]))&&!locationEditing()&&page!=='date'&&page!=='queue')demoCities=data.cities;
 }catch{}
}
async function detectServerIP(preferIP=false){
 if(ipStatus==='loading'||!liveSocket?.connected)return false;
 const ticket=++ipRequest,locationTicket=locationRequest;
 ipStatus='loading';ipAttempt='IP.SB';ipFailure='';if(locationSource!=='gps')locationMessage='';paintLocation();
 try{
  const result=await new Promise(resolve=>liveSocket.timeout(6500).emit('location:ip',{refresh:preferIP},(err,value)=>resolve(err?null:value)));
  if(ticket!==ipRequest)return false;
  if(result?.status==='ready'&&typeof result.city==='string'&&validCoordinates(result.anchor?.lat,result.anchor?.lon)){
   ipAnchor=roundedLocation(result.anchor.lat,result.anchor.lon);ipCity=result.city;ipProvider=result.provider==='Cloudflare'?'Cloudflare':'IP.SB';ipStatus='ready';ipFailure='';
   if(locationSource==='none'||locationSource==='ip'||(preferIP&&locationTicket===locationRequest&&locationEditing())){
    locationAnchor=ipAnchor;locationSource='ip';manualCity='';gpsCity='';locationMessage='';
   }
   return true
  }
  ipStatus=result?.status==='outside'?'outside':'error';ipAnchor=null;ipCity='';ipProvider='';
  ipFailure=result?.status==='outside'?'IP estimate is outside the supported DMV area. Choose your city or GPS if this is wrong.':result?.status==='rate-limited'?'IP lookup is temporarily limited. Try again shortly, or choose a city or GPS.':'IP lookup unavailable. Choose your city or use GPS.';
  if(locationSource==='none'||locationSource==='ip'){locationAnchor=null;locationSource='none'}
  return false;
 }finally{if(ticket===ipRequest){ipAttempt='';paintLocation()}}
}
async function detectIP(preferIP=false){
 if(localMatchMode)return detectServerIP(preferIP);
 if(ipStatus==='loading')return;
 const ticket=++ipRequest,locationTicket=locationRequest;
 ipStatus='loading';ipAttempt=IP_PROVIDERS[0].name;ipFailure='';if(locationSource!=='gps')locationMessage='';paintLocation();
 try{
  for(const provider of IP_PROVIDERS){
   if(ticket!==ipRequest)return;
   if(ipAttempt!==provider.name){ipAttempt=provider.name;paintLocation()}
   let result;
   try{result=await fetchIp(provider)}catch{continue}
   if(ticket!==ipRequest)return;
   if(result.outside){
    ipStatus='outside';ipAnchor=null;ipCity='';ipProvider=provider.name;
    ipFailure='IP estimate is outside the DMV. Choose your city or GPS if this is wrong.';
    if(locationSource==='none'||locationSource==='ip'){locationAnchor=null;locationSource='none'}
    return
   }
   ipAnchor=result.anchor;ipCity=result.city;ipProvider=provider.name;ipStatus='ready';ipFailure='';
   if(locationSource==='none'||locationSource==='ip'||(preferIP&&locationTicket===locationRequest&&locationEditing())){
    locationAnchor=ipAnchor;locationSource='ip';manualCity='';gpsCity='';locationMessage=''
   }
   return
  }
  if(ticket!==ipRequest)return;
  ipStatus='error';ipProvider='';ipAnchor=null;ipCity='';
  ipFailure='IP lookup unavailable. Browser previews, network blocking, VPNs or provider limits can interfere. Search for your city or use GPS.';
  if(locationSource==='none'||locationSource==='ip'){locationAnchor=null;locationSource='none'}
 }finally{if(ticket===ipRequest){ipAttempt='';paintLocation()}}
}

// IP is the default estimate. An explicit GPS or manual choice always takes priority.
function defaultIP(){
 if(localMatchMode&&!liveSocket?.connected)return;
 if(locationSource!=='none'||locationStatus==='requesting')return;
 if(ipStatus==='ready'&&ipAnchor){
  locationAnchor=ipAnchor;locationSource='ip';manualCity='';gpsCity='';locationMessage='';paintLocation();return
 }
 if(ipStatus==='idle'&&networkAvailable())return detectIP(false);
}
function useIP(){
 if(!locationEditing()||ipStatus==='loading'||locationStatus==='requesting')return;
 captureForm();locationRequest++;locationStatus='idle';locationMessage='';ipFailure='';
 if(ipAnchor){cityQuery='';manualCity='';gpsCity='';locationAnchor=ipAnchor;locationSource='ip';refreshLocationView();return}
 // Do not erase a selected city/GPS position while trying another lookup.
 cityQuery='';refreshLocationView();detectIP(true)
}
function normalizeCity(value){return String(value).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,' ').trim()}
function cityMatches(query){
 const q=normalizeCity(query);if(!q)return ['College Park, MD','Washington, DC','Bethesda, MD','Arlington, VA','Silver Spring, MD'].map(name=>demoCities.findIndex(c=>c[0]===name));
 const aliases={MD:'maryland',VA:'virginia',DC:'district of columbia washington dc'};
 const words=q.split(' ');
 return demoCities.map((c,i)=>({c,i,n:normalizeCity(c[0]+' '+aliases[c[0].slice(-2)])})).filter(x=>words.every(w=>x.n.split(' ').some(v=>v.startsWith(w)))).sort((a,b)=>Number(!normalizeCity(a.c[0]).startsWith(q))-Number(!normalizeCity(b.c[0]).startsWith(q))||a.c[0].localeCompare(b.c[0])).slice(0,8).map(x=>x.i)
}
function cityResults(query){
 const matches=cityMatches(query);
 return matches.length?matches.map(i=>'<button type="button" class="city-result" data-action="city:'+i+'">'+esc(demoCities[i][0])+'</button>').join(''):'<p class="small-muted city-no-results">No supported DMV city matches. Try a nearby city in DC, Maryland or Virginia.</p>';
}
function applyCity(index){
 if(!locationEditing())return false;
 const chosen=Number.isInteger(index)?demoCities[index]:null;if(!chosen)return false;
 captureForm();manualCity=chosen[0];gpsCity='';cityQuery='';locationRequest++;locationStatus='idle';locationMessage='';locationSource='manual';locationAnchor=roundedLocation(chosen[1],chosen[2]);refreshLocationView();return true;
}
function milesBetween(lat,lon,a,b){
 const r=Math.PI/180,dlat=(a-lat)*r,dlon=(b-lon)*r,x=Math.sin(dlat/2)**2+Math.cos(lat*r)*Math.cos(a*r)*Math.sin(dlon/2)**2;
 return 2*3958.8*Math.asin(Math.sqrt(Math.min(1,x)))
}
// Resolve the approximate display name locally. Keep coordinates rounded for matching.
function nearestGpsCity(lat,lon){
 if(!validCoordinates(lat,lon))return null;
 let closest=null,nearest=Infinity;
 for(const city of demoCities){
  const miles=milesBetween(lat,lon,city[1],city[2]);
  if(miles<nearest){closest=city;nearest=miles}
 }
 return nearest<=12?closest:null
}
function gpsNearCity(lat,lon){return Boolean(nearestGpsCity(lat,lon))}
function requestLocation(){
 if(!locationEditing()||locationStatus==='requesting')return;
 captureForm();locationStatus='requesting';locationMessage='Waiting for your browser’s location permission…';const ticket=++locationRequest;refreshLocationView();
 const fail=message=>{if(ticket!==locationRequest)return;locationStatus='error';locationMessage=message+' '+(locationAnchor?'Your existing location is still active.':'Choose a supported DMV city or retry IP.');paintLocation()};
 if(!navigator.geolocation){fail('Device location is unavailable in this browser.');return}
 try{navigator.geolocation.getCurrentPosition(position=>{
  if(ticket!==locationRequest||!locationEditing())return;
  const lat=position.coords.latitude,lon=position.coords.longitude;
  if(!validCoordinates(lat,lon)){fail('Location could not be determined.');return}
  const nearby=nearestGpsCity(lat,lon);if(!nearby){fail('GPS is not close to a supported DMV city.');return}
  captureForm();cityQuery='';manualCity='';gpsCity=nearby[0];locationAnchor=roundedLocation(lat,lon);locationSource='gps';locationStatus='ready';locationMessage='';refreshLocationView();
 },error=>fail(error.code===1?'GPS permission was denied.':error.code===3?'Device location request timed out.':'Unable to determine device location.'),{enableHighAccuracy:true,timeout:12000,maximumAge:0})}catch{fail('Device location is blocked; open Nitefall directly over HTTPS to try GPS.')}
}
// Frontend-only demonstration: fictional guests use fixed city centers and independent search radii.
function demoGuestLocation(guest){
 const city=demoCities.find(c=>c[0]===guest.city);
 return city?roundedLocation(city[1],city[2]):null
}
function demoDistance(guest){
 const other=demoGuestLocation(guest);
 return locationAnchor&&other?milesBetween(locationAnchor.lat,locationAnchor.lon,other.lat,other.lon):Infinity
}
function allowedRadius(value){return Number.isInteger(value)&&value>=5&&value<=50&&value%5===0}
function mutualRadiusMatch(distance,radiusA,radiusB){
 return Number.isFinite(distance)&&distance>=0&&allowedRadius(radiusA)&&allowedRadius(radiusB)&&distance<=Math.min(radiusA,radiusB)+1e-6
}
function distanceBand(distance){
 if(!Number.isFinite(distance)||distance<0)return 'Distance unavailable';
 if(distance<=5)return 'Within 5 miles';
 if(distance<=10)return '5–10 miles';
 if(distance<=15)return '10–15 miles';
 if(distance<=25)return '15–25 miles';
 if(distance<=50)return '25–50 miles';
 return 'Over 50 miles'
}

function pool(){
 if(!locationAnchor||!validCoordinates(locationAnchor.lat,locationAnchor.lon)||!allowedRadius(prefs.radius))return [];
 return demoTransport.eligible(people,new Set([...blocked,...seen]),guest=>mutualRadiusMatch(demoDistance(guest),prefs.radius,guest.radius))
}
function beginFlow(purpose,from=page){
 if(localMatchMode&&liveBanNotice&&['event','practice'].includes(purpose)){openLiveBan();return}
 if(page==='service')return;
 if(localMatchMode&&['event','practice'].includes(purpose)&&!matchingAllowed()){endClosedSearch();return}
 closeDialog();onboardPurpose=purpose;returnPage=['home','reservation','lobby'].includes(from)?from:['queue','none'].includes(from)?'lobby':'home';
 if(purpose==='edit'){openLocationPopup();return}
 if(!locationAnchor){openLocationPopup(purpose);return}
 if(!approved){openAgePopup();return}
 completeFlow()
}
function completeFlow(setupOnly=false){
 const purpose=onboardPurpose;editingSnapshot=null;approved=true;save();
 if(purpose==='edit'){go(returnPage);notify('Location and distance saved.');return}
 if(purpose==='rsvp'){eventMode=false;openReminderPopup();return}
 if(purpose==='event'&&!fridayEvent().open){pendingStartPurpose=null;eventMode=false;go('home');notify('The Friday session has ended.');return}
 if(setupOnly){
  pendingStartPurpose=purpose;eventMode=false;
  if(page==='onboard')go(returnPage==='lobby'?'lobby':'home');
  else if(['queue','date','none'].includes(page))go('lobby');
  else render();
  notify('Setup complete. Press Start when you’re ready.');return
 }
 pendingStartPurpose=null;eventMode=purpose==='event';seen=[];sessionStartedAt=Date.now();start()
}
function startPurpose(){return pendingStartPurpose==='event'&&fridayEvent().open?'event':'practice'}
function recordOutcome(outcome){if(!current||resultRecorded)return;resultRecorded=true;}
function cancelRsvp(){rsvp=null;reminderLast4='';save();closeDialog();render();notify('Your demo text reminder was canceled.')}
function calendarFile(){
 const e=fridayEvent(), stamp=n=>new Date(n).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z');
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Nitefall//Friday linkup prototype//EN','CALSCALE:GREGORIAN','BEGIN:VEVENT','UID:near-'+e.start+'@prototype.local','DTSTAMP:'+stamp(Date.now()),'DTSTART:'+stamp(e.start),'DTEND:'+stamp(e.end),'SUMMARY:Nitefall Friday night linkup (demo)','DESCRIPTION:Two-hour local video chat event. This is a prototype; there are no real participants.','END:VEVENT','END:VCALENDAR',''];
 const url=URL.createObjectURL(new Blob([lines.join('\r\n')],{type:'text/calendar;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='nitefall-friday.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);notify('Calendar file created.');
}
function reminderContents(){
 const e=reminderEvent(),reserved=reminderSaved(),day=eventDate(e.start);
 const details=reserved?'<div class="reminder-popup-confirm"><span class="reminder-check">'+ic('check')+'</span><div><strong>Demo reminder saved</strong><p>Number ending in '+esc(reminderLast4)+'</p></div></div><div class="location-popup-footer">'+btn('Cancel reminder','cancel-rsvp','outline')+btn('Done','close')+'</div>':'<form id="reminder-form" novalidate><label class="field">Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="off" maxlength="20" placeholder="(202) 555-0142" required></label><p class="small-muted">Use a fictional number. Only the final four digits are saved locally.</p><label class="check"><input name="smsConsent" type="checkbox" required><span>I’m 18+ and agree to one event reminder text.</span></label><p id="reminder-error" class="error" role="alert"></p><div class="location-popup-footer">'+btn('Cancel','close','outline')+btn('Text me','reminder-submit')+'</div></form>';
 return '<h2 id="reminder-popup-title" class="age-popup-title">Text reminder</h2><p class="reminder-popup-note">Get a text 10 minutes before Nitefall starts.</p><div class="reminder-popup-date">'+ic('clock')+'<div><strong>'+day+'</strong><span>7:50 PM ET · Session 8–10 PM ET</span></div></div>'+details+'<p class="small-muted reminder-demo-note">Demo only. No real SMS is scheduled or sent.</p>';
}
function reservation(){return '<main class="page"><div class="narrow-page"><section class="panel reminder-card">'+reminderContents()+'</section></div></main>'}
function openReminderPopup(){
 closeDialog();dialogContext='reminder';const d=$('#dialog');d.classList.add('reminder-dialog');d.setAttribute('aria-labelledby','reminder-popup-title');dialog(reminderContents())
}
function submitReminder(form){const d=readFields(form),raw=String(d.get('phone')||'').trim(),digits=raw.replace(/[^0-9]/g,''),error=$('#reminder-error');if(!/^\+?[0-9() .-]+$/.test(raw)||!(digits.length===10||(digits.length===11&&digits.startsWith('1')))){error.textContent='Enter a valid US phone number.';return}if(!d.has('smsConsent')){error.textContent='Please confirm your consent and that you are 18 or older.';return}const e=reminderEvent();rsvp=e.start;reminderLast4=digits.slice(-4);save();render();if(dialogContext==='reminder')dialogContents(reminderContents());notify('Demo reminder saved. No real SMS was sent.')}

// Local-only webcam: no remote connection, audio capture, recording, or upload.
let demoReceipts=[],receiptCounter=0;
function createDemoReceipt(kind){
 const prefix=kind==='report'?'R':kind==='removal'?'RM':'P';
 const ref='DEMO-'+prefix+'-'+Date.now().toString(36).toUpperCase()+'-'+(++receiptCounter).toString(36).toUpperCase();
 const row={ref,kind,createdAt:new Date().toISOString()};demoReceipts.push(row);if(demoReceipts.length>30)demoReceipts.shift();return row
}
function receiptLabel(kind){return kind==='report'?'Guest report':kind==='removal'?'Intimate content removal':'Privacy request'}
function receiptMarkup(row){return '<div class="utility-status" role="status"><strong>Demo reference: '+esc(row.ref)+'</strong>'+esc(receiptLabel(row.kind))+' · Preview only, not submitted. No moderation or privacy team received this request.</div>'}
function requestStatusMarkup(){
 const entries=demoReceipts.slice().reverse();
 return '<p class="utility-note">Check a reference created in this open tab. This is not a live ticket system. Only the reference, type and creation time are held in session memory; message details and contact fields are not retained. References disappear when the tab session ends or data is cleared.</p><label class="field">Demo reference<input id="request-reference" type="text" maxlength="80" autocomplete="off" placeholder="DEMO-P-…"></label><p class="utility-note" id="request-status-result" role="status">Enter a reference or view recent demo previews below.</p><div class="utility-actions">'+btn('Check reference','request-lookup')+btn('Back','support-back','outline')+'</div>'+(entries.length?'<div class="camera-checks">'+entries.map(row=>cameraCheckRow(receiptLabel(row.kind),esc(row.ref),row.ref+' · Not submitted')).join('')+'</div>':'<p class="utility-note">No demo references in this session.</p>')
}
function openRequestStatus(){rememberSupportReturn();openUtility('request-status','Request status',requestStatusMarkup())}
function checkRequestStatus(){
 if(dialogContext!=='request-status')return;const ref=String($('#request-reference')?.value||'').trim().toUpperCase(),out=$('#request-status-result'),row=demoReceipts.find(x=>x.ref===ref);
 if(out)out.textContent=!ref?'Enter a reference first.':row?receiptLabel(row.kind)+': '+row.ref+' · Created '+new Date(row.createdAt).toLocaleString()+' · Preview only; not sent.':'No matching demo reference in this open tab. A live request status service is not connected.'
}
function openReportReceipt(row,blockedGuest){
 openUtility('report-receipt','Report confirmation',receiptMarkup(row)+'<p class="utility-note">'+(blockedGuest?'This fictional guest is blocked on this browser. ':'')+'The chat ended and your devices are off. You can review the demo reference under Safety &amp; Privacy.</p><div class="utility-actions">'+btn('Done','close')+'</div>')
}

const supportKinds={
 privacy:{title:'Privacy request',note:'Preview a request to access, correct or delete personal data. Use fictional details only.',options:['Access my data','Correct my data','Delete my data','Other privacy request'],label:'Sample request details'},
 removal:{title:'Intimate content removal request',note:'Available without an account. This is a preview only. Never upload or paste intimate images, illegal material or real private details. For genuine requests, use the appropriate reporting service.',options:['Nonconsensual intimate imagery','Synthetic or manipulated intimate imagery','Threat to distribute intimate imagery'],label:'Sample content reference or context'},
 press:{title:'Press & media inquiry',note:'Preview a press or media inquiry. No verified press contact is connected.',options:['Interview','Press coverage','Media kit','Other media inquiry'],label:'Sample outlet and inquiry'},
 contact:{title:'Contact Nitefall',note:'Preview a general inquiry. No public support inbox is connected.',options:['General question','Technical issue','Business inquiry','Safety question'],label:'Sample message'},
 accessibility:{title:'Accessibility inquiry',note:'Preview reporting an accessibility barrier. Use fictional details only.',options:['Keyboard navigation','Screen reader','Contrast or readability','Mobile layout','Other accessibility issue'],label:'Describe a sample issue'},
 advertise:{title:'Advertising inquiry',note:'Preview interest in local sponsorships. No ad purchases or commitments are made.',options:['Local business','Venue or event','Campus organization','Other advertiser'],label:'Sample organization and proposal'},
 partnership:{title:'Partnership inquiry',note:'Preview a campus or local community partnership. No affiliations or commitments are active.',options:['College organization','Local business','Venue or event promoter','Community organization','Other partner'],label:'Sample organization and proposal'}
};
let supportKind=null,supportReturnTab='legal',supportReturnAge=false;
function rememberSupportReturn(){supportReturnTab=dialogContext==='policy'?policyTab:'legal';supportReturnAge=dialogContext==='policy'&&policyFromAge}
function backFromSupport(){const tab=supportReturnTab,age=supportReturnAge;supportKind=null;openPolicy(tab,age)}
function openSupportRequest(kind){
 if(!Object.prototype.hasOwnProperty.call(supportKinds,kind))return;const spec=supportKinds[kind];rememberSupportReturn();supportKind=kind;
 openUtility('support-request',esc(spec.title),'<p class="utility-note">'+esc(spec.note)+'</p><form id="support-request-form" novalidate><label class="field">Request type<select name="topic" id="request-topic" required>'+spec.options.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join('')+'</select></label><label class="field">Sample contact (optional)<input name="contact" type="email" maxlength="120" placeholder="person@example.com" autocomplete="off"></label><label class="field">'+esc(spec.label)+'<textarea name="message" id="request-message" rows="4" maxlength="1000" required placeholder="Fictional example only"></textarea></label><label class="check"><input name="demo" type="checkbox" required><span>I understand this is a demo and nothing will be submitted.</span></label><p class="error" id="request-error" role="alert" aria-live="polite"></p><div class="utility-actions">'+btn('Back','support-back','outline')+btn('Preview submission','support-submit')+'</div></form>')
}
function submitSupportRequest(f){
 if(dialogContext!=='support-request'||!supportKinds[supportKind]||!f)return;
 const d=readFields(f),spec=supportKinds[supportKind],message=String(d.get('message')||'').trim(),contact=String(d.get('contact')||'').trim(),topic=String(d.get('topic')||'');
 let error='';
 if(!spec.options.includes(topic))error='Choose a valid request type.';
 else if(!message||message.length>1000)error='Enter sample details (1–1,000 characters).';
 else if(contact&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))error='Enter a valid example email or leave it blank.';
 else if(!d.has('demo'))error='Confirm that this is a demonstration.';
 if(error){const e=$('#request-error');if(e)e.textContent=error;return}
 dialogContents('<h2 id="utility-title">'+esc(spec.title)+'</h2><div class="utility-status" role="status"><strong>Preview complete — not submitted</strong>No message or contact details were saved, transmitted or sent to a team.</div>'+((supportKind==='privacy'||supportKind==='removal')?receiptMarkup(createDemoReceipt(supportKind)):'')+'<div class="utility-actions">'+btn('Back to Safety &amp; Privacy','support-back','outline')+'</div>')
}
const campaignOptions={'umd-poster':'UMD campus poster','gwu-poster':'DC campus poster','gmu-poster':'Northern Virginia campus poster','local-partner':'Local partner','friend':'Friend invitation'};
function referralSource(){try{const v=new URL(window.location.href).searchParams.get('ref');return Object.prototype.hasOwnProperty.call(campaignOptions,v)?v:''}catch{return ''}}
function campaignLink(code){const base=shareAddress();if(!base||!Object.prototype.hasOwnProperty.call(campaignOptions,code))return '';const url=new URL(base);url.searchParams.set('ref',code);return url.href}
function openCampaign(){
 rememberSupportReturn();const source=referralSource(),base=shareAddress();
 openUtility('campaign','Campaign link','<p class="utility-note">Choose a campaign for an invite link or QR poster. No personal identifiers are collected. Optional aggregate campaign measurements stay on this browser.</p><label class="field">Campaign<select id="campaign-code">'+Object.entries(campaignOptions).map(([key,label])=>'<option value="'+esc(key)+'">'+esc(label)+'</option>').join('')+'</select></label><label class="field">Generated link<input readonly id="campaign-link" placeholder="Host the HTML over HTTPS first"></label><p class="utility-note" id="campaign-status" role="status">'+(base?'Choose a campaign and generate its link.':'The HTML is not publicly hosted. Link generation requires a public HTTP(S) address.')+'</p><p class="utility-note">Recognized campaign for this page: '+esc(source?campaignOptions[source]:'None')+'</p><div class="utility-actions">'+btn('Back','support-back','outline')+btn('Generate link','campaign-generate')+btn('Copy link','campaign-copy','outline')+'</div>')
}
function generateCampaign(){if(dialogContext!=='campaign')return;const code=$('#campaign-code')?.value||'',url=campaignLink(code),field=$('#campaign-link'),status=$('#campaign-status');if(field)field.value=url;if(status)status.textContent=url?'Link generated. It works after the page is publicly hosted.':'No public page address available.'}
async function copyCampaign(){if(dialogContext!=='campaign')return;const f=$('#campaign-link'),url=f?.value||'';if(!url){notify('Generate a campaign link first.');return}try{await navigator.clipboard.writeText(url);notify('Campaign link copied.')}catch{f.focus();f.select();notify('Copy the selected link manually.')}}
const SOCIAL_PREVIEW='assets/Nitefall-Social-Preview.png';
const BRAND_WORDMARK='assets/Nitefall-Wordmark.png';
function openBrandAssets(){
 rememberSupportReturn();openUtility('brand-assets','Brand assets','<p class="utility-note">Nitefall social preview · 1200 × 630. Share cards require a public HTTPS image URL after deployment.</p><img src="'+SOCIAL_PREVIEW+'" alt="Nitefall. Meet people nearby. No account needed, DMV only, 18+." style="display:block;width:100%;height:auto;border-radius:8px;border:1px solid #d7dde6"><div class="utility-actions"><a class="btn white" href="'+SOCIAL_PREVIEW+'" download="Nitefall-Social-Preview.png">Download social image</a><a class="btn white" href="'+BRAND_WORDMARK+'" download="Nitefall-Wordmark.png">Download wordmark</a>'+btn('Back','support-back','outline')+'</div><p class="utility-note">Independent prototype. No official social accounts or partnerships are represented.</p>')
}

function openServiceStatus(){
 rememberSupportReturn();openUtility('status','Service status','<div class="utility-status"><strong>Prototype only</strong>No production backend or live monitoring is connected.</div><div class="camera-checks">'+cameraCheckRow('Browser network','status-browser',networkAvailable()?'Online':'Offline')+cameraCheckRow('Matchmaking server','status-matching','Not connected')+cameraCheckRow('Video relay','status-video','Not connected')+cameraCheckRow('SMS delivery','status-sms','Not connected')+cameraCheckRow('Nearby users','status-users',onlineCountText())+'</div><div class="utility-actions">'+btn('Back','support-back','outline')+btn('Preview service states','service-preview-menu')+'</div>')
}

const serviceStates={
 'maintenance':{title:'Down for maintenance',body:'We’re taking a short break. Please check back later.',icon:'clock'},
 'ban':{title:'Access restricted',body:'Matchmaking is unavailable while a restriction is active.',icon:'shield',detail:'Example restriction: community guideline violation · 24 hours'},
 'server':{title:'Can’t connect to Nitefall',body:'The matchmaking server is unavailable. Please check your connection or try again later.',icon:'info'},
 'not-found':{title:'Page not found',body:'This page may have moved or no longer exists.',icon:'info',detail:'404 · Error page preview'},
 'server-error':{title:'Something went wrong',body:'We couldn’t complete your request. Please return home and try again later.',icon:'info',detail:'500 · Error page preview'},
 'cooldown':{title:'Slow down for a moment',body:'Too many quick requests or skips. Wait before trying again.',icon:'clock',detail:'Example cooldown: 30 seconds'},
 'capacity':{title:'Nitefall is at capacity',body:'All available session slots are in use. Try again shortly.',icon:'clock'},
 'expired':{title:'Session expired',body:'Your guest session is no longer valid. Start a new session to reconnect.',icon:'info'}
};
function openServicePreviewMenu(){
 if(dialogContext==='policy')rememberSupportReturn();
 openUtility('service-menu','Service states','<p class="utility-note">Preview the screens Nitefall would show if live matchmaking is paused or access fails. These are isolated demonstrations, not real restrictions.</p><div class="utility-actions">'+Object.entries(serviceStates).map(([key,st])=>btn(st.title,'preview-state:'+key,'outline')).join('')+'</div><div class="utility-actions">'+btn('Back to legal','service-back','outline')+'</div>')
}
function showServicePreview(kind){
 if(!Object.prototype.hasOwnProperty.call(serviceStates,kind))return;
 if(kind==='expired'){openExpiredPreview();return}
 closeDialog();stopCamera();stopMic();eventMode=false;servicePreview=kind;go('service')
}
function openExpiredPreview(){
 openUtility('expired-session','Session expired','<p class="utility-note">Service-state preview only. Your current session has not actually expired.</p><div class="utility-status"><strong>Start a new guest session</strong>When a live session expires, matchmaking will stop until a new session is authorized.</div><div class="utility-actions">'+btn('Back','service-preview-menu','outline')+btn('Start new demo session','renew-demo-session')+'</div>')
}
function renewDemoSession(){
 if(dialogContext!=='expired-session')return;
 closeDialog();approved=false;prefs.adult=false;prefs.rules=false;acceptedLegal=null;pendingStartPurpose=null;eventMode=false;go('home');notify('Demo session reset. Press Start to continue.')
}
function captchaMarkup(result='idle'){
 const message=result==='passed'?'Demo check passed. No real CAPTCHA token was issued.':result==='failed'?'Demo check failed. Try again before continuing.':'A live CAPTCHA would check for automated traffic before matchmaking.';
 return '<p class="utility-note">Bot protection preview only. No CAPTCHA provider is connected and no data is sent.</p><div class="utility-status" role="status"><strong>'+esc(result==='passed'?'Check passed':result==='failed'?'Check unsuccessful':'Confirm you’re human')+'</strong>'+esc(message)+'</div><div class="utility-actions">'+(result==='passed'?btn('Done','support-back'):result==='failed'?btn('Try again','captcha-retry'):btn('Simulate failure','captcha-fail','outline')+btn('Simulate success','captcha-pass'))+'</div><div class="utility-actions">'+btn('Back','support-back','outline')+'</div><p class="utility-note">Live integration requires a provider-generated token validated on the backend, expiry and replay protection. This preview does not protect matchmaking.</p>'
}
function openCaptchaPreview(){rememberSupportReturn();openUtility('captcha-preview','Bot protection',captchaMarkup())}
function updateCaptchaPreview(result){if(dialogContext==='captcha-preview')dialogContents('<h2 id="utility-title">Bot protection</h2>'+captchaMarkup(result))}
function openCompatibility(){
 rememberSupportReturn();
 const supported=v=>v?'Available':'Unavailable';
 const rows=[['Secure context','compat-secure',window.isSecureContext===true?'Available':window.isSecureContext===false?'HTTPS needed for live use':'Not reported'],['Camera / microphone API','compat-media',supported(typeof navigator.mediaDevices?.getUserMedia==='function')],['WebRTC','compat-webrtc',supported(typeof globalThis.RTCPeerConnection==='function')],['WebSocket','compat-websocket',supported(typeof globalThis.WebSocket==='function')],['Browser network','compat-network',networkAvailable()?'Online':'Offline'],['Location API (optional)','compat-location',supported(!!navigator.geolocation)]];
 openUtility('compatibility','Browser compatibility','<p class="utility-note">Checks this browser for the features Nitefall will need. These checks do not request permissions or connect to servers.</p><div class="camera-checks">'+rows.map(x=>cameraCheckRow(...x)).join('')+'</div><p class="utility-note">For live video, open the HTTPS site directly in a current browser, including Safari on iPhone. An available API does not guarantee that permissions, devices or network connections will work.</p><div class="utility-actions">'+btn('Done','support-back','outline')+btn('Camera help','camera-help')+'</div>')
}
function serviceScreen(){
 const restricted=servicePreview==='ban',st=serviceStates[servicePreview]||serviceStates.maintenance;
 const controls=roomControl('Start','Unavailable','demo-start','video','studio-start',true)+roomControl('Stop','Media off','stop-preview','close','studio-stop',true)+roomControl('Return','Exit preview','service-exit','next');
 const partner='<div class="studio-video studio-partner"><div class="studio-video-label"><span>Nitefall</span><span>Preview only</span></div><div class="studio-center"><div class="studio-service-card">'+ic(st.icon)+'<h1>'+esc(st.title)+'</h1><p>'+esc(st.body)+'</p>'+(st.detail?'<div class="studio-service-details">'+esc(st.detail)+'</div>':'')+'<div class="studio-room-actions">'+(restricted?btn('Appeal restriction','appeal-open','white'):btn('Return to demo','service-exit','white'))+'</div></div></div><div class="studio-video-bottom">Simulated service state · No real restriction</div></div>';
 const self='<div class="studio-video studio-you"><div class="studio-video-label"><span>You</span><span>Media off</span></div><div class="studio-self-placeholder">'+ic('video')+'<strong>Your camera is off.</strong><span>Matching is paused in this preview.</span></div><div class="studio-video-bottom">Camera and microphone are off</div></div>';
 return '<main class="studio-home studio-queue-page studio-no-results"><section class="studio-stage room-stage" aria-label="Service status">'+partner+self+'</section><section class="studio-bottom room-bottom">'+roomDock(controls)+roomChatWaiting('Chat',connectionLine(st.title+' (preview)','waiting'))+'</section></main>'
}
function exitServicePreview(){closeDialog();servicePreview=null;go('home')}
function openAppeal(){
 if(page!=='service'||servicePreview!=='ban')return;
 openUtility('appeal','Appeal restriction','<p class="utility-note">This is a demonstration. Do not include private information. This appeal preview does not submit or lift an actual restriction. Appeal messages are not sent or saved.</p><label class="field">Why should the restriction be reviewed?<textarea id="appeal-message" rows="3" maxlength="500" placeholder="Optional sample explanation"></textarea></label><div class="utility-actions">'+btn('Cancel','close','outline')+btn('Preview submission','appeal-submit')+'</div>')
}
function submitAppealPreview(){
 if(dialogContext!=='appeal')return;
 dialogContents('<h2 id="utility-title">Appeal preview</h2><div class="utility-status" role="status"><strong>Demo submission complete</strong>Nothing was transmitted or stored. A live service would create a review request through its moderation system.</div><div class="utility-actions">'+btn('Done','close')+'</div>')
}
// Configure a verified support address only when Nitefall has a staffed inbox.
const FEEDBACK_EMAIL='';
function openFeedback(){
 const configured=!!FEEDBACK_EMAIL;
 openUtility('feedback','Beta feedback','<p class="utility-note">Help improve the beta. Do not include personal details or sensitive information. '+(configured?'Your email client will open a draft for you to review.':'There is no verified Nitefall feedback address yet. Copy your draft or open it in your email app and enter the recipient yourself.')+'</p><label class="field">Topic<select id="feedback-topic"><option>General feedback</option><option>Technical problem</option><option>Design or usability</option><option>Feature suggestion</option><option>Matchmaking experience</option><option>Mobile experience</option><option>Friday session feedback</option><option>Other beta feedback</option></select></label><label class="field">Feedback<textarea id="feedback-message" rows="4" maxlength="1000" placeholder="What could be better?"></textarea></label><p class="utility-note" id="feedback-error" role="status">Nothing is saved or submitted by this demo.</p><div class="utility-actions">'+btn('Back','feedback-back','outline')+btn('Copy draft','feedback-copy','outline')+btn('Email draft','feedback-email')+'</div>')
}
function feedbackDraft(){
 const message=String($('#feedback-message')?.value||'').trim().slice(0,1000),topic=String($('#feedback-topic')?.value||'General feedback');
 if(!message){const e=$('#feedback-error');if(e)e.textContent='Enter a feedback message first.';return null}
 return {subject:'Nitefall beta feedback: '+topic,body:'Topic: '+topic+'\n\n'+message}
}
async function copyFeedback(){
 const draft=feedbackDraft();if(!draft)return;
 try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(draft.subject+'\n\n'+draft.body);notify('Feedback draft copied.')}
 catch{const field=$('#feedback-message');field?.focus();field?.select();notify('Copy the selected feedback text manually.')}
}
function emailFeedback(){
 const d=feedbackDraft();if(!d)return;
 const recipient=/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(FEEDBACK_EMAIL)?FEEDBACK_EMAIL:'';
 window.location.href='mailto:'+recipient+'?subject='+encodeURIComponent(d.subject)+'&body='+encodeURIComponent(d.body)
}
function openUtility(kind,title,html){
 closeDialog();dialogContext=kind;const d=$('#dialog');d.classList.add('utility-dialog');d.setAttribute('aria-labelledby','utility-title');dialog('<h2 id="utility-title">'+title+'</h2>'+html)
}
function deviceOptions(kind,choice){
 let n=0;let options='<option value="">System default</option>';
 for(const d of deviceList.filter(x=>x.kind===kind&&x.deviceId)){if(d.deviceId==='default')continue;n++;options+='<option value="'+esc(d.deviceId)+'" '+(choice===d.deviceId?'selected':'')+'>'+esc(d.label||((kind==='videoinput'?'Camera':'Microphone')+' '+n))+'</option>'}
 if(choice&&!deviceList.some(d=>d.kind===kind&&d.deviceId===choice))options+='<option value="'+esc(choice)+'" selected>Previously selected (unavailable)</option>';
 return options
}
function deviceContents(){
 return '<p class="utility-note">Choose which devices Nitefall uses. Device names may appear only after you enable access. Double-tap your live video on mobile to try the other camera.</p><label class="field">Camera<select id="device-camera">'+deviceOptions('videoinput',cameraChoice)+'</select></label><label class="field">Microphone<select id="device-mic">'+deviceOptions('audioinput',micChoice)+'</select></label><p class="utility-note" role="status">'+esc(deviceListMessage)+'</p><div class="utility-actions">'+(cameraLive()?btn('Switch camera','switch-camera','outline'):'')+btn('Refresh list','device-refresh','outline')+btn('Apply','device-apply')+'</div><div class="utility-secondary"><button type="button" class="camera-help-link" data-action="camera-help">Camera not working?</button></div>'
}
async function refreshDeviceList(){
 const ticket=++deviceDialogTicket;deviceListMessage='Checking available devices…';dialogContents('<h2 id="utility-title">Camera &amp; microphone</h2>'+deviceContents());
 try{const media=globalThis.navigator?.mediaDevices;if(!media?.enumerateDevices)throw Error('Unavailable');const list=await media.enumerateDevices();if(ticket!==deviceDialogTicket||dialogContext!=='devices')return;deviceList=list;deviceListMessage=list.some(d=>d.deviceId&&['videoinput','audioinput'].includes(d.kind))?'':'Enable camera or microphone, then refresh to see available devices.'}
 catch{if(ticket!==deviceDialogTicket||dialogContext!=='devices')return;deviceList=[];deviceListMessage='Device selection is unavailable here. Enable media in a supported browser and try again.'}
 dialogContents('<h2 id="utility-title">Camera &amp; microphone</h2>'+deviceContents())
}
let cameraHelpTicket=0;
function cameraCheckRow(label,id,value){return '<div class="camera-check-row"><div>'+label+'</div><span id="'+id+'">'+esc(value)+'</span></div>'}
function mediaReady(){return cameraLive()&&micLive()}
function cameraGateContents(){
 const pending=cameraStatus==='requesting'||micStatus==='requesting',error=cameraStatus==='error'||micStatus==='error';
 const status='Camera: '+(cameraLive()?'On':'Off')+' · Microphone: '+(micLive()?'On':'Off');
 const errors=[cameraStatus==='error'?cameraMessage:'',micStatus==='error'?micMessage:''].filter(Boolean);
 return '<p class="utility-note">Enable both your camera and microphone before connecting. '+(localMatchMode?'Preview is local until a consented match starts.':'Your preview stays on this device in the demo.')+'</p><div class="utility-status" role="status"><strong>'+esc(status)+'</strong>'+(pending?'Allow access when your browser asks.':error?esc(errors.join(' ')||'Check your device permissions and try again.'):'Both devices must be active to start.')+'</div>'+(error?'<button type="button" class="camera-help-link" data-action="camera-help">Camera not working?</button>':'')+'<div class="utility-actions">'+btn('Cancel','close','outline')+(pending?'<button type="button" class="btn" disabled>Waiting…</button>':btn(error?'Try again':cameraLive()?'Enable microphone':micLive()?'Enable camera':'Enable camera &amp; microphone','camera-gate-enable','','video'))+'</div>'
}
function openCameraGate(keepWaiting=false){
 if(page==='queue'||page==='date'||!cameraPage())go('lobby');
 gateKeepWaiting=keepWaiting;openUtility('camera-gate','Enable camera &amp; microphone',cameraGateContents())
}
function updateCameraGate(){
 if(mediaReady()&&!rememberedMediaAccess){rememberedMediaAccess=true;writeLocal(mediaConsentKey,true)}
 if(autoMediaStart){
  if(mediaReady()){
   const keep=autoMediaStart.keepWaiting;autoMediaStart=null;start(keep);return
  }
  if(cameraStatus!=='requesting'&&micStatus!=='requesting'&&(cameraStatus==='error'||micStatus==='error')){
   const keep=autoMediaStart.keepWaiting;autoMediaStart=null;openCameraGate(keep);return
  }
 }
 if(dialogContext!=='camera-gate')return;
 if(mediaReady()){const keep=gateKeepWaiting;closeDialog();start(keep);return}
 dialogContents('<h2 id="utility-title">Enable camera &amp; microphone</h2>'+cameraGateContents())
}
async function enableCameraGate(){
 if(dialogContext!=='camera-gate')return;
 return enablePreviewMedia()
}
async function enablePreviewMedia(){
 if(!cameraPage())return;
 if(mediaReady()){updateCameraGate();return}
 if(cameraStatus==='requesting'||micStatus==='requesting')return;
 if(cameraLive())return toggleMic();
 if(micLive())return toggleCamera();
 const media=globalThis.navigator?.mediaDevices;
 if(!media?.getUserMedia||typeof MediaStream!=='function'){
  cameraStatus=micStatus='error';cameraMessage='Camera and microphone are unavailable in this browser preview. Open the website directly over HTTPS and enable both devices.';micMessage='';render();updateCameraGate();return false
 }
 const ct=++cameraRequest,mt=++micRequest;
 cameraStatus=micStatus='requesting';cameraMessage=micMessage='Allow device access when your browser asks.';render();updateCameraGate();
 let stream;
 try{
  const audio={echoCancellation:true,noiseSuppression:true,autoGainControl:true,...(micChoice?{deviceId:{exact:micChoice}}:{})};
  try{stream=await media.getUserMedia({video:{width:{ideal:1280},height:{ideal:720},...(cameraChoice?{deviceId:{exact:cameraChoice}}:{facingMode:{ideal:cameraFacing}})},audio})}
  catch(e){if(e?.name!=='OverconstrainedError'||cameraChoice||micChoice)throw e;stream=await media.getUserMedia({video:true,audio})}
  if(ct!==cameraRequest||mt!==micRequest||!cameraPage()){releaseStream(stream);return}
  if(!stream.getVideoTracks().some(t=>t.readyState==='live')||!stream.getAudioTracks().some(t=>t.readyState==='live'))throw new Error('Both devices must provide active tracks');
  adoptCameraStream(new MediaStream(stream.getVideoTracks()));adoptMicStream(new MediaStream(stream.getAudioTracks()));
  render();notify('Camera and microphone enabled.');updateCameraGate();return true;
 }catch(error){
  releaseStream(stream);
  if(ct!==cameraRequest||mt!==micRequest||!cameraPage())return;
  stopCamera();stopMic();cameraStatus=micStatus='error';cameraMessage=['NotAllowedError','PermissionDeniedError','SecurityError'].includes(error?.name)?'Camera or microphone permission was denied. Allow both in your browser settings and try again.':['NotFoundError','DevicesNotFoundError'].includes(error?.name)?'No camera or microphone was found. Connect both devices and try again.':['NotReadableError','TrackStartError'].includes(error?.name)?'A device may be busy in another app. Close other camera or microphone apps and try again.':'Camera and microphone access is required. Check both permissions and connected devices, then try again.';micMessage='';render();updateCameraGate();return false
 }
}
function openCameraHelp(){
 const secure=window.isSecureContext;
 let framed=false,policy=null;
 try{framed=window.top!==undefined&&window.self!==undefined&&window.top!==window.self}catch{framed=true}
 try{const p=document.permissionsPolicy||document.featurePolicy;if(p?.allowsFeature)policy=p.allowsFeature('camera')}catch{}
 const api=!!navigator.mediaDevices?.getUserMedia;
 openUtility('camera-help','Camera help','<p class="utility-note">Check why the local camera preview may not start. These checks do not turn on your camera or send media.</p><div class="camera-checks">'+cameraCheckRow('Secure browser context','cam-secure',secure===true?'Available':secure===false?'Not secure':'Not reported')+cameraCheckRow('Camera API','cam-api',api?'Available':'Unavailable')+cameraCheckRow('Page access','cam-policy',policy===false?'Blocked by page permissions':framed?'Embedded preview':'Direct browser or unknown')+cameraCheckRow('Camera permission','cam-permission',cameraLive()?'Preview active':'Checking…')+cameraCheckRow('Visible camera devices','cam-count','Checking…')+'</div><details class="camera-guide" open><summary>iPhone / iPad</summary><ol><li>Open the hosted HTTPS link directly in Safari, not the Files or chat preview.</li><li>In Safari’s page menu, open Website Settings and set Camera to Ask or Allow. Check Safari’s Camera permissions in iPhone Settings if needed.</li><li>Return here, reload if necessary, then tap Test camera.</li></ol></details><details class="camera-guide"><summary>Desktop / Android</summary><ol><li>Open the HTTPS page in Chrome, Edge, Firefox or Safari.</li><li>Open the browser’s site permissions for this page; allow camera access. On Windows, also check Camera privacy settings and desktop-app access.</li><li>Close other apps that may be using the camera, reconnect the device if needed, then test again.</li></ol></details><p class="utility-note">Browser, operating-system or managed-device restrictions cannot be overridden by Nitefall. Opening a local file or embedded preview may block camera access.</p><div class="utility-actions">'+btn('Device settings','devices-open','outline')+btn(cameraLive()?'Return to preview':'Test camera','camera-test')+'</div>');
 const ticket=++cameraHelpTicket;const set=(id,text)=>{if(ticket===cameraHelpTicket&&dialogContext==='camera-help'){const el=$('#'+id);if(el)el.textContent=text}};
 (async()=>{
  try{if(!navigator.permissions?.query)throw Error();const permission=await navigator.permissions.query({name:'camera'});set('cam-permission',({granted:'Granted',denied:'Denied',prompt:'Ask / not yet granted'}[permission.state]||'Not reported'))}catch{set('cam-permission',cameraLive()?'Preview active':'Not reported by browser')}
 })();
 (async()=>{
  try{if(!navigator.mediaDevices?.enumerateDevices)throw Error();const items=await navigator.mediaDevices.enumerateDevices(),cams=items.filter(d=>d.kind==='videoinput');set('cam-count',cams.length?String(cams.length)+' visible (may need permission)':'None visible yet; permission may be needed')}catch{set('cam-count','Unavailable')}
 })()
}
function testCameraFromHelp(){if(dialogContext!=='camera-help')return;closeDialog();if(!cameraLive()&&cameraStatus!=='requesting')toggleCamera()}
function openDevices(){deviceListMessage='';openUtility('devices','Camera &amp; microphone',deviceContents());refreshDeviceList()}
async function applyDevices(){
 if(dialogContext!=='devices')return;
 const cv=$('#device-camera')?.value||'',mv=$('#device-mic')?.value||'';
 const restartCam=cv!==cameraChoice&&(cameraLive()||cameraStatus==='requesting'),restartMic=mv!==micChoice&&(micLive()||micStatus==='requesting');
 cameraChoice=cv;micChoice=mv;closeDialog();
 if(restartCam)stopCamera();if(restartMic)stopMic();render();
 await Promise.all([restartCam?toggleCamera():Promise.resolve(),restartMic?toggleMic():Promise.resolve()]);
 if(!restartCam&&!restartMic)notify('Device preferences updated for this session.')
}
function applyPartnerVolume(){const remote=$('#remote-video');if(remote)remote.volume=partnerVolume/100}
function openCallOptions(){
 openUtility('call-options','Call options','<p class="utility-note">Network: <strong id="network-quality-detail">'+esc(browserNetworkQuality().label)+'</strong>. This is a browser estimate, not measured video-call quality.</p><label class="field">Partner volume <b id="partner-volume-value">'+partnerVolume+'%</b><input type="range" name="partnerVolume" min="0" max="100" step="5" value="'+partnerVolume+'"></label><p class="utility-note">Saved for this session. Adjust the volume of your matched partner.</p><div class="utility-secondary"><p class="utility-note">Keyboard: Space = Next · Esc = Stop. Shortcuts are disabled while typing, using controls or in a popup.</p><p class="utility-note">Test connection behavior with the fictional guest.</p><div class="utility-actions">'+btn('Test interruption','demo-interruption','outline')+btn('Test disconnect','demo-disconnect','outline')+'</div></div><div class="utility-actions">'+btn('Done','close')+'</div>')
}
function shareAddress(){
 try{const url=new URL(window.location.href);if(!['http:','https:'].includes(url.protocol))return '';url.hash='';url.search='';return url.href}catch{return ''}
}
function openShare(){
 const address=shareAddress();
 const share=address?'<p class="utility-note">Invite a friend to Nitefall. The link must be publicly hosted for them to open it; preview URLs may be private.</p><label class="field">Invite link<input id="share-address" readonly value="'+esc(address)+'"></label><div class="utility-actions">'+btn('Copy link','copy-share','outline')+(typeof navigator.share==='function'?btn('Invite a friend','native-share'):'')+'</div>':'<p class="utility-note">This is a local HTML file, not a public website yet. Once Nitefall is hosted, you can invite friends with its link. For now, share the HTML file directly.</p>';
 openUtility('share','Invite a friend',share+'<div class="utility-secondary"><button type="button" class="utility-link" data-action="install-open">Add Nitefall to Home Screen</button></div>')
}
function addInstallManifest(){
 try{
  const address=shareAddress();if(!address||!window.isSecureContext||!document.head||!document.createElement)return;
  const manifest={name:'Nitefall',short_name:'Nitefall',description:'Meet people nearby',id:address,start_url:address,scope:new URL('.',address).href,display:'standalone',theme_color:'#202a38',background_color:'#e9edf1',icons:[{src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAIAAADdvvtQAAACSUlEQVR42u3dsVHDQBCGUaRxISIVDYhW3IUroQtaoQLHtELg3IF1J7T3vy+HObzPK82AzLSs25v0arOXQAAJIAEkgCSABJAAEkASQAJIAAkgCSABJIAEkASQABJAAkgASQAJIAEkgCSABJAAEkASQAJIAAkgCSABJIAEkACSABJAAkgASQAJIAEkgCSABJAAEkASQAJIAAkgCSDt6hL+8//efxp+t/ePz7QXcFrWDZoehWDKAnQMnShGhwLqOr8nozreTY6k8W+iz6DnPMdwE114Zo/zDLaKZnocDKBiQxrJ0EyPQwJUcjBjGJrpcWCACg+juiG/TGUIIIYAEkBKXEIAMQSQABJASryKASSALCGAZAMpscTnwp7/Uemof7zcqXGeytjppvppbaDTDePxVRZS+j3Qzrdy4NPKADUeP0OhgBoOnqE4QM1HzlAQoE7DZijxJloAnWhPWEI2kAASQHUvMa5iNpAAEkACSABJAAkgASSAJIAEkAASQBJAAkgACSAJIAEkgASQBJAA0r928RKU6Hbt+EFpX9+vP+lmA8klTAAJIAEkATRAhT4ABCABJIAEkOJugAASQNYPQLKBBJBcvwCiByABpIz1AxA9ABUfQ/X/vDF7KzswQLgDRA9AStMDED1782QqOjYQPTYQNwApiw5A0DRoWtbN4OUmWgAJIAEkASSABJAAkgASQAJIAEkACSABJIAkgASQABJAAkgCSAAJIAEkASSABJAAkgASQAJIAEkACSABJIAEkASQABJAAkgCSEf0Bxama99UZULbAAAAAElFTkSuQmCC',sizes:'192x192',type:'image/png'},{src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAIACAIAAAB7GkOtAAAHPUlEQVR42u3cwXGjWhRFUeMiEJhCApCKs3AkzsKpKAKPnYoT0ESWVHr3nrXm/cvNqzqbR/fvadmONwDyvHsEAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAKOZPQIq+v25VPlR1/10XoxpWrbDU8DWqwICAEZfDBAAMPpigACA3VcCBADsvhIgAGD6ZQABANMvAwiAzbIyHqMMUIP/EQwFLflIZQABwPTLAAgApl8G4Bb+MTisv2eOGwCYIVcB3ADA+jsF3ADA6LgK4AYA1t+5IABgZZwO1fkEhHFpfkw+B+EGgPV3XiAAWBOnBgKAHXF2CABYECeIAIDtcI4IAFgNp4kAYC9wpggAlgIniwBgI3C+CADWAaeMAGAXcNYIAAACgFdCnDgCAGgAAgBoAAIAgAAALgEIAKABCAAAAgC4BCAAgAYgAAAIAOASgAAAIACASwACACAAAC4BAgCAAAC4BAgAAAIAuAQgAAAIAOASgAAAIAAACABQna9AAgCAAAAgAEACX4EEAAABAEAAABAAoC1/DCAAAAgAADXNHgHjWPfznl/u6wTcZFq2w1OwKXVH38F1OjXcALAgj/zvKwEIAKFvjkoAAkDc9F/9AWQABICg6ZcBuMpfAyVo/Qf/qcANANPvKgBuAFh/P+eQhFMAoMOqagCxfALCmPochBsAZL9KuwogAJC7nhqAAEDubmoAAgCAAEDYK7NLAAIAuVupAQgA5K6kBiAAAAgAhL0guwQgAJC7jBqAAAAgAHj9D3spdglAAAAQALz++12DAAAgAAAIAE0lfwnxFQgBAEAAABAAEvgG4gkgAAAIAAACAIAA0JDP354DAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAD80+wRAM/2+XFJ+y1/fZ9uAAAIAAACAIAAACAAAAgAAAIAgAAAIADAC6376SEIAAACAIAAACAAAAgAAAIAgAAAxfg7oAIAgAAAIAAACADQkD8AEAAABAAAAQBAAICG/AGAAAAgAAAIANCb7z8CAIAAACAAQG++/wgAAAIAeP1HAAAQAMDrPwIAgAAAXv8RAAAEAPD6jwAAIACA138EAAABALz+IwCA9UcAABAAwOs/AgBYfwQAAAEAvP4jAID1RwCwBThxAQBAAMArobNGALALOGUEAOuA80UAsBE4WQQAS4EzRQCwFzhNBACw/ggAYP0RAMD6IwCA9UcAAOvPi8weAZh+3AAA648AANaf7nwCAtOPGwBg/XEDAEw/bgCA9ccNADD9CABg+hEAwPQjAIDpRwAA048AAKYfAQDsPgIA2H0EAIw+CAAYfRAAsPXwVNOyHZ4CQCD/GByAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACACAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACACAAHgEAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAAAIAgAAAIAAACAAAAgCAAAAgAAAIAAACAIAAACAAAAgAQK4/izYNk/quXZgAAAAASUVORK5CYII=',sizes:'512x512',type:'image/png'}]};
  const link=document.createElement('link');link.rel='manifest';link.href='data:application/manifest+json;charset=utf-8,'+encodeURIComponent(JSON.stringify(manifest));document.head.appendChild(link);
 }catch{}
}
function openInstall(){
 const hosted=shareAddress(),standalone=installedHint||window.matchMedia?.('(display-mode: standalone)')?.matches||navigator.standalone===true;
 openUtility('install','Add to Home Screen','<p class="utility-note">'+(standalone?'Nitefall is already running in an app-style window.':hosted?'Open Nitefall in your phone’s browser and add a shortcut for quick access.':'First host Nitefall over HTTPS and open the public link in your phone’s browser.')+'</p><div class="utility-step"><strong>iPhone / iPad</strong>Open in Safari, tap Share, choose Add to Home Screen, enable Open as Web App if offered, then tap Add.</div><div class="utility-step"><strong>Android</strong>Open in Chrome, open the browser menu, then choose Add to Home screen or Install app if available.</div><p class="utility-note">Installation depends on your browser and hosting setup. This standalone demo does not provide offline service or push notifications.</p><div class="utility-actions">'+btn('Back','share-open','outline')+(installPrompt&&!standalone?btn('Install','install-native'):btn('Done','close'))+'</div>')
}
async function nativeInstall(){
 if(!installPrompt)return;const prompt=installPrompt;installPrompt=null;
 try{await prompt.prompt();const result=await prompt.userChoice;if(result?.outcome==='accepted')notify('Browser accepted the installation request.');else notify('Install request dismissed.')}catch{notify('Install unavailable. Follow the browser instructions.')}
 if(dialogContext==='install')openInstall()
}

async function copyShare(){const address=shareAddress();if(!address)return;try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(address);notify('Link copied.')}catch{const input=$('#share-address');input?.focus();input?.select();notify('Select and copy the link manually.')}}
async function nativeShare(){const address=shareAddress();if(!address)return;try{await navigator.share({title:'Nitefall',text:'Meet people nearby.',url:address})}catch(e){if(e?.name!=='AbortError')notify('Share unavailable. Try Copy link.')}}
function cameraPage(){return ['home','lobby','queue','date','none'].includes(page)}
function endChatForCameraLoss(message){
 if(page!=='date'||!current)return false;
 closeDialog();stopCamera();stopMic();go('lobby');connectionNotice=message;render();notify(message);return true
}
function cameraLive(){return !!cameraStream&&cameraStream.getVideoTracks().some(t=>t.readyState==='live'&&t.enabled!==false)}
function releaseStream(stream){if(stream)for(const track of stream.getTracks())track.stop()}
function stopCamera(){cameraRequest++;const stream=cameraStream;cameraStream=null;camera=false;desiredCamera=false;cameraStatus='idle';cameraMessage='';const preview=$('#local-camera-video');if(preview&&preview.srcObject===stream)preview.srcObject=null;releaseStream(stream)}
function cameraErrorText(error){switch(error?.name){case 'NotAllowedError':case 'PermissionDeniedError':return 'Camera permission was denied. Allow camera access in your browser’s site settings, then try again.';case 'NotFoundError':case 'DevicesNotFoundError':return 'No camera was found. Connect a webcam and try again.';case 'NotReadableError':case 'TrackStartError':return 'Your camera is busy or unavailable. Close other apps using it and try again.';case 'OverconstrainedError':return 'Your webcam could not use these settings. Try reconnecting it.';case 'SecurityError':return 'This browser blocked camera access. Open the website directly in Safari or a current browser over HTTPS.';default:return 'Couldn’t start the camera. Check permissions and make sure your webcam is connected.'}}
function attachCamera(){const v=$('#local-camera-video');if(!v||!cameraLive())return;try{v.muted=true;v.defaultMuted=true;v.playsInline=true;v.setAttribute('playsinline','');v.setAttribute('webkit-playsinline','');v.srcObject=cameraStream;const tryPlay=()=>{try{const p=v.play?.();if(p?.catch)p.catch(()=>{if(v.isConnected!==false)v.controls=true})}catch{v.controls=true}};v.addEventListener?.('loadedmetadata',tryPlay,{once:true});v.addEventListener?.('click',tryPlay);attachCameraGesture(v);tryPlay()}catch{cameraMessage='Could not display the preview. Tap Camera off, then on again.'}}
function attachCameraGesture(video){
 const tile=video.closest?.('.studio-you')||video;let last=null;
 function tap(event,point){
  if(!cameraLive()||cameraSwitching||event.target?.closest?.('button,a,input,select,.studio-video-label,.studio-media-strip'))return;
  const now=Date.now(),x=point.clientX,y=point.clientY;
  if(last&&now-last.time<330&&Math.abs(x-last.x)<40&&Math.abs(y-last.y)<40){last=null;if(event.cancelable)event.preventDefault();switchCamera();return}
  last={time:now,x,y}
 }
 if(window.PointerEvent){tile.addEventListener?.('pointerup',e=>{if(e.pointerType==='touch'&&e.isPrimary!==false)tap(e,e)})}
 else tile.addEventListener?.('touchend',e=>{if(e.changedTouches?.length===1&&!e.touches?.length)tap(e,e.changedTouches[0])},{passive:false});
}
async function switchCamera(){
 if(!cameraLive()||cameraSwitching)return;
 cameraSwitching=true;const initialRequest=cameraRequest,previousChoice=cameraChoice,previousFacing=cameraFacing;
 const oldTrack=cameraStream.getVideoTracks()[0],oldSettings=oldTrack?.getSettings?.()||{};
 const target=oldSettings.facingMode==='environment'||(!oldSettings.facingMode&&cameraFacing==='environment')?'user':'environment';
 try{
  const media=navigator.mediaDevices;if(!media){notify('Camera selection is unavailable.');return}let available=[];
  try{available=(await media.enumerateDevices?.()||[]).filter(d=>d.kind==='videoinput'&&d.deviceId&&d.deviceId!=='default')}catch{}
  if(!cameraLive()||cameraRequest!==initialRequest)return;
  const supports=media.getSupportedConstraints?.();
  if(supports&&supports.facingMode===false&&available.length<2){notify('No alternate camera was found.');return}
  let newChoice='';
  if(supports&&supports.facingMode===false&&available.length>1){
   const activeId=oldSettings.deviceId||previousChoice,other=available.find(d=>d.deviceId!==activeId);if(!other){notify('No alternate camera was found.');return}newChoice=other.deviceId;
  }
  stopCamera();cameraFacing=target;cameraChoice=newChoice;
  const ok=await toggleCamera({exactFacing:!newChoice,quiet:true});
  if(ok===true){
   const actual=cameraStream?.getVideoTracks()[0]?.getSettings?.()||{};
   if((oldSettings.deviceId&&actual.deviceId===oldSettings.deviceId)||(actual.facingMode&&actual.facingMode!==target&&!newChoice)){
    cameraFacing=actual.facingMode||previousFacing;render();notify('No alternate camera was found.');return
   }
   notify(actual.facingMode||actual.deviceId||newChoice?'Camera switched.':'Camera preference changed. Check your preview.');return
  }
  // A hardware/constraint failure may be recovered; a user cancellation must never restart media.
  if(ok===false&&cameraPage()&&cameraStatus==='error'){
   cameraChoice=previousChoice;cameraFacing=previousFacing;
   const restored=await toggleCamera({quiet:true});if(restored===true)notify('Alternate camera unavailable. Previous camera restored.')
  }
 }finally{cameraSwitching=false;if(!cameraLive())endChatForCameraLoss('Your camera is no longer available. Chat ended.')}
}
function adoptCameraStream(stream){
  cameraStream=stream;desiredCamera=true;camera=true;cameraStatus='active';cameraMessage='';const actualFacing=stream.getVideoTracks()[0]?.getSettings?.()?.facingMode;if(['user','environment'].includes(actualFacing))cameraFacing=actualFacing;
  for(const track of stream.getVideoTracks())track.addEventListener?.('ended',()=>{if(cameraStream===stream&&!cameraLive()){if(endChatForCameraLoss('Your camera disconnected. Chat ended.'))return;stopCamera();cameraStatus='error';cameraMessage='Camera disconnected. Reconnect it and try again.';if(cameraPage()){render();updateCameraGate()}}});
}
async function toggleCamera(options={}){

 if(!cameraPage())return;
 if(cameraLive()||cameraStatus==='requesting'){if(endChatForCameraLoss('Your camera was turned off. Chat ended.'))return;stopCamera();render();updateCameraGate();notify('Camera off.');return}
 const media=globalThis.navigator?.mediaDevices;if(!media?.getUserMedia){cameraStatus='error';cameraMessage='Camera is unavailable in this preview. On iPhone, open the website directly in Safari over HTTPS and allow camera access.';if(!cameraSwitching&&endChatForCameraLoss('Camera access is unavailable. Chat ended.'))return false;render();updateCameraGate();return false}
 const ticket=++cameraRequest;cameraStatus='requesting';cameraMessage='Allow camera access when your browser asks.';render();updateCameraGate();
 try{
  let stream;try{stream=await media.getUserMedia({video:{width:{ideal:1280},height:{ideal:720},...(cameraChoice?{deviceId:{exact:cameraChoice}}:{facingMode:options.exactFacing?{exact:cameraFacing}:{ideal:cameraFacing}})},audio:false})}catch(e){if(e?.name!=='OverconstrainedError'||cameraChoice||options.exactFacing)throw e;stream=await media.getUserMedia({video:true,audio:false})}
  if(ticket!==cameraRequest||!cameraPage()){releaseStream(stream);return}
  if(!stream.getVideoTracks().some(t=>t.readyState==='live')){releaseStream(stream);throw new Error('No active camera track')}
  adoptCameraStream(stream);
  render();if(!options.quiet)notify(localMatchMode&&current?.live?'Camera is on and shared in the match.':'Camera is on. Only you can see your preview.');updateCameraGate();return true;
 }catch(error){if(ticket!==cameraRequest||!cameraPage())return;stopCamera();cameraStatus='error';cameraMessage=cameraErrorText(error);if(!cameraSwitching&&endChatForCameraLoss('Your camera could not restart. Chat ended.'))return false;render();updateCameraGate();return false}
}
function videoMarkup(extra=''){return '<video id="local-camera-video" class="local-camera-video '+extra+(cameraFacing==='environment'?' camera-rear':'')+'" autoplay playsinline webkit-playsinline muted aria-label="Your live local webcam preview"></video>'}
function previewMediaButton(){
 if(mediaReady())return '';
 const pending=cameraStatus==='requesting'||micStatus==='requesting';
 const label=pending?'Cancel request':'Enable camera &amp; microphone';
 return '<button type="button" class="btn preview-camera-btn white" data-action="preview-media">'+ic('video')+label+'</button>';
}
function togglePreviewMedia(){
 if(mediaReady()||cameraStatus==='requesting'||micStatus==='requesting'){
  autoMediaStart=null;
  if(endChatForCameraLoss('Your camera was turned off. Chat ended.'))return;
  stopCamera();stopMic();render();updateCameraGate();notify('Camera and microphone off.');return
 }
 return enablePreviewMedia()
}
function cameraButton(action,compact=false){const active=cameraLive(),pending=cameraStatus==='requesting',label=active?'Turn camera off':pending?'Cancel camera request':'Enable camera';return '<button type="button" class="'+(compact?'round '+(active?'':'off'):'btn preview-camera-btn '+(active?'camera-active':'white'))+'" data-action="'+action+'" aria-pressed="'+active+'" aria-label="'+label+'" title="'+label+'">'+ic('video')+(compact?'':label)+'</button>'}
function cameraNotice(){return cameraMessage?'<div class="camera-notice '+(cameraStatus==='error'?'camera-error':'')+'" role="status">'+ic(cameraStatus==='error'?'info':'clock')+'<span>'+esc(cameraMessage)+'</span>'+(cameraStatus==='error'?'<button type="button" class="camera-help-link" data-action="camera-help">Camera help</button>':'')+'</div>':''}

// Real microphone input. The analyser is never connected to speakers or a remote peer.
function micLive(){return !!micStream&&micStream.getAudioTracks().some(t=>t.readyState==='live'&&t.enabled!==false)}
function stopMic(){
 micRequest++;const stream=micStream;micStream=null;micStatus='idle';micMessage='';desiredMuted=true;muted=true;micLevel=0;
 clearInterval(micTimer);micTimer=null;
 try{micSource?.disconnect()}catch{}try{micAnalyser?.disconnect()}catch{}
 micSource=null;micAnalyser=null;
 const ctx=micContext;micContext=null;
 if(ctx&&ctx.state!=='closed'){try{ctx.close()?.catch(()=>{})}catch{}}
 releaseStream(stream);
}
function micErrorText(error){switch(error?.name){
 case 'NotAllowedError':case 'PermissionDeniedError':return 'Microphone permission was denied. Allow microphone access in your browser’s site settings, then try again.';
 case 'NotFoundError':case 'DevicesNotFoundError':return 'No microphone was found. Connect a microphone or headset and try again.';
 case 'NotReadableError':case 'TrackStartError':return 'Your microphone is busy or unavailable. Close other apps using it and try again.';
 case 'SecurityError':return 'This browser blocked microphone access. Open the website directly in Safari or a current browser over HTTPS.';
 default:return 'Couldn’t start the microphone. Check permissions and make sure the device is connected.'}}
function paintMicLevel(){const fill=$('#mic-level-fill'),meter=$('#mic-level-meter');if(fill)fill.style.width=micLevel+'%';if(meter)meter.setAttribute?.('aria-valuenow',String(micLevel));}
function startMicMeter(){
 const ctx=micContext;
 if(!ctx){micMessage='Microphone input is on. This browser does not support the live level meter.';return}
 try{if(ctx.state==='suspended')ctx.resume()?.catch(()=>{});micSource=ctx.createMediaStreamSource(micStream);micAnalyser=ctx.createAnalyser();micAnalyser.fftSize=1024;micSource.connect(micAnalyser);
 const samples=new Float32Array(micAnalyser.fftSize);
 micTimer=setInterval(()=>{if(!micLive()||!micAnalyser)return;try{micAnalyser.getFloatTimeDomainData(samples);let sum=0;for(let i=0;i<samples.length;i++)sum+=samples[i]*samples[i];const rms=Math.sqrt(sum/samples.length),db=20*Math.log10(Math.max(0.00001,rms));const target=Math.round(Math.max(0,Math.min(1,(db+60)/60))*100);micLevel=Math.round(micLevel*.52+target*.48);paintMicLevel()}catch{}},80)
 }catch{micMessage='Microphone input is on, but the level meter is unavailable.'}
}
function adoptMicStream(stream){
 micStream=stream;desiredMuted=false;muted=false;micStatus='active';micMessage='';
 for(const track of stream.getAudioTracks())track.addEventListener?.('ended',()=>{if(micStream===stream&&!micLive()){stopMic();micStatus='error';micMessage='Microphone disconnected. Reconnect it and try again.';if(cameraPage()){render();updateCameraGate()}}});
}
async function toggleMic(){
 if(!cameraPage())return;
 if(micLive()||micStatus==='requesting'){stopMic();render();updateCameraGate();notify('Microphone off.');return}
 const media=globalThis.navigator?.mediaDevices;
 if(!media?.getUserMedia){micStatus='error';micMessage='Microphone is unavailable in this preview. On iPhone, open the website directly in Safari over HTTPS and allow microphone access.';render();updateCameraGate();return false}
 const ticket=++micRequest;micStatus='requesting';micMessage='Allow microphone access when your browser asks.';
 render();updateCameraGate();
 try{
 const stream=await media.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,...(micChoice?{deviceId:{exact:micChoice}}:{})},video:false});
 if(ticket!==micRequest||!cameraPage()){releaseStream(stream);return}
 if(!stream.getAudioTracks().some(t=>t.readyState==='live')){releaseStream(stream);throw new Error('No active microphone track')}
 adoptMicStream(stream);
 render();notify(localMatchMode&&current?.live?'Microphone on and shared in the match.':'Microphone on. Audio stays on this device.');updateCameraGate();return true;
 }catch(error){if(ticket!==micRequest||!cameraPage())return;stopMic();micStatus='error';micMessage=micErrorText(error);render();updateCameraGate();return false}
}
function micButton(action,compact=false){
 const active=micLive(),pending=micStatus==='requesting',label=active?'Mute microphone':pending?'Cancel mic request':'Enable microphone';
 return '<button type="button" class="'+(compact?'round '+(active?'':'off'):'btn preview-mic-btn '+(active?'mic-active':'white'))+'" data-action="'+action+'" aria-pressed="'+active+'" aria-label="'+label+'" title="'+label+'">'+ic('mic')+(compact?'':label)+'</button>';
}
function micNotice(){return micMessage?'<div class="camera-notice '+(micStatus==='error'?'camera-error':'')+'" role="status">'+ic(micStatus==='error'?'info':'mic')+'<span>'+esc(micMessage)+'</span></div>':''}
function micMeter(dark=false){
 const active=micLive();
 return '<div class="mic-panel '+(dark?'mic-panel-dark':'')+'"><div class="mic-meter-label">'+ic('mic')+'<strong>'+(active?'Microphone on':'Microphone off')+'</strong><span>'+(active?'Speak to test':'Not listening')+'</span></div><div id="mic-level-meter" class="mic-level-track" role="meter" aria-label="Local microphone input level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+micLevel+'"><div id="mic-level-fill" style="width:'+micLevel+'%"></div></div><div class="mic-caption">'+(active?'Live input · Audio is not played back, recorded or sent':'Enable the microphone to test your voice level.')+'</div></div>';
}

function lobbyPreview(){
 const active=cameraLive();
 return '<div class="lobby-preview '+(active?'has-local-video':'')+'">'+(active?videoMarkup('lobby-video'):'<div class="preview-avatar">'+ic('user')+'</div>')+'<div class="preview-label"><strong>'+'You'+'</strong><span>'+ (active?'Camera on · Only you can see this':'Camera off')+'</span></div><div class="preview-controls">'+cameraButton('preview-camera')+micButton('preview-mic')+'</div></div>'+cameraNotice()+micNotice();
}
function smallPreview(){const active=cameraLive();return '<div class="self '+(active?'live-self':'off')+'">'+(active?videoMarkup('self-video'):'<div>'+ic('video')+'<span>Camera off</span></div>')+'<span class="self-tag">'+(active?'You · Local live video':'You')+'</span></div>'}

function lobby(){
 const controls=roomControl('Start','Find someone','find-date','video','studio-start')+roomControl('Stop','Media preview','stop-preview','close','studio-stop',!(cameraLive()||micLive()||cameraStatus==='requesting'||micStatus==='requesting'))+roomControl('Location',locationLabel(),'home-area','pin');
 const ready='<div class="studio-video studio-partner"><div class="studio-video-label"><span>Other person</span><span>'+(connectionPhase==='disconnected'?'Disconnected':'Ready to start')+'</span></div><div class="studio-center studio-room-center"><div class="studio-wordmark">nitefall<span>.</span></div><h1>'+(connectionPhase==='disconnected'?'They disconnected.':'Ready to meet someone?')+'</h1><p>'+(localMatchMode?'Private local matchmaking test':'Anonymous local practice chat')+'</p>'+btn('Start','find-date','','video')+'</div><div class="studio-video-bottom">Leave anytime · 18+</div></div>';
 return '<main class="studio-home studio-lobby-page"><section class="studio-stage room-stage" aria-label="Chat lobby">'+ready+roomCameraTile()+'</section><section class="studio-bottom room-bottom">'+roomDock(controls,'<div class="room-footnote">Camera and microphone stay on your device.</div>')+roomChatWaiting('Chat','<div class="studio-chat-message"><span class="studio-chat-brand">n<span>.</span></span><div><strong>Nitefall</strong><p>'+esc(connectionNotice||'Press Start to meet someone nearby in the demo.')+'</p></div></div>')+'</section></main>';
}
function locationFields(compact=false){
 const pending=locationStatus==='requesting',gps=locationSource==='gps',manual=locationSource==='manual';
 const actions='<div class="location-actions"><button class="btn outline" type="button" data-action="enable-location" '+(pending?'disabled':'')+'>'+(pending?'Waiting…':gps?'Refresh GPS':'Use GPS (more accurate)')+'</button>'+((gps||manual||ipStatus==='error'||ipStatus==='outside'||ipStatus==='idle')?'<button type="button" class="text-button" data-action="use-ip" '+(ipStatus==='loading'||pending?'disabled':'')+'>'+((gps||manual)&&ipAnchor?'Use IP instead':ipStatus==='idle'?'Use IP location':'Retry IP lookup')+'</button>':'')+'</div>';
 return '<div class="form-grid"><div class="field full">'+(compact?'':'<strong>Location &amp; distance</strong>')+'<small class="small-muted">IP is used automatically for an approximate city. GPS is optional for more accurate nearby matching, or select your city manually. Your approximate IP location is provided by Cloudflare in the hosted beta or IP.SB in local testing.</small><div class="location-box"><div class="location-status">'+ic('pin')+'<div><strong>'+esc(locationTitle())+'</strong><span>'+esc(locationDetail())+'</span></div></div>'+actions+'</div><small class="small-muted">'+(compact?'DMV only · GPS optional. IP estimate is approximate.':'IP lookup uses IP.SB in private live testing and browser-side providers in the standalone simulation. Providers receive the lookup IP. Use IP, GPS or a supported city. GPS and manual locations are not sent to IP services.')+'</small></div><div class="field full city-picker"><label for="city-search">Search city</label><input id="city-search" name="citySearch" type="search" autocomplete="off" autocapitalize="words" maxlength="80" value="'+esc(cityQuery)+'" placeholder="e.g. College Park, Bethesda, Arlington" aria-controls="city-results"><div id="city-results" class="city-results" aria-label="Matching DMV cities" aria-live="polite">'+cityResults(cityQuery)+'</div></div><label class="field full">Maximum distance <b id="radius-val">'+prefs.radius+' miles</b><input type="range" name="radius" min="5" max="50" step="5" value="'+prefs.radius+'"><small class="small-muted">Both people must be within each other’s distance settings.</small></label></div>';
}
function onboarding(){
 return '<main class="page"><div class="panel onboard"><div class="eyebrow">18+ only</div><h1 class="form-title">Meet people nearby.</h1><p class="sub">DC, Maryland &amp; Virginia only. No account needed.</p><form id="onboard-form" novalidate>'+locationFields()+'<label class="check"><input name="adult" type="checkbox" '+(prefs.adult?'checked':'')+' required><span>I confirm I’m 18 or older. This prototype does not verify age or identity.</span></label><label class="check" style="margin-top:12px"><input name="rules" type="checkbox" '+(prefs.rules?'checked':'')+' required><span>I agree to respect others and understand that guests, chats and reports are simulated.</span></label><p class="error" id="form-error" role="alert" aria-live="polite"></p><div class="form-actions">'+btn('Cancel','back','outline')+'<button class="btn" type="button" data-action="onboard-next">'+(onboardPurpose==="edit"?'Done':'Start chatting')+'</button></div></form></div></main>';
}
function dateHeader(title){return '<div class="page-head"><div><div class="eyebrow">'+ic('pin')+' '+'Nearby · '+prefs.radius+' miles</div><h1>'+title+'</h1><p class="sub">'+(eventMode?'<span id="event-remaining">'+(fridayEvent().open?'Friday session':'Friday matching closed · Current chat can continue')+'</span>':'Practice mode · Available anytime')+' · 18+</p></div>'+demo('Fictional guests · Local camera &amp; microphone')+'</div>'}
function queueWaitText(){
 const seconds=Number.isFinite(queueStartedAt)?Math.max(0,Math.floor((Date.now()-queueStartedAt)/1000)):0;
 const elapsed=seconds<60?seconds+'s':Math.floor(seconds/60)+'m '+seconds%60+'s';
 return 'Waiting '+elapsed;
}
function queue(){
 const controls=roomControl('Stop','Cancel search','cancel','close','studio-stop')+roomControl('Location',locationLabel(),'home-area','pin');
 const states={searching:['Searching','Finding someone nearby…','Looking within '+prefs.radius+' miles.'],connecting:['Connecting','Connecting…','Preparing your match.'],waiting:['Searching','No one nearby yet.','Still looking automatically. Change your distance or stop anytime.'],reconnecting:['Reconnecting','Connection interrupted','Waiting for your network to return.'],cooldown:['Searching','One sec…','Taking a short pause. Searching resumes automatically.']};
 const [status,heading,detail]=states[connectionPhase]||states.searching;
 const searching='<div class="studio-video studio-partner"><div class="studio-video-label"><span>Other person</span><span class="studio-label-tools">'+networkQualityMarkup()+'<span>'+status+'</span></span></div><div class="studio-center studio-room-center"><div class="spinner"></div><h1>'+heading+'</h1><p>'+detail+'</p><small id="queue-wait-detail" style="color:#c0cada;font-size:12px">'+esc(queueWaitText())+'</small></div><div class="studio-video-bottom">'+(localMatchMode?'Private test · Real queue':'Demo search · No live users')+'</div></div>';
 return '<main class="studio-home studio-queue-page"><section class="studio-stage room-stage" aria-label="Searching nearby">'+searching+roomCameraTile()+'</section><section class="studio-bottom room-bottom">'+roomDock(controls)+roomChatWaiting('Chat',connectionLine(heading,connectionPhase))+'</section></main>';
}

function noResults(){return queue()}

const prompts=['What is your ideal weekend?','What’s one place in town you love?','What are you looking forward to this year?','What is your favorite way to spend an evening?'];
function date(){
 if(current?.live)return liveMatchView();
 const p=current;
 const controls=roomControl('Next','Meet someone else','next','next','studio-start')+roomControl('Stop','End chat','end','close','studio-stop')+roomControl('Report','Safety','report','flag');
 const messages=connectionLine(connectionPhase==='reconnecting'?(connectionNotice||'Reconnecting…'):(connectionNotice||'You’re connected to a demo guest. Say hi!'),connectionPhase)+chat.map(m=>'<div class="bubble '+(m.me?'me':'')+'">'+esc(m.text)+'</div>').join('');
 const partner='<div class="'+photo(p,'studio-video studio-date-partner')+'" aria-label="Still portrait of a fictional adult guest"><div class="studio-video-label"><span>Someone nearby</span><span class="studio-label-tools">'+networkQualityMarkup()+'<span class="'+(connectionPhase==='reconnecting'?'studio-reconnect-badge':'studio-active')+'">'+(connectionPhase==='reconnecting'?'Reconnecting':'Connected · Demo')+'</span>'+panelTool('call-options','volume','Partner volume and demo connection options')+'</span></div><div class="studio-date-info"><div><strong>Demo distance: '+esc(distanceBand(demoDistance(p)))+'</strong><small>Fictional guest · Still photo</small></div></div></div>';
 return '<main class="studio-home studio-date-page"><section class="studio-stage room-stage" aria-label="Simulated video chat">'+partner+roomCameraTile()+'</section><section class="studio-bottom room-bottom">'+roomDock(controls,'<div class="room-footnote">No time limit. Click Next or Stop whenever you want. Your media stays local.</div>')+'<section class="studio-chat room-chat-active" aria-label="Demo chat"><div class="studio-chat-head"><strong>Chat</strong>'+roomSessionNote()+'</div><div class="chat studio-date-messages" id="chat" aria-live="polite">'+messages+'</div><form class="chat-form studio-chat-form" id="chat-form"><input class="chat-input" name="message" aria-label="Demo message" placeholder="Write a message..." maxlength="300" required '+(connectionPhase==='reconnecting'?'disabled':'')+'><button type="button" data-action="chat-submit" aria-label="Send demo message" '+(connectionPhase==='reconnecting'?'disabled':'')+'>'+ic('send')+'</button></form><div class="studio-chat-disclaimer">Scripted demo replies · No real person is connected</div></section></section></main>';
}
let renderedGuestId=null;
function focusIdentity(el){if(!el)return null;return {id:el.id,action:el.dataset?.action,name:el.getAttribute?.('name'),tag:el.tagName}}
function findFocus(root,identity){
 if(!identity||!root?.querySelectorAll)return null;
 const candidates=Array.from(root.querySelectorAll('button,input,textarea,select,a,summary,[tabindex]'));
 return candidates.find(el=>!el.disabled&&((identity.id&&el.id===identity.id)||(identity.action&&el.dataset?.action===identity.action)||(identity.name&&el.tagName===identity.tag&&el.getAttribute('name')===identity.name)))||null
}
function render(){
 if(localMatchMode&&liveBanNotice)page='banned';
 const root=$('#app'),active=document.activeElement,focus=root?.contains?.(active)?focusIdentity(active):null;
 const sel=active&&typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd]:null;
 const oldInput=root?.querySelector?.('#chat-form input[name="message"]');
 const draft=page==='date'&&current&&renderedGuestId===current.id?oldInput?.value||'':'';
 if(!cameraPage()){if(cameraStream||cameraStatus==='requesting')stopCamera();if(micStream||micStatus==='requesting')stopMic();}let content=page==='banned'?liveBanScreen():page==='home'?home():page==='onboard'?onboarding():page==='queue'?queue():page==='date'?date():page==='none'?noResults():page==='service'?serviceScreen():page==='lobby'?lobby():page==='reservation'?reservation():home();$('#app').innerHTML='<div class="shell app-shell '+(['home','banned'].includes(page)?'near-shell':(['lobby','queue','date','none','service'].includes(page)?'room-shell':'account-shell'))+'"><a class="nitefall-skip" href="#nitefall-controls">Skip to controls</a>'+nav()+content+foot()+'</div>';if(page==='date'&&$('#chat'))$('#chat').scrollTop=$('#chat').scrollHeight;attachCamera();attachRemoteMedia();syncLiveMedia();paintMicLevel();applyPartnerVolume();applyExpandedTile();
 renderedGuestId=page==='date'&&current?current.id:null;
 const newInput=root?.querySelector?.('#chat-form input[name="message"]');if(newInput&&draft)newInput.value=draft;
 if(focus&&!$('#dialog').open){const next=findFocus(root,focus);if(next){try{next.focus({preventScroll:true});if(sel&&next.setSelectionRange)next.setSelectionRange(...sel)}catch{}}else if(focus.action&&['next','start','demo-start','find-date','end','cancel'].includes(focus.action)){$('#nitefall-controls')?.focus?.({preventScroll:true})}}
}
let matchGeneration=0;
function cancelMatchTimer(){matchGeneration++;clearTimeout(waitTimeout);waitTimeout=null}
function scheduleMatch(callback,delay){cancelMatchTimer();const generation=matchGeneration;waitTimeout=setTimeout(()=>{if(generation!==matchGeneration)return;waitTimeout=null;callback()},delay)}
let lastMatchActionAt=-Infinity;
function allowMatchAction(action){
 if(!['demo-start','start','enter-event','find-date','next','restart','keep-waiting'].includes(action))return true;
 if(action==='next'&&(page!=='date'||connectionPhase!=='connected'))return false;
 if(['start','demo-start','enter-event','find-date'].includes(action)&&(['queue','date','service'].includes(page)||dialogContext))return false;
 if(action==='keep-waiting'&&page!=='queue')return false;
 const now=Date.now();if(now-lastMatchActionAt<400)return false;lastMatchActionAt=now;return true
}
function stop(reason='leave'){leaveLiveQueue(reason);queueStartedAt=null;waitMetricStart=null;autoMediaStart=null;recordOutcome('Left');cancelMatchTimer();current=null;chat=[];connectionPhase='idle';connectionNotice='';expandedTile=''}
function go(p,reason='leave'){if(localMatchMode&&liveBanNotice)p='banned';if(p==='home'||p==='banned'){stopCamera();stopMic()}if(page==='onboard'&&p!=='onboard'){if(editingSnapshot){prefs=editingSnapshot;editingSnapshot=null}if(locationStatus==='requesting'){locationRequest++;locationStatus='idle';locationMessage=''}}stop(reason);page=p;render();window.scrollTo({top:0,behavior:'instant'})}
function matchingAllowed(){
 // The server always enforces availability, even before the first UI sync.
 if(localMatchMode)return !liveSchedule||(liveSchedule.matchingOpen&&scheduleNow()<liveSchedule.openUntil);
 return !eventMode||fridayEvent().open
}
function endClosedSearch(message='Friday sessions are open from 8–10 PM Eastern.'){
 closeDialog();pendingStartPurpose=null;eventMode=false;
 stopCamera();stopMic();go('home','stop');notify(message)
}
function start(keepWaiting=true,reason='leave'){
 if(localMatchMode&&liveBanNotice){openLiveBan();return}
 if(page==='service')return;
 if(!matchingAllowed()){if(localMatchMode){endClosedSearch();return}eventMode=false;go('home');notify('Friday sessions are open from 8–10 PM Eastern. You can practice anytime.');return}
 if(page==='onboard'&&editingSnapshot){prefs=editingSnapshot;editingSnapshot=null}
 if(!approved||!locationAnchor){beginFlow(eventMode?'event':'practice');return}
 if(localMatchMode&&!liveMediaConsent){requestLiveMediaConsent(keepWaiting);return}
 if(!mediaReady()){
  if(!rememberedMediaAccess){openCameraGate(keepWaiting);return}
  if(autoMediaStart)return;
  if(page==='queue'||page==='date'||!cameraPage())go('lobby');
  autoMediaStart={keepWaiting};
  enablePreviewMedia();return
 }
 if(!rememberedMediaAccess){rememberedMediaAccess=true;writeLocal(mediaConsentKey,true)}
 const carriedWait=page==='queue'?waitMetricStart:null,carriedQueue=page==='queue'?queueStartedAt:null;go('queue',reason);queueStartedAt=Number.isFinite(carriedQueue)?carriedQueue:Date.now();if(!localMatchMode)beginMetricWait(carriedWait);connectionPhase=networkAvailable()?'searching':'reconnecting';render();
 if(localMatchMode){liveQueueJoin();return}
 if(!networkAvailable())return;
 scheduleMatch(()=>attemptMatch(keepWaiting),900)
}
function attemptMatch(keepWaiting=true){
 if(page!=='queue'||dialogContext==='location')return;
 if(!matchingAllowed()){eventMode=false;go('home');notify('The Friday session has ended.');return}
 if(!networkAvailable()){connectionPhase='reconnecting';render();return}
 if(!mediaReady()){openCameraGate(keepWaiting);return}
 const eligible=pool();
 if(!eligible.length){connectionPhase='waiting';render();scheduleMatch(()=>attemptMatch(true),8000);return}
 connectionPhase='connecting';render();
 scheduleMatch(()=>{
  if(page!=='queue'||dialogContext==='location')return;
  if(!matchingAllowed()){eventMode=false;go('home');notify('The Friday session has ended.');return}
  if(!networkAvailable()){connectionPhase='reconnecting';render();return}
  if(!mediaReady()){openCameraGate(keepWaiting);return}
  const available=pool();if(!available.length){attemptMatch(keepWaiting);return}
  finishMetricWait();queueStartedAt=null;current=demoTransport.choose(available);seen.push(current.id);resultRecorded=false;muted=!micLive();camera=cameraLive();chat=demoTransport.greeting();promptIndex=0;connectionPhase='connected';connectionNotice='';page='date';render()
 },850)
}
function connectionInterrupted(simulated=false){
 if(localMatchMode){liveConnectionLost();return}
 if(page!=='queue'&&page!=='date')return;
 cancelMatchTimer();connectionPhase='reconnecting';connectionNotice=simulated?'Testing a temporary interruption (demo).':'Network lost. Waiting for your connection to return.';render();
 if(simulated||networkAvailable())scheduleMatch(resumeConnection,1400)
}
function resumeConnection(){
 if(localMatchMode){if(page==='queue'&&connectionPhase==='reconnecting'&&liveSocket?.connected&&dialogContext!=='location')start(true);return}
 if(!networkAvailable()||connectionPhase!=='reconnecting')return;
 if(page==='date'&&current){connectionNotice='Reconnected to your demo guest.';connectionPhase='connected';render()}
 else if(page==='queue'&&dialogContext!=='location')start(true)
}
function simulateDisconnect(){
 if(page!=='date'||!current)return;
 closeDialog();go('lobby');connectionPhase='disconnected';connectionNotice='The other person disconnected (demo).';render()
}

function dialogContents(html){
 const d=$('#dialog'),active=document.activeElement,identity=d.contains?.(active)?focusIdentity(active):null,sel=active&&typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd]:null;
 d.innerHTML='<button class="dialog-close" aria-label="Close dialog" data-action="close">'+ic('close')+'</button>'+html;
 const heading=d.querySelector?.('h2');if(heading){if(!heading.id)heading.id='dialog-heading';d.setAttribute('aria-labelledby',heading.id)}
 if(d.open&&identity){const next=findFocus(d,identity);if(next)try{next.focus({preventScroll:true});if(sel&&next.setSelectionRange)next.setSelectionRange(...sel)}catch{}}
}
let modalReturnFocus=null;
function openModal(){
 const d=$('#dialog');if(d.open)return;
 modalReturnFocus=focusIdentity(document.activeElement);
 if(typeof d.showModal==='function')d.showModal();
 else{d.setAttribute('open','');d.open=true;d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');$('#app')?.setAttribute('inert','');d.querySelector?.('button')?.focus?.()}
}
function dialog(html){dialogContents(html);openModal()}
let policyTab='safety',policyFromAge=false;
function policyContents(){
 const safety=policyTab==='safety';
 const safetyBody='<div class="policy-notice"><h3>18+ only</h3><p>Nitefall is designed for adults. This demo uses self-confirmation, not age verification. '+(localMatchMode?'Private tests connect invited adults. Location and age are self-confirmed, and no staffed moderation team is available.':'All guests and their locations are fictional; there are no live conversations or real moderation staff.')+'</p><div class="policy-actions">'+btn('Request intimate content removal','support:removal','outline')+btn('Check request status','request-status','outline')+'</div></div>'+
 '<section><h3>Community guidelines</h3><ul><li>No nudity, sexual acts, sexual exploitation or requests for sexual images.</li><li>No harassment, hate speech, threats, bullying or coercion.</li><li>No impersonation, scams, spam, requests for money or deceptive AI-generated video.</li><li>No automated bots, scraping, harvesting other users’ information or circumventing safety controls.</li><li>Respect boundaries. Do not pressure anyone to stay, share personal details or meet in person.</li><li>Do not record, screenshot or distribute someone else’s chat without their consent.</li><li>If you suspect someone is under 18, end the chat and report them.</li></ul></section>'+
 '<section><h3>Stay safe when meeting people</h3><p>Keep your full name, phone number, exact address, school or workplace details private. A nearby location does not mean a person is trustworthy. If you choose to meet offline, use a public place and tell someone you trust.</p></section>'+
 '<section><h3>Leave, report or block</h3><ul><li><strong>Next:</strong> leave a conversation and find another guest.</li><li><strong>Stop:</strong> end your conversation and turn off your camera and microphone.</li><li><strong>Report:</strong> '+(localMatchMode?'end the conversation immediately, turn off your devices, and choose a reason to submit within two minutes. Reports are saved for private review. You can block without reporting, or report and block. Blocks prevent both existing anonymous sessions from matching again. Administrators may impose temporary or indefinite restrictions on existing anonymous sessions.':'choose a reason during a chat and optionally block that guest. This leaves the demo conversation; blocking prevents future matches with that fictional guest on this browser.')+'</li></ul><p>Reports do not notify police or emergency services. There is no staffed moderation team. If you are in immediate danger, contact local emergency services.</p><p>Blocked demo guests: <strong>'+blocked.length+'</strong></p></section>'+
 '<section><h3>Request intimate content removal</h3><p>Anyone can access the request preview without signing in. Do not upload or send intimate or illegal material through this demo.</p><div class="policy-actions">'+btn('Removal request','support:removal','outline')+'</div></section>'+
 '<section><h3>Before a public launch</h3><p>'+(localMatchMode?'Private reports, blocks and session bans are implemented; effective age assurance, staffed review, stronger abuse prevention and appeals are still required before public launch.':'A live 18+ service needs effective age assurance, abuse prevention, human review, enforcement and a real reporting system. These are not implemented in this prototype.')+'</p></section>';
 const privacyBody='<div class="policy-notice"><h3>No account needed</h3><p>Nitefall does not ask for your name or email; the hosted beta uses Cloudflare email access before Nitefall opens. '+(localMatchMode?'Invited adult testers can connect to each other.':'It does not connect you to real guests.')+' Here is what actually happens to your data. Private live testing collects aggregate browser-reported connection outcomes and setup times in server memory until restart, without storing IP addresses, media or ICE candidates for diagnostics.</p><div class="policy-actions">'+btn('Request intimate content removal','support:removal','outline')+btn('Privacy request status','request-status','outline')+'</div></div>'+
 '<section><h3>Location</h3><p>In private live testing, Nitefall requests an approximate city from IP.SB after the anonymous session connects. For the configured development ngrok tunnel, the backend uses the proxy-observed public IP; on development localhost, IP.SB estimates the server computer’s public IP. Hosted beta uses Cloudflare\'s approximate IP location headers, with manual city and optional GPS as fallbacks; it does not forward visitor IPs to IP.SB. IP.SB receives the lookup IP only in development. Nitefall caches only the resulting approximate city for up to 30 minutes per anonymous session in server memory. The standalone simulation uses browser-side ipapi.co and IP.SB if available. GPS and manually selected cities are not sent to those IP services. IP estimates are not used to authenticate users or verify residency. IP location can be wrong. You can manually choose a supported DMV city and distance, or allow your browser to obtain GPS location. The Location popup explains the data involved and allows you to retry IP, choose a city manually, or use GPS with your browser’s permission. GPS and manual selection override the default IP estimate. Selecting a city manually does not send that city to the IP service. Coordinates are rounded and not sent to either IP provider or other guests. '+(localMatchMode?'The backend validates the selected city, or checks rounded browser-reported GPS coordinates against its supported city list; IP mode uses a server-derived city center. Matching location, radius and source are held in active matchmaking memory. The private admin sees source only during active searches or calls, not coordinates.':'Matching location is kept in page memory.')+' The displayed city is approximate, not an address lookup. IP estimates, manual city selection and browser-reported GPS do not verify physical location. Your chosen distance is saved locally.</p></section>'+
 '<section><h3>Camera and microphone</h3><p>Access starts only with your permission. An enabled camera and microphone are required before each new demo chat. After both have been enabled, Nitefall remembers that setup on this browser and requests access again only when you choose to enable devices or start a chat. Your browser controls whether another permission prompt is required. Clear saved demo data to reset Nitefall’s remembered setup. You can mute your microphone during a chat. Turning off or disconnecting your camera ends the chat. Your selected devices and partner volume settings are held only for this open page. '+(localMatchMode?'Your preview stays local. After you consent and match, WebRTC sends camera and microphone media to the matched browser. The hosted Cloudflare beta relays encrypted media through Cloudflare TURN; the local STUN-only test uses direct connections and may reveal your public IP to your partner. Cloudflare receives network information. The server relays signaling but does not record the call. A partner could record or copy what you share.':'Camera video and microphone input remain on your device for the local preview and mic check; the prototype does not upload or record them.')+' You can turn them off here or in the room. To remove permissions altogether, use your browser’s site settings.</p><div class="policy-actions">'+btn('Turn off camera &amp; mic','policy-media-off','outline')+'</div></section>'+
 '<section><h3>Age assurance</h3><p>This prototype uses only an adult self-confirmation checkbox; it does not verify age or identity, collect verification selfies or request identity documents. Before public live matchmaking, Nitefall plans to evaluate and implement effective age assurance with appropriate alternatives, secure expiring guest sessions, limited retention and a finalized provider disclosure. No age-assurance provider is connected.</p></section>'+
 '<section><h3>Chat, reports and blocks</h3><p>'+(localMatchMode?'During private testing, text messages pass through the Nitefall server to the matched browser. It does not archive messages; the recipient can copy or retain them. The report database stores reason, report and match references, both pseudonymous session IDs, timestamps and review status. Blocks store the two session IDs and creation time, not the reason or media; either direction prevents matchmaking while the sessions remain valid. Administrative restrictions store a session ID, reason, creation time, optional expiry and lift time. They apply to an existing session, not a verified identity. No transcript or recording is attached. Consented video and audio use WebRTC; hosted beta calls require Cloudflare TURN relay.':'Chat replies and guest identities are simulated. Messages and report details are not sent to another person or stored by a Nitefall server.')+' Messages are cleared in the interface when you leave the chat. Blocked demo guest IDs are saved in this browser. Demo report, privacy and content-removal previews create reference codes, types and timestamps held only in the current page session. Live test reports are stored in PostgreSQL and pending review; automatic deletion and a finalized retention policy are not implemented.</p></section>'+
 '<section><h3>Text reminders</h3><p>Submitting your number with consent saves only its last four digits and the event time in this browser. The full number is not stored by this prototype, and no real text is sent. A live SMS service would require separate consent and a secure delivery system.</p></section>'+
 '<section><h3>Manage your data</h3><p>This demo saves your distance preference, reminder details, blocked guest IDs and previous device-access setup in local browser storage. Optional product metrics store only local aggregate demo statistics when enabled. Clearing demo data resets these, clears session state and turns off camera and mic. It does not revoke browser permissions; IP lookup runs again when you reload or next open the Location popup.</p><div class="policy-actions">'+btn('Clear saved demo data','reset-confirm','outline')+'</div></section>'+
 '<section><h3>Privacy policy scope</h3><p>This prototype privacy policy describes the private test and HTML demo; it is not a finalized public policy. Your browser or hosting provider may process technical data independently. A live release needs a finalized policy identifying the operator, recipients, retention periods, applicable privacy rights and a verified contact channel. No production privacy or security guarantee is made.</p><p>See Legal &amp; support for cookies, SMS terms and privacy requests. Terms acceptance is recorded for this page session only, and no server receives it. A campaign code in a referral link is read for the current page. If you enable optional product metrics, aggregate simulated match counts by campaign, rounded matching times and distinct Friday event dates may be saved in browser storage. Nothing is sent to an analytics service. Private live testing also collects operational analytics on the Nitefall server: anonymous session IDs by Eastern calendar day, coarse mobile/desktop categories, aggregate approximate search areas, matchmaking wait and duration totals, and concurrency. No raw user-agent, IP address, GPS coordinates, or chat content are stored in analytics. Analytics records are retained for up to 42 calendar days while the server is running. These server-side measurements are separate from optional local demo metrics; clearing local metrics does not delete server records. Rate limits use anonymous session IDs and server-wide counters. The private dashboard retains recent rejected action types, reasons, timestamps and known anonymous session IDs in server memory for up to 60 minute buckets; counters reset when the server restarts. No message content, IP addresses or fingerprints are recorded in these security counters. You can turn measurement off, export the aggregate summary, or delete it.</p><div class="policy-actions">'+btn('Privacy request','support:privacy','outline')+btn('Product metrics','metrics-open','outline')+'</div></section>';
 const legalBody='<div class="policy-notice"><h3>Legal &amp; support</h3><p>Prototype terms · Draft dated December 24, 2026 · Version '+LEGAL_VERSION+'. These pages describe the demonstration and proposed live-service policies. Expand a section to read it. The operator identity, support contacts, actual operational procedures and live-service terms must be finalized before public launch. Nothing here represents completed legal compliance or staffed services.</p></div>'+
 '<details open><summary>Terms of Service</summary><div class="policy-detail"><h3>Eligibility and use</h3><p>Nitefall is an 18+ demonstration for exploring local video chat in the DMV. By starting a demo session, you agree to these prototype terms and the community guidelines. If you are under 18 or do not agree, do not start or submit a phone number. Access requires a supported city selection; your actual location is not verified.</p><h3>Acceptable use</h3><p>Use your own device and only information you have permission to provide. Do not use the demo for unlawful activity, exploitation, harassment, impersonation, fraud, unauthorized recording, accessing other users’ data, or interfering with the service or its security. Do not attempt to bypass safety restrictions.</p><h3>Service availability and limitations</h3><p>'+(localMatchMode?'Private invited testers can exchange video, audio and messages, and submit a real report. Blocking and administrator-managed bans are available for existing anonymous sessions; staffed moderation remains unimplemented.':'Guest profiles, conversations and reporting are simulated. Device access is local; no live matchmaking or text delivery is offered.')+' The prototype may be changed, interrupted or withdrawn. It does not guarantee safety, availability, location accuracy or security. Nothing in these draft terms is intended to waive rights that cannot lawfully be waived.</p><h3>Changes and enforcement</h3><p>Do not continue using a changed version if you disagree with its terms. Fictional demo blocks apply only in the current browser. Private live-test bans restrict existing anonymous sessions; a public service would need stronger enforcement, appeals and a documented process for complaints and disputes.</p></div></details>'+
 '<details><summary>Child Safety Policy</summary><div class="policy-detail"><h3>Adults only</h3><p>Children and teenagers under 18 may not participate. The demo relies on a self-confirmation checkbox rather than verified age. Do not share data about minors, solicit sexual content, groom, exploit or endanger them.</p><h3>Suspected underage or exploitative behavior</h3><p>End the chat immediately and use Report. Do not download, screenshot, forward or collect potentially illegal intimate material. Demo reports do not reach a safety team. For genuine concerns about online child sexual exploitation, use the <a href="https://www.missingkids.org/gethelpnow/cybertipline" target="_blank" rel="noopener noreferrer">NCMEC CyberTipline</a>. Contact local emergency services for immediate danger.</p><h3>Before live access</h3><p>Age assurance, trained moderation, abuse response, legally required reporting and preservation procedures, and protections against underage access must be implemented. The demo is not a substitute for those safeguards.</p></div></details>'+
 '<details><summary>Cookie &amp; Storage Policy</summary><div class="policy-detail"><h3>What is stored</h3><p>The supplied HTML does not set tracking or advertising cookies. '+(localMatchMode?'The private backend sets an essential HttpOnly session cookie with a seven-day expiry (Secure over HTTPS). It stores the credential hash, session ID and timestamps in PostgreSQL. Clearing demo preferences does not remove this server cookie; clearing site data removes it from this browser, not immediately from the database.':'')+' It uses browser local storage under nitefall-anonymous-demo-v1 for the selected distance, blocked demo guest IDs, and the last four reminder-phone digits and event time. The separate nitefall-media-access-v1 setting remembers successful camera and microphone setup. The optional nitefall-product-metrics-v1 setting stores consent and aggregate demo measurements; it can be cleared in Privacy. It does not use advertising analytics in the supplied code.</p><h3>Your choices</h3><p>Open Privacy to clear saved demo data, or clear site data in your browser settings. Storage remains on this browser until reset, browser deletion or other browser storage limits apply. Clearing storage does not revoke device permissions. A hosting provider or external IP location provider may have separate data practices.</p><div class="policy-actions">'+btn('Manage saved data','policy-privacy','outline')+'</div></div></details>'+
 '<details><summary>Contact &amp; Support</summary><div class="policy-detail"><h3>Prototype feedback</h3><p>There is no staffed Nitefall support inbox, live abuse queue or verified privacy-request address in this demo. The optional feedback form prepares a draft in memory; no feedback is submitted or stored. If you open an email draft, your email client handles it. For prototype feedback use the channel through which you received the demo. Do not send identifying documents, exact location, phone numbers or sensitive images through that channel.</p><h3>Safety and privacy requests</h3><p>'+(localMatchMode?'Report saves a real private-test complaint in PostgreSQL, pending review. No staffed response channel is available.':'Use the Report control to demonstrate reporting; it does not send a complaint.')+' Privacy provides working media and local-data controls. Before public release, Nitefall must publish verified contact details for support, privacy requests, abuse complaints, security vulnerability disclosures and appropriate removal requests, with real response processes.</p><div class="policy-actions">'+btn('Community guidelines','policy-safety','outline')+btn('Privacy controls','policy-privacy','outline')+btn('Preview service states','service-preview-menu','outline')+btn('Beta feedback','feedback-open','outline')+btn('Contact Nitefall','support:contact','outline')+'</div></div></details>'+
 '<details><summary>SMS Reminder Terms</summary><div class="policy-detail"><h3>Optional reminders</h3><p>Use the text reminder form only if you are 18 or older; enter a fictional number in this prototype. The checkbox demonstrates consent for one reminder for the selected Friday event, intended ten minutes before the session. Consent is optional and is not a condition of entering the demo. No SMS is sent and no paid subscription is created.</p><h3>Data and cancellation</h3><p>Only the last four digits and event time are saved locally. Cancel through Text me a reminder → Cancel reminder, or clear saved demo data in Privacy. The prototype does not retain the full phone number or send it to an SMS provider.</p><h3>Future real SMS</h3><p>A live reminder program would send one scheduled event reminder for each opt-in; message and data rates may apply. Reply STOP to opt out or HELP for assistance once a verified sender is connected. Consent is not required to use Nitefall. In this demo no SMS sender, STOP or HELP handler is active; cancel the reminder through Text me a reminder or clear saved data. Before launch, configure the verified sender, document consent, test opt-out/help handling, suppression and delivery, and publish the actual contact details.</p></div></details>' +
 '<details><summary>Safety &amp; liability limitations</summary><div class="policy-detail"><h3>Personal responsibility</h3><p>Nitefall is a tool for meeting people, not an endorsement of any participant. A nearby match, camera preview or future age check does not establish that a person is safe, trustworthy or accurately representing themselves. Do not send money, disclose sensitive information or arrange unsafe meetings.</p><h3>Limitations and preserved rights</h3><p>The demo is supplied as available, without a promise of uninterrupted operation, accurate matching, security or fitness for a particular purpose. To the extent permitted by applicable law, the operator intends to limit liability for losses arising from misuse by other participants, third-party services, or offline interactions. This does not exclude obligations or remedies that cannot legally be waived, including liability where exclusion is prohibited. Final live-service limitations, any cap and exceptions require legal review.</p></div></details>' +
 '<details><summary>Moderation, bans &amp; appeals</summary><div class="policy-detail"><h3>Rules and enforcement</h3><p>Prohibited conduct includes harassment, threats, hate, scams, sexual content, child exploitation, unwanted recording, impersonation and attempts to evade enforcement. A future live service should use proportionate measures such as warnings, temporary restrictions, removal from a chat and permanent bans. Serious safety violations may require immediate restrictions and lawful reporting.</p><h3>Reports and appeals</h3><p>Users should be able to leave, report and block without confronting a harmful participant. Moderation decisions should be logged, reviewed by authorized personnel and subject to an appropriate appeal process. Do not submit false reports or evade restrictions. '+(localMatchMode?'Private-test reports, session blocks and administrator-managed session restrictions are stored in the database. Restrictions may be temporary or indefinite for the existing session. They do not establish identity. Appeals are simulated; there is no staffed queue.':'Reports and appeals in this demo are simulations; there is no staffed queue or real enforcement.')+' A functioning report and appeal channel is required before public operation.</p></div></details>' +
 '<details><summary>Recording, screenshots &amp; consent</summary><div class="policy-detail"><h3>Respect private conversations</h3><p>Do not record audio or video, take screenshots, livestream, redistribute or otherwise capture another participant without their informed permission and any additional consent required by law. Do not threaten to disclose a conversation or intimate material. Never capture, download or forward suspected child sexual abuse material.</p><h3>Service recording</h3><p>The current HTML does not record or transmit your camera or microphone. A live service must disclose any monitoring or recording before it occurs, implement a lawful consent mechanism where required, and explain retention and access. Nitefall cannot guarantee that another user will not use external recording software or a separate device. In Maryland and other jurisdictions, audio interception and recording can require the consent of all participants; legal review is required before implementing monitoring.</p></div></details>' +
 '<details><summary>Nonconsensual intimate content removal</summary><div class="policy-detail"><h3>Zero tolerance</h3><p>Sharing or threatening to share intimate images or video without consent, including manipulated or synthetic depictions, is prohibited. Leave the chat and use Report if safe to do so. Do not acquire or redistribute sensitive images to support a complaint.</p><h3>Removal process for live service</h3><p>Before launch, Nitefall must assess its obligations under the TAKE IT DOWN Act and establish a clearly accessible, secure removal-request process if covered. That process should provide a way for an affected person or authorized representative to identify the material and submit the necessary notice, receive a reference number, and receive appropriate status updates. Covered platforms must act on valid requests within 48 hours, including removal of known identical copies. The current demo does not host real user content or accept actual removal requests. No live removal inbox is operational.</p><div class="policy-actions">'+btn('Preview removal request','support:removal','outline')+'</div><p>Official resources: <a href="https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act" target="_blank" rel="noopener noreferrer">FTC compliance guidance</a> · <a href="https://www.takeitdown.ftc.gov/" target="_blank" rel="noopener noreferrer">FTC removal complaints</a>.</p></div></details>' +
 '<details><summary>Data retention &amp; deletion</summary><div class="policy-detail"><h3>What the prototype retains</h3><ul><li>Approximate IP lookup results, rounded GPS or manual-city information, and active session state: in page memory; discarded when this page session ends or demo data is reset.</li><li>Distance preference, locally blocked fictional guest IDs, reminder time and last four digits, previous media setup, and optional aggregate demo measurements: retained in browser storage until reset, browser deletion or storage eviction. Local Friday dates are limited to the most recent 52 measured events.</li><li>Chat messages are cleared when leaving a chat; no server-side chat archive or media recording exists. '+(localMatchMode?'Anonymous session, report, block and ban records are stored in PostgreSQL. Blocks and bans are tied to session IDs, not permanent identifiers; an expired or replaced session is not the same identity. Session credentials expire after seven days; automatic database deletion and finalized report and ban retention are pending.':'Reports are simulated.')+'</li><li>Full reminder phone number: processed in the form but not retained in the demo\'s saved data or transmitted to an SMS provider.</li></ul><p>External IP lookup providers and hosting infrastructure may keep records according to their own policies.</p><h3>Before live release</h3><p>Set documented, purpose-specific retention periods for security logs, coarse location, age-assurance outcomes, consent records, reminder subscriptions, reports and enforcement records. Collect the minimum necessary, limit access and delete or de-identify data when its purpose ends, subject to legal preservation requirements. Publish actual schedules and privacy-rights request procedures for the production service. The prototype cannot delete information held by independent providers.</p><div class="policy-actions">'+btn('Privacy request','support:privacy','outline')+'</div></div></details>' +
 '<details><summary>Law enforcement &amp; legal requests</summary><div class="policy-detail"><h3>Legal process and privacy</h3><p>A live Nitefall operator should verify the requester, authority, jurisdiction and scope of each request; obtain legal review where appropriate; disclose only information lawfully required or permitted; and maintain an access-restricted request log. Preservation requests and urgent threats to life or safety require documented escalation and applicable legal procedures. Users must not expect absolute anonymity or immunity from lawful disclosure.</p><h3>Child protection obligations</h3><p>Qualifying providers must report specified apparent child exploitation offenses to NCMEC when the statutory knowledge standard is met, and comply with applicable preservation obligations. See <a href="https://uscode.house.gov/us/usc/119-124/t18/s2258A/" target="_blank" rel="noopener noreferrer">18 U.S.C. § 2258A</a> and the <a href="https://www.missingkids.org/gethelpnow/cybertipline" target="_blank" rel="noopener noreferrer">CyberTipline</a>. The demo has no production records or operational law-enforcement request channel. Contact emergency services directly if someone is in immediate danger.</p></div></details>' +
 '<details><summary>Copyright &amp; DMCA</summary><div class="policy-detail"><h3>Respect intellectual property</h3><p>Do not use Nitefall to share works, images, broadcasts or other material that you do not have the right to use. Report suspected infringement through the future designated copyright channel; do not publish private or infringing material in a complaint.</p><h3>Notice and counter-notice</h3><p>Before hosting user content, the operator should determine which copyright safe-harbor provisions apply, register and publish a designated agent when appropriate, and establish procedures for compliant infringement notices, counter-notices, timely removal or restoration, and repeat infringers. No DMCA agent is designated or represented as operational in this demo. Official requirements and forms are available through the <a href="https://www.copyright.gov/512/" target="_blank" rel="noopener noreferrer">U.S. Copyright Office</a>.</p></div></details>' +
 '<details><summary>Security &amp; vulnerability disclosure</summary><div class="policy-detail"><h3>Responsible reporting</h3><p>Do not access other users or their information, collect credentials, disrupt services, exploit production systems, or disclose vulnerabilities in ways that could expose people to harm. If you identify a possible vulnerability, stop testing, avoid accessing or copying personal information, and use a verified private security contact once one is established. Do not submit secrets, real user records or illegal material through demo feedback.</p><h3>Production safeguards</h3><p>Before launch, publish an authorized testing scope, private vulnerability intake, triage and remediation process, and rules for coordinated disclosure. Maintain security logging, access controls, patching, incident response and applicable breach-notification procedures. This prototype has no live vulnerability intake or bug-bounty program. No blanket authorization, reward or guarantee of security is offered.</p></div></details>' +
 '<details><summary>Advertising &amp; sponsorships</summary><div class="policy-detail"><h3>Current demo</h3><p>The supplied HTML does not run an advertising network, sell advertising data or charge users. No sponsors are represented as active.</p><h3>Future advertising</h3><p>Any paid placement or sponsorship should be clearly identified as advertising. Before enabling ad partners, explain relevant data collection, sharing, purposes, choices and any applicable consent or opt-out rights. Nitefall should not sell precise location or use intimate conversation content for advertising. Production privacy terms must reflect actual integrations, and applicable restrictions on sensitive information and minors must be respected.</p></div></details>' +
 '<details><summary>Disputes, governing law &amp; changes</summary><div class="policy-detail"><h3>Contact and resolution</h3><p>For prototype questions, use the channel where the demo was provided. Before public launch, the operator must publish an accurate legal entity name, business contact and complaint process. A live complaint process should provide reasonable acknowledgment and review and preserve users\' applicable legal and regulatory remedies.</p><h3>Governing law and venue</h3><p>Final jurisdiction, venue and dispute procedures will depend on the operator\'s legal entity and applicable consumer law. These draft terms do not establish mandatory arbitration, a class-action waiver, an exclusive court, or a specific governing jurisdiction. No provision is intended to restrict nonwaivable rights. Material changes to live terms should be identified, dated and presented for renewed agreement where appropriate.</p></div></details>' +
 '<details><summary>About Nitefall</summary><div class="policy-detail"><p><strong>An Omegle alternative for people in your area.</strong></p><p>Nitefall is an independent 18+ local video chat concept for DC, Maryland and Virginia. Meet people nearby without a profile or account. Initial sessions are Fridays from 8–10 PM Eastern; live launch and future availability are not yet announced. Nitefall is not affiliated with Omegle.</p><h3>Operator information</h3><p>This is an independent prototype. The registered business name, jurisdiction, business address and verified public contact will be supplied before live launch; no corporate registration or endorsement is claimed.</p></div></details>' +
 '<details><summary>Frequently asked questions</summary><div class="policy-detail"><h3>Do I need an account?</h3><p>No profile or login is needed in this demo. Adults must confirm eligibility and accept the rules.</p><h3>How does matching work?</h3><p>Choose a DMV city and distance, enable your devices, and start. Prototype matching uses fictional guests within both search distances and automatically retries when nobody is available. Real matchmaking needs a backend.</p><h3>When is Nitefall open?</h3><p>'+(localMatchMode?'The server opens new matches Fridays, 8–10 PM Eastern; invited private testers can use a temporary administrator override. Existing conversations can continue after closing.':'The planned initial sessions are Fridays, 8–10 PM Eastern. Standalone simulation practice is available anytime.')+'</p><h3>Does my camera connect to anyone?</h3><p>Not yet. Local preview and microphone input work with browser permission, but there are no real video calls. Next and Stop leave the simulated conversation.</p><h3>How do I get a reminder?</h3><p>Use Text me a reminder. The planned reminder arrives 10 minutes before the event; the prototype does not send texts.</p></div></details>' +
 '<details><summary>Accessibility</summary><div class="policy-detail"><p>Nitefall aims to support keyboard navigation, visible focus, labelled inputs, responsive layouts and understandable status messages. These are design goals, not a claim of full accessibility conformance. If a feature is difficult to use, submit the accessibility inquiry preview. A real support channel, accessibility testing with assistive technologies and a review before public launch are planned.</p><div class="policy-actions">'+btn('Report accessibility issue','support:accessibility','outline')+'</div></div></details>' +
 '<details><summary>Advertise &amp; partner with Nitefall</summary><div class="policy-detail"><p>Local businesses, campus organizations, venues and community groups can explore potential sponsorships and partnerships. No paid placements, sponsor agreements or campus affiliations are active. Any future advertising should be clearly labelled and separate from matchmaking. No accounts or payment details are required in this demo.</p><div class="policy-actions">'+btn('Advertising inquiry','support:advertise','outline')+btn('Partnership inquiry','support:partnership','outline')+'</div></div></details>' +
 '<details><summary>Referral links &amp; campaign attribution</summary><div class="policy-detail"><p>Create a link for a campus poster, local partner or invitation. A short campaign code identifies the campaign—not the individual. Once hosted, the URL can be used for a QR code. This prototype recognizes a campaign code for the current page. If optional local metrics are enabled, it counts completed simulated matches by campaign on this browser, but does not transmit analytics or measure real conversions. Hosting infrastructure may separately log requested URLs.</p><div class="policy-actions">'+btn('Create campaign link','campaign-open','outline')+'</div></div></details>' +
 '<details><summary>Third-party services disclosure</summary><div class="policy-detail"><p>Private live testing uses backend IP.SB lookup; the standalone simulation uses browser-side ipapi.co and IP.SB. IP lookup providers receive the lookup IP. Cloudflare Tunnel forwards beta website traffic; Cloudflare email access processes invited email addresses and Cloudflare TURN relays encrypted media and processes connection information. The hosted beta uses Cloudflare IP geolocation with manual city or GPS fallbacks and does not send visitor IP addresses to IP.SB. Local STUN-only tests can use direct video calls. Your browser manages device access, location permission and optional GPS. No live SMS or age-verification provider is integrated. Beta hosting is on a private operator-controlled computer.</p><p>Before launch, disclose the actual hosting, matchmaking, TURN/video relay, age assurance, SMS and moderation providers, why data is shared, retention, international transfers if relevant and privacy choices. Provider identities and contracts are not finalized.</p></div></details>' +
 '<details><summary>Legal agreement version</summary><div class="policy-detail"><p>Current version: <strong>' + esc(LEGAL_VERSION) + '</strong>. When a user confirms 18+ and accepts the terms, the demo records the version and timestamp in this page session only. It does not verify identity, persist a server consent log, or bypass the age check after reopening.</p><p>'+(acceptedLegal?'Accepted in this session: '+esc(acceptedLegal.acceptedAt):'No acceptance recorded for this page session.')+'</p></div></details>' +
 '<details><summary>Service status &amp; launch readiness</summary><div class="policy-detail"><p>View the current browser connection and whether live services are connected, or preview the screens for service errors and restrictions. The current prototype does not report actual server uptime or live users.</p><div class="policy-actions">'+btn('Service status','status-open','outline')+btn('Browser compatibility','compatibility-open','outline')+btn('Bot protection preview','captcha-open','outline')+btn('Preview service states','service-preview-menu','outline')+'</div></div></details>' +
 '<details><summary>Brand &amp; trademark notice</summary><div class="policy-detail"><p>Nitefall is an independent prototype and is not affiliated with Omegle or any campus. The name, logo and social sharing assets are intended for the project; trademark ownership, registration and clearance must be verified before commercial launch. Do not imply sponsorship or impersonate Nitefall.</p></div></details>' +
 '<details><summary>Brand assets &amp; social previews</summary><div class="policy-detail"><p>Preview the share card and download the project wordmark and social image. A public HTTPS image URL must be configured after hosting for messaging and social platforms to display it reliably. Official social accounts have not been created or verified; no fake handles are listed.</p><div class="policy-actions">'+ btn('Preview brand assets','brand-open','outline') +'</div></div></details>' +
 '<details><summary>Safety &amp; moderation transparency</summary><div class="policy-detail"><p>'+(localMatchMode?'The private test has report storage and administrator-managed session bans, but no staffed moderation or public transparency statistics.':'The demo does not have real users, live reports, moderation staff or enforcement statistics.')+' A future live transparency section should disclose meaningful aggregate report and enforcement counts, review process and safety changes without identifying people or revealing sensitive incidents.</p></div></details>' +
 '<details><summary>Service providers &amp; subprocessors</summary><div class="policy-detail"><p>Hosted beta IP geolocation comes from Cloudflare; development uses IP.SB through the Nitefall server; standalone simulation uses ipapi.co and IP.SB. Providers receive IP addresses and have their own terms. Cloudflare Tunnel and TURN provide hosted beta access and encrypted video relay; local tests use Cloudflare STUN. Cloudflare may process invited email addresses and network data. SMS, age-assurance and payment providers have not been integrated. Before launch, publish the confirmed providers, categories of data, purposes and relevant retention terms; keep the list updated.</p></div></details>' +
 '<details><summary>Payments, cancellations &amp; refunds</summary><div class="policy-detail"><p>Nitefall is free in this prototype. There are no purchases, subscriptions, automatic renewals or payment details collected. If paid services are introduced, publish pricing, billing frequency, cancellation process, eligibility for refunds and contact details before checkout. Do not represent a refund policy as active until reviewed and implemented.</p></div></details>' +
 '<details><summary>Advertising standards</summary><div class="policy-detail"><p>Potential advertisers should use truthful, clearly labelled ads, avoid deceptive or predatory claims, harassment, explicit content, misleading endorsements and inappropriate targeting of minors. No user video, exact location or intimate data should be used for advertising. Creative approval and complaint processes will be defined before paid advertising launches.</p></div></details>' +
 '<details><summary>Press, media &amp; business inquiries</summary><div class="policy-detail"><p>Nitefall welcomes opportunities to discuss the planned DMV launch and local partnerships. This prototype has no verified press inbox, confirmed launch date or official college partnerships. Inquiries are preview-only.</p><div class="policy-actions">'+ btn('Press inquiry','support:press','outline')+btn('Advertising inquiry','support:advertise','outline')+btn('Partnership inquiry','support:partnership','outline') +'</div></div></details>' +
 '<details><summary>Product improvement &amp; analytics</summary><div class="policy-detail"><p>Optional local demo measurements include time to a successful simulated match and distinct scheduled Friday events joined on this browser. No cross-device tracking, live return rate, personal identifier or server analytics is available. Future analytics must use appropriate consent and data-minimization controls and publish actual provider/retention details.</p><div class="policy-actions">'+ btn('Manage local metrics','metrics-open','outline')+btn('Beta feedback','feedback-open','outline') +'</div></div></details>' +
 '<details><summary>Nitefall updates</summary><div class="policy-detail"><p><strong>Current prototype:</strong> Anonymous, nearby matchmaking; 18+ confirmation; camera and microphone preview; automatic retry; Friday 8–10 PM ET sessions; optional reminder demo; streamlined safety and business flows. The admin dashboard is a separate owner prototype. Real backend, public launch and moderation are not live.</p></div></details>' +
 '<details><summary>Automated use &amp; scraping</summary><div class="policy-detail"><p>Do not use bots, automated accounts, scripts, spam tools, scraping or harvesting to access, extract or distribute guest data, manipulate engagement, evade bans or overwhelm the service. Authorized integration or security testing requires express permission and a defined scope. The private test implements limited access controls; public abuse prevention and proportionate enforcement still need development.</p></div></details>' +
 '<details><summary>AI impersonation &amp; manipulated media</summary><div class="policy-detail"><p>Do not impersonate real people, use deceptive face swaps, synthetic voices, prerecorded media or manipulated video to mislead another guest. Nonconsensual intimate synthetic imagery, threats, grooming and exploitation are prohibited. Report suspected deception, leave the chat and do not redistribute harmful material. Nitefall does not claim to reliably detect synthetic media. Production detection and review need real safeguards.</p></div></details>' +
 '<details><summary>External links &amp; third-party services</summary><div class="policy-detail"><p>Links to external services and safety resources are provided for convenience and information. Their content, terms, privacy practices and availability are managed independently. Review their policies before providing information; a link is not an endorsement or guarantee. This does not limit any responsibility that cannot lawfully be excluded.</p></div></details>' +
 '<details><summary>Request tracking &amp; confirmations</summary><div class="policy-detail"><p>Demo report, privacy and intimate-content removal previews create a reference held only in this tab. '+(localMatchMode?'Live test reports receive a real reference when saved; no evidence or contact data is attached. Report status lookup is not implemented.':'No request details, contact data or evidence are retained.')+' A live service must provide real authenticated or appropriately verified request handling, private status updates, timely review and a staffed contact channel. Do not treat a demo reference as a submitted or resolved request.</p><div class="policy-actions">'+btn('Check demo reference','request-status','outline')+'</div></div></details>' +
 '<details><summary>Policy history &amp; previous versions</summary><div class="policy-detail"><p>Current version: 2026-12-24.9 — defaults to approximate IP location with optional GPS and manual city overrides. Version 2026-12-24.8 — renames the prototype to Nitefall without changing its service or policies. Version 2026-12-24.7 — adds bot-protection and expired-session previews, browser compatibility checks, error-page previews and queue/keyboard improvements. Version 2026-12-24.6 — restores adult self-confirmation only for the prototype and defers age assurance to the live backend. Version 2026-12-24.5 included a simulated age check. Version 2026-12-24.4 added location choice before third-party lookup, clearer removal access, SMS opt-out information, demo request references and statuses, automated-use and manipulated-media rules, and external-link terms.</p><p>Previous version: 2026-12-24.3 — archived snapshot of the prototype policy text, including earlier device, business and optional local analytics disclosures. Earlier prototype revisions remain in saved-file history. The archive is historical, not current terms.</p><div class="policy-actions"><a class="btn white" href="'+POLICY_ARCHIVE_V3+'" download="Nightfall-Archived-Policies-2026-12-24.3.html">Download previous policy version (original branding)</a></div></div></details>';
 const tabs='<div class="policy-tabs" role="group" aria-label="Policy sections"><button type="button" aria-pressed="'+safety+'" data-action="policy-safety">Safety</button><button type="button" aria-pressed="'+(policyTab==='privacy')+'" data-action="policy-privacy">Privacy</button><button type="button" aria-pressed="'+(policyTab==='legal')+'" data-action="policy-legal">Legal &amp; support</button></div>';
 return '<h2 id="policy-title">Safety &amp; privacy</h2>'+tabs+'<div class="policy-content">'+(safety?safetyBody:policyTab==='privacy'?privacyBody:legalBody)+'</div><div class="policy-footer">'+btn(policyFromAge?'Back to Start':'Close','close')+'</div>';
}
function openPolicy(tab='safety',fromAge=false){
 closeDialog();policyTab=tab;policyFromAge=fromAge;dialogContext='policy';
 const d=$('#dialog');d.classList.add('policy-dialog');d.setAttribute('aria-labelledby','policy-title');dialog(policyContents());
}
function switchPolicy(tab){
 if(dialogContext!=='policy'||!['safety','privacy','legal'].includes(tab))return;
 policyTab=tab;dialogContents(policyContents());const d=$('#dialog');d.scrollTop=0;d.querySelector?.('[data-action="policy-'+tab+'"]')?.focus();
}
function dismissDialog(){if(['support-request','campaign','status','metrics','brand-assets','request-status','compatibility','captcha-preview'].includes(dialogContext)){backFromSupport();return}const backToAge=(dialogContext==='policy'&&policyFromAge);closeDialog();if(backToAge)openAgePopup()}
function renderLocationPopup(){
 dialogContents('<h2 class="location-popup-title" id="location-popup-title">Location</h2><form id="location-form" novalidate>'+locationFields(true)+'<p class="error" id="form-error" role="alert" aria-live="polite"></p><div class="location-popup-footer">'+btn('Cancel','close','outline')+btn(locationNextPurpose?'Continue':'Done','location-done')+'</div></form>');
}
function openLocationPopup(nextPurpose=null){
 closeDialog();locationNextPurpose=nextPurpose;
 locationPopupSnapshot={radius:prefs.radius,anchor:locationAnchor?{...locationAnchor}:null,source:locationSource,manualCity,gpsCity,cityQuery,status:locationStatus,message:locationMessage};
 if(page==='queue'){cancelMatchTimer();leaveLiveQueue()}cityQuery='';dialogContext='location';const d=$('#dialog');d.classList.add('location-dialog');d.setAttribute('aria-labelledby','location-popup-title');renderLocationPopup();openModal();defaultIP();
}
function openAgePopup(){
 closeDialog();dialogContext='age';const d=$('#dialog');d.classList.add('age-dialog');d.setAttribute('aria-labelledby','age-popup-title');
 dialog('<h2 class="age-popup-title" id="age-popup-title">18+ only.</h2><p class="age-popup-note">Before you start, confirm you’re an adult and agree to respect other guests. No harassment or explicit content.</p><form id="age-form" novalidate><label class="check age-confirm"><input name="adult" type="checkbox" required><span>I’m 18 or older and agree to the community rules and prototype terms.</span></label><button type="button" class="text-button policy-read-link" data-action="age-terms">Read the rules &amp; terms</button><p class="small-muted age-demo-note">This is a prototype; age is not verified and guests are simulated.</p><p class="error" id="age-error" role="alert" aria-live="polite"></p><div class="location-popup-footer">'+btn('Cancel','close','outline')+btn('Done','age-confirm')+'</div></form>');
}
function closeDialog(commit=false){
 const wasLocation=dialogContext==='location',wasSetupLocation=dialogContext==='location'&&!!locationNextPurpose,wasAge=dialogContext==='age',wasReminder=dialogContext==='reminder',wasPolicy=dialogContext==='policy',wasGate=dialogContext==='camera-gate',wasUtility=['devices','share','call-options','install','service-menu','appeal','feedback','camera-help','camera-gate','live-video-consent','support-request','campaign','status','metrics','brand-assets','request-status','report-receipt','live-report','live-report-receipt','live-ban','expired-session','compatibility','captcha-preview'].includes(dialogContext),snapshot=locationPopupSnapshot;
 if(wasLocation&&snapshot&&!commit){
  if(ipStatus==='loading'){ipRequest++;ipStatus='idle';ipAttempt='';ipFailure=''}
  locationRequest++;prefs.radius=snapshot.radius;locationAnchor=snapshot.anchor;locationSource=snapshot.source;manualCity=snapshot.manualCity;gpsCity=snapshot.gpsCity||'';cityQuery=snapshot.cityQuery;locationStatus=snapshot.status==='requesting'?'idle':snapshot.status;locationMessage=snapshot.status==='requesting'?'':snapshot.message;
 }
 if(wasLocation&&commit&&locationStatus==='requesting'){locationRequest++;locationStatus='idle';locationMessage=''}
 const d=$('#dialog'),restoreFocus=modalReturnFocus;modalReturnFocus=null;
 if(d.open){if(typeof d.close==='function')d.close();else{d.removeAttribute('open');d.open=false;d.removeAttribute('aria-modal');$('#app')?.removeAttribute('inert')}}
 if(dialogContext==='live-report')liveReportDraft=null;
 dialogContext=null;d.removeAttribute?.('aria-labelledby');
 if(wasGate&&(cameraStatus==='requesting'||micStatus==='requesting')){if(cameraStatus==='requesting')stopCamera();if(micStatus==='requesting')stopMic();render()}
 if(wasUtility){deviceDialogTicket++;$('#dialog').classList.remove('utility-dialog');$('#dialog').removeAttribute?.('aria-labelledby');$('#dialog').innerHTML=''}
 if(wasAge){$('#dialog').classList.remove('age-dialog');$('#dialog').removeAttribute?.('aria-labelledby')}
 if(wasPolicy){policyFromAge=false;$('#dialog').classList.remove('policy-dialog');$('#dialog').removeAttribute?.('aria-labelledby');$('#dialog').innerHTML=''}
 if(wasReminder){$('#dialog').classList.remove('reminder-dialog');$('#dialog').removeAttribute?.('aria-labelledby');$('#dialog').innerHTML=''}
 if(wasLocation){locationNextPurpose=null;locationPopupSnapshot=null;$('#dialog').classList.remove('location-dialog');$('#dialog').removeAttribute?.('aria-labelledby');if(!wasSetupLocation&&(page==='queue'||(page==='none'&&commit))&&matchingAllowed())start(page==='queue'&&connectionPhase==='waiting');else render()}
 if(restoreFocus&&!$('#dialog').open){const trigger=findFocus($('#app'),restoreFocus);if(trigger)try{trigger.focus({preventScroll:true})}catch{}}
}
function readFields(f){
 if(f?.elements){return {has(name){const field=f.elements.namedItem(name);return Boolean(field&&(field.type!=='checkbox'||field.checked))},get(name){const field=f.elements.namedItem(name);return field&&(field.type!=='checkbox'||field.checked)?field.value:null}}}
 return new FormData(f)
}
function captureForm(f=$(dialogContext==='location'?'#location-form':'#onboard-form')){if(!f)return;const d=readFields(f);prefs.radius=Number(d.get('radius'));if(f.id==='onboard-form'){prefs.adult=d.has('adult');prefs.rules=d.has('rules');}const query=d.get('citySearch');if(query!==null)cityQuery=String(query)}
document.addEventListener('click',e=>{const el=e.target.closest('button');if(!el)return;let a=el.dataset.action;if(!a||el.disabled||!allowMatchAction(a))return;if(a.startsWith('city:')){applyCity(Number(a.slice(5)));return}if(a.startsWith('support:')){openSupportRequest(a.slice(8));return}if(a.startsWith('preview-state:')){showServicePreview(a.slice(14));return}
switch(a){case 'ban-refresh':window.location.reload();break;case 'request-status':openRequestStatus();break;case 'request-lookup':checkRequestStatus();break;case 'metrics-open':openMetrics();break;case 'metrics-toggle':toggleMetrics();break;case 'metrics-export':exportMetrics();break;case 'metrics-clear':clearProductMetrics();refreshMetricsPopup();break;case 'brand-open':openBrandAssets();break;case 'support-back':backFromSupport();break;case 'support-submit':submitSupportRequest($('#support-request-form'));break;case 'campaign-open':openCampaign();break;case 'campaign-generate':generateCampaign();break;case 'campaign-copy':copyCampaign();break;case 'status-open':openServiceStatus();break;case 'compatibility-open':openCompatibility();break;case 'captcha-open':openCaptchaPreview();break;case 'captcha-pass':updateCaptchaPreview('passed');break;case 'captcha-fail':updateCaptchaPreview('failed');break;case 'captcha-retry':updateCaptchaPreview('idle');break;case 'renew-demo-session':renewDemoSession();break;case 'live-video-accept':if(dialogContext==='live-video-consent'){liveMediaConsent=true;closeDialog();start(liveConsentKeep)}break;case 'remote-sound':toggleRemoteSound();break;case 'camera-gate-enable':enableCameraGate();break;case 'camera-help':openCameraHelp();break;case 'camera-test':testCameraFromHelp();break;case 'switch-camera':closeDialog();switchCamera();break;case 'feedback-open':openFeedback();break;case 'feedback-back':openPolicy('legal');break;case 'feedback-copy':copyFeedback();break;case 'feedback-email':emailFeedback();break;case 'install-open':openInstall();break;case 'install-native':nativeInstall();break;case 'service-preview-menu':openServicePreviewMenu();break;case 'service-back':backFromSupport();break;case 'preview-maintenance':showServicePreview('maintenance');break;case 'preview-ban':showServicePreview('ban');break;case 'service-exit':exitServicePreview();break;case 'appeal-open':openAppeal();break;case 'appeal-submit':submitAppealPreview();break;case 'share-open':openShare();break;case 'copy-share':copyShare();break;case 'native-share':nativeShare();break;case 'devices-open':openDevices();break;case 'device-refresh':refreshDeviceList();break;case 'device-apply':applyDevices();break;case 'call-options':openCallOptions();break;case 'demo-interruption':closeDialog();connectionInterrupted(true);break;case 'demo-disconnect':simulateDisconnect();break;case 'keep-waiting':closeDialog();start(true);break;case 'stop-preview':autoMediaStart=null;if(!endChatForCameraLoss('Your camera was turned off. Chat ended.')){stopCamera();stopMic();render();notify('Camera and microphone off.')}break;case 'home-area':case 'home-radius':openLocationPopup();break;case 'location-done':handleForm($('#location-form'));break;case 'age-confirm':handleForm($('#age-form'));break;case 'enable-location':requestLocation();break;case 'use-ip':useIP();break;case 'onboard-next':handleForm($('#onboard-form'));break;case 'reminder-submit':handleForm($('#reminder-form'));break;case 'chat-submit':handleForm($('#chat-form'));break;case 'report-submit':handleForm($('#report-form'));break;case 'home':exitServicePreview();break;case 'how':$('#how').scrollIntoView({behavior:'smooth'});break;case 'show-friday':showFriday();break;case 'friday-event':fridayAction();break;case 'demo-start':case 'start':beginFlow(startPurpose());break;case 'enter-event':beginFlow('event');break;case 'find-date':closeDialog();if(pendingStartPurpose)beginFlow(startPurpose());else start();break;case 'reservation':openReminderPopup();break;case 'cancel-rsvp':cancelRsvp();break;case 'calendar':calendarFile();break;case 'preview-media':togglePreviewMedia();break;case 'preview-camera':toggleCamera();break;case 'preview-mic':toggleMic();break;case 'back':go(returnPage==='onboard'?'home':returnPage);break;case 'next':recordOutcome('Passed');closeDialog();start(true,'next');break;case 'restart':seen=[];start();break;case 'cancel':case 'end':recordOutcome('Left');closeDialog();stopCamera();stopMic();go('lobby','stop');break;case 'mic':toggleMic();break;case 'camera':toggleCamera();break;case 'live-block-only':submitLiveBlock();break;case 'report':if(!current)break;if(current.live){openLiveReport();break}dialogContext='report';dialog('<h2>Report this guest</h2><p>Your report is a demonstration only; no real moderation team receives it.</p><form id="report-form"><label class="field">Reason<select name="reason" required><option value="">Choose a reason</option><option>Nudity or sexual behavior</option><option>Suspected underage user</option><option>Harassment, hate or threats</option><option>Scam, spam or impersonation</option><option>Privacy or recording violation</option><option>AI or deepfake impersonation</option><option>Other</option></select></label><label class="field">Additional details (optional)<textarea name="details" maxlength="500" rows="3" placeholder="Do not include personal information"></textarea></label><label class="check"><input name="block" type="checkbox" checked> Block this demo guest from future chats</label><button class="btn" style="margin-top:16px" type="button" data-action="report-submit">Submit demo report &amp; leave</button></form>');break;case 'close':dismissDialog();break;case 'age-terms':openPolicy('legal',true);break;case 'safety':openPolicy('safety');break;case 'privacy':openPolicy('privacy');break;case 'policy-safety':switchPolicy('safety');break;case 'policy-privacy':switchPolicy('privacy');break;case 'policy-legal':switchPolicy('legal');break;case 'policy-media-off':autoMediaStart=null;if(!endChatForCameraLoss('Your camera was turned off. Chat ended.')){stopCamera();stopMic();render();notify('Camera and microphone are off.')}break;case 'reset-confirm':closeDialog();dialog('<h2>Clear saved demo data?</h2><p>This removes your saved distance preference, demo text reminder and blocks, clears the current chat, and stops your camera and microphone. IP lookup will run again on reload or the next location setup. Browser permissions will not change.</p><div class="policy-actions">'+btn('Cancel','privacy','outline')+btn('Clear data','reset')+'</div>');break;case 'reset':closeDialog();stop();liveMediaConsent=false;demoReceipts=[];receiptCounter=0;clearProductMetrics();acceptedLegal=null;rememberedMediaAccess=false;writeLocal(mediaConsentKey,false);pendingStartPurpose=null;servicePreview=null;verifiedOnlineCount=null;cameraChoice='';micChoice='';cameraFacing='user';partnerVolume=80;deviceList=[];editingSnapshot=null;rsvp=null;reminderLast4='';eventMode=false;prefs={...defaults};blocked=[];seen=[];approved=false;locationRequest++;ipRequest++;locationAnchor=null;ipAnchor=null;ipCity='';ipStatus='idle';ipProvider='';ipAttempt='';ipFailure='';locationSource='none';manualCity='';gpsCity='';cityQuery='';locationStatus='idle';locationMessage='';save();go('home');notify('Demo data cleared.');break}});
document.addEventListener('input',e=>{if(e.target.name==='partnerVolume'){partnerVolume=Math.max(0,Math.min(100,Number(e.target.value)||0));const label=$('#partner-volume-value');if(label)label.textContent=partnerVolume+'%';applyPartnerVolume();return}if(e.target.name==='radius')$('#radius-val').textContent=e.target.value+' miles';if(e.target.name==='citySearch'){cityQuery=e.target.value;const list=$('#city-results');if(list)list.innerHTML=cityResults(cityQuery)}});
function handleForm(f){
 if(!f)return;
 if(f.id==='live-report-form'){submitLiveReport(f);return}
 if(f.id==='reminder-form'){submitReminder(f);return}
 if(f.id==='support-request-form'){submitSupportRequest(f);return}
 if(f.id==='age-form'&&dialogContext==='age'){
  if(!readFields(f).has('adult')){$('#age-error').textContent='Confirm that you are 18 or older and agree to the rules.';return}
  prefs.adult=true;prefs.rules=true;approved=true;recordLegalAcceptance();
  if(!locationAnchor){const purpose=onboardPurpose;closeDialog();openLocationPopup(purpose);return}
  closeDialog();completeFlow();return
 }
 if(f.id==='location-form'&&dialogContext==='location'){
  captureForm(f);
  if(cityQuery.trim()){
   const n=normalizeCity(cityQuery),exact=demoCities.findIndex(c=>normalizeCity(c[0])===n);
   if(exact>=0)applyCity(exact);else{$('#form-error').textContent='Select a city from the search results, or clear your search.';return}
  }
  if(!locationAnchor){$('#form-error').textContent='Choose a supported DMV city.';return}
  if(!Number.isInteger(prefs.radius)||prefs.radius<5||prefs.radius>50||prefs.radius%5!==0){$('#form-error').textContent='Choose a distance between 5 and 50 miles.';return}
  const purpose=locationNextPurpose;save();closeDialog(true);if(purpose){onboardPurpose=purpose;if(!approved)openAgePopup();else completeFlow()}return;
 }
 try{
  if(f.id==='onboard-form'){
   if(page!=='onboard')return;
   captureForm(f);let error='';
   if(cityQuery.trim()){const normalized=normalizeCity(cityQuery);const exact=demoCities.findIndex(c=>normalizeCity(c[0])===normalized);if(exact>=0){applyCity(exact)}else{ $('#form-error').textContent='Select a supported city from the search results, or clear your search.';return }}
   if(!locationAnchor)error='Choose a supported DMV city or enable location before starting.';
   else if(!prefs.adult)error='Confirm you are at least 18 years old.';
   
   else if(!Number.isInteger(prefs.radius)||prefs.radius<5||prefs.radius>50||prefs.radius%5!==0)error='Choose a distance between 5 and 50 miles.';
   else if(!prefs.rules)error='Please agree to the community rules.';
   if(error){$('#form-error').textContent=error;return}
   approved=true;recordLegalAcceptance();completeFlow()
  }else if(f.id==='chat-form'&&current){if(current.live){sendLiveChat(f);return}if(connectionPhase==='reconnecting'){notify('Wait for the connection to return.');return}
   const m=String(readFields(f).get('message')||'').trim().slice(0,300);if(!m)return;
   chat.push(...demoTransport.exchange(current,m));const input=f.elements?.namedItem?.('message');if(input)input.value='';render()
  }else if(f.id==='report-form'&&current){
   const d=readFields(f);if(!d.get('reason')){notify('Choose a reason for the report.');return}
   if(d.has('block')&&!blocked.includes(current.id))blocked.push(current.id);
   const receipt=createDemoReceipt('report'),blockedGuest=d.has('block');recordOutcome('Reported');save();closeDialog();stopCamera();stopMic();go('lobby');connectionNotice='Demo report preview: '+receipt.ref+' · No report was sent.';render();openReportReceipt(receipt,blockedGuest)
  }
 }catch(error){
  console.error('Nitefall form error:',error);
  const errorEl=$('#form-error');if(f.id==='onboard-form'&&errorEl)errorEl.textContent='Couldn’t continue. Please check your inputs and try again.';else notify('Couldn’t complete that action. Please try again.')
 }
}
document.addEventListener('submit',e=>{e.preventDefault();handleForm(e.target)});
document.addEventListener('keydown',e=>{
 const keyTarget=e.target;
 if((e.code==='Space'||e.key===' ')&&page==='date'&&connectionPhase==='connected'&&!expandedTile&&!$('#dialog').open&&!e.defaultPrevented&&!e.repeat&&!e.isComposing&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!keyTarget?.isContentEditable&&!keyTarget?.closest?.('input,textarea,select,button,a,summary,[contenteditable],[role="button"],[role="textbox"],[role="slider"],[tabindex]')){
  e.preventDefault();if(allowMatchAction('next')){recordOutcome('Passed');start()}return
 }
 if(e.key==='Escape'&&expandedTile&&!$('#dialog').open){expandedTile='';render();e.preventDefault();return}
 if(e.key==='Escape'&&['queue','date'].includes(page)&&!$('#dialog').open&&!e.defaultPrevented&&!e.repeat&&!e.isComposing&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!keyTarget?.isContentEditable&&!keyTarget?.closest?.('input,textarea,select,button,a,summary,[contenteditable],[role="button"],[role="textbox"],[role="slider"],[tabindex]')){
  e.preventDefault();recordOutcome('Left');stopCamera();stopMic();go('lobby');return
 }
 if($('#dialog').open&&e.key==='Escape'&&typeof $('#dialog').showModal!=='function'){e.preventDefault();dismissDialog();return}
 if($('#dialog').open&&e.key==='Tab'&&typeof $('#dialog').showModal!=='function'){
  const items=Array.from($('#dialog').querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],summary')).filter(el=>el.getClientRects().length);
  if(items.length&&(e.shiftKey&&document.activeElement===items[0]||!e.shiftKey&&document.activeElement===items[items.length-1])){e.preventDefault();items[e.shiftKey?items.length-1:0].focus();return}
 }
 if(e.key!=='Enter'||e.isComposing||e.shiftKey||e.ctrlKey||e.altKey||e.metaKey)return;
 const target=e.target;if(!target?.closest||target.tagName!=='INPUT'||target.type==='checkbox'||target.type==='range')return;
 const form=target.closest('form');if(!form)return;
 if(target.name==='citySearch'){e.preventDefault();const matches=cityMatches(target.value),exact=demoCities.findIndex(c=>normalizeCity(c[0])===normalizeCity(target.value));if(exact>=0)applyCity(exact);else if(matches.length===1)applyCity(matches[0]);return}
 e.preventDefault();handleForm(form)
});

$('#dialog').addEventListener('cancel',e=>{e.preventDefault();dismissDialog()});
window.addEventListener?.('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e});
window.addEventListener?.('appinstalled',()=>{installedHint=true;installPrompt=null;notify('Nitefall added to your device.')});
const netInfo=navigator.connection||navigator.mozConnection||navigator.webkitConnection;netInfo?.addEventListener?.('change',()=>{refreshNetworkQuality();if(!networkAvailable())connectionInterrupted();else if(connectionPhase==='reconnecting')resumeConnection()});
window.addEventListener?.('offline', () => {
    if (!networkAvailable()) {
        connectionInterrupted();
    }
    refreshNetworkQuality();
});
window.addEventListener?.('online',()=>{resumeConnection();refreshNetworkQuality();defaultIP()});
window.addEventListener?.('pagehide',()=>{page='home';eventMode=false;liveMediaConsent=false;closeDialog();stop();demoReceipts=[];receiptCounter=0;stopCamera();stopMic();locationRequest++;ipRequest++;locationAnchor=null;ipAnchor=null;ipCity='';ipStatus='idle';ipProvider='';ipAttempt='';ipFailure='';locationSource='none';manualCity='';gpsCity='';cityQuery='';locationStatus='idle';locationMessage='';approved=false;acceptedLegal=null;pendingStartPurpose=null;});
window.addEventListener?.('pageshow',e=>{if(e.persisted){eventMode=false;go('home');defaultIP()}});
function resumeVisibleMedia(){
 if(document.hidden)return;
 if(page==='date'&&!cameraSwitching&&!cameraLive()){endChatForCameraLoss('Camera unavailable after returning. Chat ended.');return}
 if(page==='queue'&&!mediaReady()){cancelMatchTimer();stopCamera();stopMic();go('lobby');connectionNotice='Camera or microphone access was interrupted. Enable both before starting again.';render();notify(connectionNotice);return}
 if(!networkAvailable()&&['queue','date'].includes(page)){connectionInterrupted();return}
 if(connectionPhase==='reconnecting')resumeConnection();
 if(cameraLive()){const v=$('#local-camera-video');if(v&&v.paused){try{v.play?.()?.catch(()=>{v.controls=true})}catch{}}}
 refreshEvent();refreshNetworkQuality()
}
document.addEventListener('visibilitychange',resumeVisibleMedia);
// Private development switch: never fall back to fictional matches on localhost.
const localMatchMode=[
    'localhost',
    '127.0.0.1',
    '[::1]',
    'alright-deuce-unusable.ngrok-free.dev'
].includes(window.location.hostname)||betaRelayMode();




let liveSocket=null,liveSerial=0,liveRequestId=null,liveChatPending=null;
let liveBanNotice=null;
function liveBanScreen(){
 const until=liveBanNotice?.expiresAt;
 const expiry=until?new Date(until).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):null;
 const timing=expiry?'Ban ends: '+expiry:'No scheduled expiry';
 return '<main id="nitefall-controls" class="studio-video studio-partner" tabindex="-1" style="flex:1 1 auto;min-height:52vh;overflow:auto;padding:20px" aria-labelledby="ban-title"><section class="studio-service-card" style="max-width:520px;gap:16px;padding:24px 8px">'+ic('shield')+'<h1 id="ban-title" style="font-size:clamp(29px,5vw,46px);font-weight:750;letter-spacing:-1px;color:white">You’ve been banned.</h1><p style="font-size:16px">You cannot join or start chats on Nitefall while this restriction is active.</p><div class="studio-service-details" style="border:1px solid #8290a044;border-radius:8px;padding:12px 18px;font-size:15px;color:#e4e8f0"><strong>'+esc(timing)+'</strong></div><p>Camera and microphone are off. Check your status after the restriction expires or is lifted.</p><div class="studio-room-actions">'+btn('Check status','ban-refresh','white')+'</div></section></main>'
}
function openLiveBan(){
 if(page!=='banned')go('banned')
}
function showLiveBan(data){
 const expiry=typeof data?.expiresAt==='string'&&Number.isFinite(Date.parse(data.expiresAt))?data.expiresAt:null;
 liveBanNotice={expiresAt:expiry};
 // Cancel all matching and media, then replace the room with the actual restriction.
 eventMode=false;go('banned');closeDialog();$('#nitefall-controls')?.focus?.({preventScroll:true})
}

function leaveLiveQueue(reason='leave'){
 if(!localMatchMode)return;closeLivePeer();
 const active=liveRequestId!==null||!!current?.live;
 liveRequestId=null;liveChatPending=null;
 if(typeof liveRelayConfig!=='undefined')liveRelayConfig=null;
 if((active||reason==='stop')&&liveSocket?.connected)liveSocket.emit('queue:leave',{reason});
}
let liveRelayConfig=null;
function betaRelayMode(){return typeof globalThis.location?.hostname==='string'&&(/^[a-z0-9-]+\.trycloudflare\.com$/.test(globalThis.location.hostname)||/^beta\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(globalThis.location.hostname))}
function liveQueueJoin(){
 if(!localMatchMode||page!=='queue'||dialogContext==='location')return;
 if(!liveSocket?.connected||!networkAvailable()){
  connectionPhase='reconnecting';connectionNotice='Waiting for the local server.';render();return
 }
 if(!matchingAllowed()){endClosedSearch();return}
 if(!approved||!locationAnchor||!mediaReady()){go('lobby');return}
 const requestId=++liveSerial;liveRequestId=requestId;connectionPhase='searching';render();
 liveRelayConfig=null;
 const join=()=>liveSocket.timeout(5000).emit('queue:join',{
  source:locationSource,
  ...(locationSource==='manual'?{city:manualCity||demoCities.find(c=>c[1]===locationAnchor.lat&&c[2]===locationAnchor.lon)?.[0]}:locationSource==='gps'?{lat:locationAnchor.lat,lon:locationAnchor.lon}:{}),
  radius:prefs.radius,
  adultConfirmed:approved,requestId
 },(error,response)=>{
  if(liveRequestId!==requestId||page!=='queue')return;
  if(error){
   leaveLiveQueue();connectionPhase='reconnecting';render();
   scheduleMatch(()=>{if(page==='queue'&&dialogContext!=='location')liveQueueJoin()},1500);return
  }
  if(response?.status==='banned'){showLiveBan(response);return}
  if(response?.status==='schedule-closed'){acceptLiveSchedule(response.schedule);endClosedSearch();return}
  if(response?.status==='location-refresh'){
   connectionPhase='searching';render();
   detectIP(true).then(ok=>{
    if(liveRequestId!==requestId||page!=='queue'||dialogContext==='location')return;
    if(ok&&locationSource==='ip'&&locationAnchor){liveQueueJoin();return}
    leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('Choose your location or retry IP before starting.');
   });
   return
  }
  if(response?.status==='rate-limited'){
   leaveLiveQueue();connectionPhase='cooldown';render();
   const retry=Math.max(500,Math.min(60000,Number(response.retryAfterMs)||1000));
   scheduleMatch(()=>{if(page==='queue'&&dialogContext!=='location'&&mediaReady())liveQueueJoin()},retry+150);
   return
  }
  if(response?.status==='session-busy'){
   leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('You already have a search or chat open in another tab. Stop it there first.');return
  }
  if(response?.status==='waiting'){connectionPhase='waiting';render()}
  else if(response?.status!=='matched'){
   leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('Could not join the local queue. Check your location and try again.')
  }
 })
 if(!betaRelayMode())return join();
 liveSocket.timeout(8000).emit('rtc:credentials',{adultConfirmed:true},(error,response)=>{
  if(liveRequestId!==requestId||page!=='queue'||!liveSocket?.connected)return;
  if(error||response?.status!=='ready'||!Array.isArray(response.iceServers)||!response.iceServers.length){
   leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('Private video relay unavailable. Try again later.');return
  }
  liveRelayConfig={requestId,iceServers:response.iceServers};join();
 });
}
function liveConnectionLost(){
 if(!localMatchMode||!['queue','date'].includes(page))return;
 cancelMatchTimer();leaveLiveQueue();
 if(page==='date'){
  closeDialog();stopCamera();stopMic();go('lobby');connectionNotice='Connection lost. Start again when ready.';render();return
 }
 connectionPhase='reconnecting';connectionNotice='Waiting for the local server.';render()
}
function attachLiveMatchmaking(s){
 if(!localMatchMode)return;
 if(liveSocket===s)return;
 liveSocket=s;
 s.on('session:schedule',state=>{
  if(!acceptLiveSchedule(state))return;
  refreshEvent();
 });
 s.on('queue:schedule-closed',state=>{
  acceptLiveSchedule(state);
  if(page==='queue')endClosedSearch(state?.matchingOpen?'Your search expired. Press Start to search again.':undefined);
 });
 s.on('connect',()=>{
  // Default live IP lookup occurs only after the anonymous session is authenticated.
  loadLocationCatalog();defaultIP();
  if(page==='queue'&&dialogContext!=='location'&&mediaReady())start(true)
 });
 s.on('disconnect',liveConnectionLost);
 s.on('session:banned',showLiveBan);
 s.on('match:found',data=>{
  if(!data||typeof data.matchId!=='string'||typeof data.initiator!=='boolean'||data.requestId!==liveRequestId||page!=='queue')return;
  if(dialogContext==='location'||!mediaReady()||!approved){leaveLiveQueue();return}
  cancelMatchTimer();queueStartedAt=null;current={id:data.matchId,live:true};resultRecorded=false;
  chat=[];connectionPhase='connected';connectionNotice='';page='date';render();startLivePeer(data)
 });
 s.on('rtc:signal',receiveRtc);
 s.on('chat:message',data=>{
  if(page!=='date'||!current?.live||current.id!==data?.matchId||typeof data.text!=='string'||!data.text.trim()||data.text.length>300)return;
  chat.push({me:false,text:data.text});if(chat.length>100)chat.splice(0,chat.length-100);render()
 });
 s.on('match:ended',data=>{
  if(page!=='date'||!current?.live||current.id!==data?.matchId)return;
  closeLivePeer();liveRequestId=null;liveChatPending=null;current=null;
  if(data.reason==='report'){closeDialog();stopCamera();stopMic();go('lobby');return}
  if(mediaReady()&&matchingAllowed()){closeDialog();start(true)}
  else {closeDialog();stopCamera();stopMic();go('lobby')}
 })
}
function sendLiveChat(form){
 if(page!=='date'||!current?.live||!liveSocket?.connected){notify('Connect to a partner first.');return}
 if(liveChatPending){notify('Sending your previous message…');return}
 const text=String(readFields(form).get('message')||'').trim().slice(0,300);
 if(!text)return;
 const op={matchId:current.id,text};liveChatPending=op;
 liveSocket.timeout(5000).emit('chat:send',op,(error,response)=>{
  if(liveChatPending!==op)return;
  liveChatPending=null;
  if(page!=='date'||!current?.live||current.id!==op.matchId)return;
  if(error||response?.status!=='sent'){
   notify(response?.status==='rate-limited'?'Slow down for a moment.':'Message could not be confirmed.');return
  }
  chat.push({me:true,text});if(chat.length>100)chat.splice(0,chat.length-100);
  const input=$('#app')?.querySelector?.('#chat-form input[name="message"]');
  if(input&&input.value.trim()===text)input.value='';
  render()
 })
}
// Private WebRTC test using free Cloudflare STUN. Hosted beta uses TURN only.
let liveMediaConsent=false,liveConsentKeep=true,livePeer=null;
function requestLiveMediaConsent(keep){
 liveConsentKeep=keep;
 openUtility('live-video-consent','Share camera &amp; microphone',
 '<p class="utility-note">This private test sends your camera and microphone to your matched browser after you start. Next may share them with a new matched test browser. Stop ends sharing. Only previewing your camera does not transmit it. Hosted Cloudflare beta calls require encrypted TURN relay; local STUN-only tests may reveal your public IP address to your partner.</p><p class="utility-note">Use trusted adult testers only. Partner sound starts on when your browser allows it. Use headphones to prevent feedback; you can mute your microphone or adjust partner volume in Call options.</p><div class="utility-actions">'+btn('Cancel','close','outline')+btn('Agree &amp; continue','live-video-accept')+'</div>')
}
function activePeer(p){return !!p&&livePeer===p&&page==='date'&&current?.live&&current.id===p.matchId}
function closeLivePeer(){
 const p=livePeer;livePeer=null;if(!p)return;
 clearTimeout(p.timer);clearTimeout(p.disconnectTimer);
 p.pc.ontrack=p.pc.onicecandidate=p.pc.onconnectionstatechange=null;
 try{p.pc.close()}catch{}
 for(const track of p.remote.getTracks())try{track.stop()}catch{}
 const video=$('#remote-video');if(video)try{video.srcObject=null}catch{}
}
function reportRtcStatus(matchId,event,reason){
 // Never transmit ICE candidates, SDP, IP addresses or arbitrary errors as metrics.
 if(!liveSocket?.connected||!current?.live||current.id!==matchId)return;
 try{liveSocket.emit('rtc:status',{matchId,event,...(reason?{reason}:{})})}catch{}
}
function rtcFailure(p,message,reason='setup'){
 if(!activePeer(p))return;
 reportRtcStatus(p.matchId,'failed',reason);
 closeDialog();stopCamera();stopMic();go('lobby');connectionNotice=message;render();notify(message)
}
function sendRtc(p,signal){
 if(!activePeer(p)||!liveSocket?.connected)return;
 liveSocket.timeout(5000).emit('rtc:signal',{matchId:p.matchId,...signal},(err,response)=>{
  if(activePeer(p)&&(err||response?.status!=='relayed'))rtcFailure(p,'Video setup failed. Start again when ready.','signaling')
 })
}
function rtcWork(p,fn){
 p.chain=p.chain.then(async()=>{if(activePeer(p))await fn()}).catch(()=>rtcFailure(p,'Video connection failed. Start again when ready.','ice-failed'))
}
function attachRemoteMedia(){
 const p=livePeer,v=$('#remote-video');if(!activePeer(p)||!v)return;
 try{if(v.srcObject!==p.remote)v.srcObject=p.remote;v.muted=p.muted;v.volume=partnerVolume/100;v.playsInline=true;v.play?.()?.catch(error=>{
  if(!activePeer(p)||$('#remote-video')!==v||v.isConnected===false)return;
  // Respect autoplay restrictions; retry muted and keep the explicit sound button.
  if(error?.name==='NotAllowedError'&&!p.muted){p.muted=true;render();return}
  v.controls=true;
 })}catch{}
}
function syncLiveMedia(){
 const p=livePeer;if(!activePeer(p))return;
 const tracks={video:cameraLive()?cameraStream.getVideoTracks().find(t=>t.readyState==='live'):null,
 audio:micLive()?micStream.getAudioTracks().find(t=>t.readyState==='live'):null};
 for(const kind of ['video','audio']){
  const t=tracks[kind]||null;if(p.desired[kind]===t)continue;p.desired[kind]=t;
  const sender=p.senders[kind];if(sender)try{Promise.resolve(sender.replaceTrack(t)).catch(()=>rtcFailure(p,'A device changed and the video connection could not continue.','device'))}catch{rtcFailure(p,'A device changed and the video connection could not continue.','device')}
 }
}
function startLivePeer(data){
 if(!current?.live||!liveMediaConsent||!mediaReady()||typeof RTCPeerConnection!=='function'){
  reportRtcStatus(data.matchId,'failed','setup');
  closeDialog();stopCamera();stopMic();go('lobby');notify('WebRTC or camera and microphone access is unavailable.');return
 }
 closeLivePeer();
 let p;
 try{
  const relay=typeof betaRelayMode==='function'&&betaRelayMode();
  if(relay&&(!liveRelayConfig||liveRelayConfig.requestId!==data.requestId))throw Error('Private relay required');
  const pc = new RTCPeerConnection(relay?{iceServers:liveRelayConfig.iceServers,iceTransportPolicy:'relay'}:{ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
  if(relay)liveRelayConfig=null;
  p={pc,matchId:data.matchId,remote:new MediaStream(),muted:false,chain:Promise.resolve(),
   pending:[],senders:{},desired:{},timer:null,disconnectTimer:null,initiator:data.initiator===true,state:'connecting'};
  livePeer=p;
  const video=cameraStream.getVideoTracks().find(t=>t.readyState==='live');
  const audio=micStream.getAudioTracks().find(t=>t.readyState==='live');
  const local=new MediaStream([video,audio]);
  for(const track of local.getTracks()){p.desired[track.kind]=track;p.senders[track.kind]=pc.addTrack(track,local)}
  pc.onicecandidate=e=>{if(e.candidate)sendRtc(p,{candidate:e.candidate.toJSON?e.candidate.toJSON():e.candidate})};
  pc.ontrack=e=>{
   if(!activePeer(p))return;
   if(!p.remote.getTracks().some(t=>t.id===e.track.id))p.remote.addTrack(e.track);
   render()
  };
  pc.onconnectionstatechange=()=>{
   if(!activePeer(p))return;
   const state=pc.connectionState;
   if(state==='connected'){if(p.state!=='connected')reportRtcStatus(p.matchId,'connected');p.state='connected';clearTimeout(p.timer);clearTimeout(p.disconnectTimer);render()}
   else if(state==='disconnected'){if(p.state==='connected')reportRtcStatus(p.matchId,'interrupted');p.state='reconnecting';clearTimeout(p.disconnectTimer);p.disconnectTimer=setTimeout(()=>rtcFailure(p,'Video connection was lost.','transport-lost'),8000);render()}
   else if(state==='failed'||state==='closed')rtcFailure(p,'Video connection failed. Start again when ready.','ice-failed')
  };
  p.timer=setTimeout(()=>rtcFailure(p,'Video did not connect. Start again when ready.','timeout'),20000);
  render();
  if(p.initiator)rtcWork(p,async()=>{
   await pc.setLocalDescription(await pc.createOffer());
   if(activePeer(p))sendRtc(p,{description:{type:pc.localDescription.type,sdp:pc.localDescription.sdp}})
  })
 }catch{if(p)rtcFailure(p,'Unable to start WebRTC.');else{reportRtcStatus(data.matchId,'failed','setup');stopCamera();stopMic();go('lobby');notify('Unable to start WebRTC.')}}
}
function receiveRtc(data){
 const p=livePeer;if(!activePeer(p)||data?.matchId!==p.matchId)return;
 rtcWork(p,async()=>{
  if(data.description){
   const d=data.description;
   if((d.type==='offer'&&p.initiator)||(d.type==='answer'&&!p.initiator))return;
   if(!['offer','answer'].includes(d.type))return;
   await p.pc.setRemoteDescription(d);
   for(const candidate of p.pending.splice(0))await p.pc.addIceCandidate(candidate);
   if(d.type==='offer'){
    await p.pc.setLocalDescription(await p.pc.createAnswer());
    if(activePeer(p))sendRtc(p,{description:{type:p.pc.localDescription.type,sdp:p.pc.localDescription.sdp}})
   }
  }else if(data.candidate){
   if(p.pc.remoteDescription)await p.pc.addIceCandidate(data.candidate);
   else if(p.pending.length<100)p.pending.push(data.candidate)
  }
 })
}
function toggleRemoteSound(){
 const p=livePeer;if(!activePeer(p)||!p.muted)return;p.muted=false;render()
}

// Live safety actions are tied to a server-verified recent match.
let liveReportDraft=null;
const liveReportReasons=[
 ['sexual_content','Nudity or sexual behavior'],
 ['suspected_underage','Suspected underage user'],
 ['harassment','Harassment or bullying'],
 ['threats','Threats or coercion'],
 ['hate_speech','Hate speech'],
 ['spam','Scam, spam or impersonation'],
 ['other','Privacy violation, deceptive media or other']
];
function openLiveReport(){
 if(page!=='date'||!current?.live)return;
 const matchId=current.id;
 closeDialog();stopCamera();stopMic();go('lobby','report');
 const options=liveReportReasons.map(([value,label])=>'<option value="'+value+'">'+esc(label)+'</option>').join('');
 openUtility('live-report','Report or block',
  '<p class="utility-note">Your chat ended and your camera and microphone are off. You have two minutes to report or block this person.</p>'+
  '<form id="live-report-form"><label class="field">Report reason<select name="reason" required><option value="">Choose a reason</option>'+options+'</select></label>'+
  '<label class="check"><input type="checkbox" name="block" checked> Block this person from future chats</label>'+
  '<p class="error" id="live-report-error" role="status" aria-live="polite"></p>'+
  '<p class="utility-note">Blocks apply to both existing anonymous sessions. Reports are stored for private review, not monitored emergency response.</p>'+
  '<div class="utility-actions"><button type="button" class="btn outline" id="live-block-only" data-action="live-block-only">Block only</button><button type="submit" id="live-report-submit" class="btn">Submit report</button></div></form>');
 liveReportDraft={matchId,pending:false}
}
function liveSafetyPending(draft,on){
 draft.pending=on;
 const report=$('#live-report-submit'),block=$('#live-block-only');
 if(report){report.disabled=on;report.textContent=on?'Please wait…':'Submit report'}
 if(block){block.disabled=on;block.textContent=on?'Please wait…':'Block only'}
}
function liveSafetyError(message){const el=$('#live-report-error');if(el)el.textContent=message}
function liveSafetyErrorText(error,response){
 return error?'The server did not confirm this action. Retry while the window is open.':
 response?.status==='match-expired'?'The safety window expired or your connection changed. No new action was confirmed.':
 response?.status==='rate-limited'?'Too many attempts. Try again shortly.':
 response?.status==='pending'?'An earlier action is still being processed. Try again shortly.':
 'The action could not be confirmed. Try again while the window is open.'
}
function showLiveSafetyReceipt(title,body){
 closeDialog();openUtility('live-report-receipt',title,body+'<div class="utility-actions">'+btn('Done','close')+'</div>')
}
const liveBlockNote='<p class="utility-note">You cannot match each other while these anonymous sessions remain valid, even after a refresh or server restart. This is not an account or device ban; clearing cookies or session expiration can create a new session.</p>';
function submitLiveBlock(){
 const draft=liveReportDraft;
 if(dialogContext!=='live-report'||!draft||draft.pending)return;
 if(!liveSocket?.connected){liveSafetyError('Connection lost. This block has not been confirmed.');return}
 liveSafetyPending(draft,true);liveSafetyError('');
 liveSocket.timeout(10000).emit('block:submit',{matchId:draft.matchId},(error,response)=>{
  if(liveReportDraft!==draft||dialogContext!=='live-report')return;
  liveSafetyPending(draft,false);
  if(!error&&response?.status==='blocked'){
   showLiveSafetyReceipt('Person blocked','<p class="utility-note">Your block has been saved. No new report was submitted by this action.</p>'+liveBlockNote);return
  }
  liveSafetyError(liveSafetyErrorText(error,response))
 })
}
function submitLiveReport(form){
 const draft=liveReportDraft;
 if(dialogContext!=='live-report'||!draft||draft.pending||!form)return;
 const fields=readFields(form),reason=String(fields.get('reason')||''),block=fields.has('block');
 if(!liveReportReasons.some(([key])=>key===reason)){liveSafetyError('Choose a reason or select Block only.');return}
 if(!liveSocket?.connected){liveSafetyError('Connection lost. This report has not been confirmed.');return}
 liveSafetyPending(draft,true);liveSafetyError('');
 liveSocket.timeout(20000).emit('report:submit',{matchId:draft.matchId,reason,block},(error,response)=>{
  if(liveReportDraft!==draft||dialogContext!=='live-report')return;
  liveSafetyPending(draft,false);
  if(!error&&['reported','already-reported'].includes(response?.status)){
   const ref=typeof response.reportId==='string'&&/^[0-9a-f-]{36}$/i.test(response.reportId)?response.reportId:'';
   if(block&&response.blockStatus!=='blocked'){
    liveSafetyError('Report saved, but the block was not confirmed. Select Block only to retry before the window expires.');return
   }
   showLiveSafetyReceipt(block?'Report saved &amp; person blocked':'Report saved',
    '<p class="utility-note">Your report is saved for review. The conversation has ended and devices are off.</p>'+
    (ref?'<p class="utility-note">Reference: <strong>'+esc(ref)+'</strong></p>':'<p class="utility-note">A report from this session for the same match was already saved.</p>')+
    (block?liveBlockNote:'')+
    '<p class="utility-note">No automatic ban is applied. The report is not an emergency response or proof of wrongdoing.</p>');
   return
  }
  if(!error&&response?.blockStatus==='blocked'){
   liveSafetyError('Person blocked. The report could not be confirmed. Retry Submit report while the window is open.');return
  }
  liveSafetyError(liveSafetyErrorText(error,response))
 })
}

function liveMatchView(){
 const controls=roomControl('Next','Meet someone else','next','next','studio-start')+
 roomControl('Stop','End match','end','close','studio-stop')+
 roomControl('Report','End chat · report or block','report','flag','studio-pref');
 const peer=livePeer,hasVideo=!!peer?.remote.getVideoTracks().length,connected=peer?.state==='connected';
 const partner='<div class="studio-video studio-partner '+(hasVideo?'studio-live':'')+'">'+(hasVideo?'<video id="remote-video" class="studio-live-video" autoplay playsinline webkit-playsinline '+(peer.muted?'muted':'')+' aria-label="Partner live video"></video>':'')+'<div class="studio-video-label"><span>Other person</span><span class="'+(connected?'studio-active':'studio-reconnect-badge')+'">'+(connected?'Live · Private test':peer?.state==='reconnecting'?'Reconnecting':'Connecting video…')+'</span></div>'+(hasVideo?'':'<div class="studio-center studio-room-center">'+ic('video')+'<h1>Match found!</h1><p>Establishing your private video connection…</p></div>')+(hasVideo&&peer.muted?'<div class="studio-media-strip">'+btn('Enable audio','remote-sound','white','volume')+'</div>':'')+'<div class="studio-video-bottom">'+(connected?'Live video · Private localhost test':'Private video test')+'</div></div>';
 const messages=connectionLine(connected?'Connected to your test partner.':'Establishing video and audio…',connected?'connected':'connecting')+
 chat.map(m=>'<div class="bubble '+(m.me?'me':'')+'">'+esc(m.text)+'</div>').join('');
 const chatPanel='<section class="studio-chat room-chat-active" aria-label="Private live text chat"><div class="studio-chat-head"><strong>Chat</strong>'+roomSessionNote()+'</div><div class="chat studio-date-messages" id="chat" aria-live="polite">'+messages+'</div><form class="chat-form studio-chat-form" id="chat-form"><input class="chat-input" name="message" aria-label="Message" placeholder="Write a message..." maxlength="300" required autocomplete="off"><button type="button" data-action="chat-submit" aria-label="Send message">'+ic('send')+'</button></form><div class="studio-chat-disclaimer">Private test · No server-side chat archive</div></section>';
 return '<main class="studio-home studio-date-page"><section class="studio-stage room-stage" aria-label="Private matchmaking test">'+partner+roomCameraTile()+'</section><section class="studio-bottom room-bottom">'+roomDock(controls)+chatPanel+'</section></main>';
}

save();
addInstallManifest();
render();
refreshEvent();
setInterval(refreshEvent,1000);
defaultIP();
