'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'public','js','app.js'),original=fs.readFileSync(file,'utf8');
let s=original;
function edit(before,after){
 if(s.includes(after))return;
 if(s.split(before).length!==2)throw Error('Expected one matching app.js section: '+before.slice(0,100));
 s=s.replace(before,after);
}
try{
 edit('function fridayEvent(now=Date.now()){',`// Server timestamp + elapsed monotonic browser time, resynced by Socket.IO.
let liveSchedule=null,liveScheduleAt=0;
function scheduleTick(){return typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now()}
function scheduleNow(){return liveSchedule?liveSchedule.serverNow+Math.max(0,scheduleTick()-liveScheduleAt):Date.now()}
function acceptLiveSchedule(state){
 if(!state||!Number.isFinite(state.serverNow)||!Number.isFinite(state.start)||!Number.isFinite(state.end)||
    typeof state.matchingOpen!=='boolean'||(state.matchingOpen&&!Number.isFinite(state.openUntil)))return false;
 liveSchedule=state;liveScheduleAt=scheduleTick();return true;
}
function fridayEvent(now=scheduleNow()){`);
 edit('function reminderEvent(now=Date.now()){','function reminderEvent(now=scheduleNow()){');
 edit("countdown((e.open?e.end:e.start)-Date.now())","countdown((e.open?e.end:e.start)-scheduleNow())");
 edit('const e=fridayEvent(),now=Date.now();','const e=fridayEvent(),now=scheduleNow();');
 edit("if(eventMode&&!e.open&&['lobby','queue','none'].includes(page))","if(localMatchMode&&liveSchedule&&!matchingAllowed()&&page==='queue'){endClosedSearch();return}\n if(eventMode&&!matchingAllowed()&&['lobby','queue','none'].includes(page))");
 edit("if(page==='service')return;\n closeDialog();onboardPurpose=purpose;", "if(page==='service')return;\n if(localMatchMode&&['event','practice'].includes(purpose)&&!matchingAllowed()){endClosedSearch();return}\n closeDialog();onboardPurpose=purpose;");
 edit("function matchingAllowed(){return !eventMode||fridayEvent().open}",`function matchingAllowed(){
 // The server always enforces availability, even before the first UI sync.
 if(localMatchMode)return !liveSchedule||(liveSchedule.matchingOpen&&scheduleNow()<liveSchedule.openUntil);
 return !eventMode||fridayEvent().open
}
function endClosedSearch(message='Friday sessions are open from 8–10 PM Eastern.'){
 closeDialog();pendingStartPurpose=null;eventMode=false;
 stopCamera();stopMic();go('home','stop');notify(message)
}`);
 edit("if(!matchingAllowed()){eventMode=false;go('home');notify('Friday sessions are open from 8–10 PM Eastern. You can practice anytime.');return}", "if(!matchingAllowed()){if(localMatchMode){endClosedSearch();return}eventMode=false;go('home');notify('Friday sessions are open from 8–10 PM Eastern. You can practice anytime.');return}");
 edit(" if(!approved||!locationAnchor||!mediaReady()||!matchingAllowed()){go('lobby');return}", " if(!matchingAllowed()){endClosedSearch();return}\n if(!approved||!locationAnchor||!mediaReady()){go('lobby');return}");
 edit("  if(response?.status==='banned'){showLiveBan(response);return}\n  if(response?.status==='location-refresh'){","  if(response?.status==='banned'){showLiveBan(response);return}\n  if(response?.status==='schedule-closed'){acceptLiveSchedule(response.schedule);endClosedSearch();return}\n  if(response?.status==='location-refresh'){");
 edit(" liveSocket=s;\n s.on('connect',()=>{",` liveSocket=s;
 s.on('session:schedule',state=>{
  if(!acceptLiveSchedule(state))return;
  refreshEvent();
 });
 s.on('queue:schedule-closed',state=>{
  acceptLiveSchedule(state);
  if(page==='queue')endClosedSearch(state?.matchingOpen?'Your search expired. Press Start to search again.':undefined);
 });
 s.on('connect',()=>{`);
 edit("if(dialogContext==='location'||!mediaReady()||!approved||!matchingAllowed()){leaveLiveQueue();return}","if(dialogContext==='location'||!mediaReady()||!approved){leaveLiveQueue();return}");
 edit("The planned initial sessions are Fridays, 8–10 PM Eastern. Practice mode is available anytime in this HTML.","'+(localMatchMode?'The server opens new matches Fridays, 8–10 PM Eastern; invited private testers can use a temporary administrator override. Existing conversations can continue after closing.':'The planned initial sessions are Fridays, 8–10 PM Eastern. Standalone simulation practice is available anytime.')+'");
 new vm.Script(s);
 if(s!==original)fs.writeFileSync(file,s);
 console.log('Server Friday schedule UI ready (safe to rerun).');
}catch(e){console.error(e.message);process.exitCode=1}
