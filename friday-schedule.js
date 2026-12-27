'use strict';
// Wall clock is authoritative on the server. All calendar math is in Eastern.
const tz='America/New_York',HOUR=3600000;
const clock=new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function parts(ts){return Object.fromEntries(clock.formatToParts(new Date(ts)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]))}
function easternEpoch(y,m,d,h){
 const target=Date.UTC(y,m-1,d,h);let guess=target;
 for(let i=0;i<3;i++){const p=parts(guess);guess+=target-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)}
 return guess;
}
function fridayWindow(now=Date.now()){
 const p=parts(now),day=new Date(Date.UTC(p.year,p.month-1,p.day));
 day.setUTCDate(day.getUTCDate()+((5-day.getUTCDay()+7)%7));
 const startOf=()=>easternEpoch(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate(),20);
 let start=startOf(),end=start+2*HOUR;
 if(now>=end){day.setUTCDate(day.getUTCDate()+7);start=startOf();end=start+2*HOUR}
 return {start,end,scheduledOpen:now>=start&&now<end};
}
function createFridaySchedule({now=Date.now,allowBetaTest=false,onBetaEvent=()=>true}={}){
 let overrideUntil=null,lastChangedAt=null,betaTest=null,betaSerial=0;
 function record(event,details){return onBetaEvent(event,details)}
 function expire(t){
  if(betaTest&&t>=betaTest.until){betaTest=null;lastChangedAt=t;record('beta-test-expired')}
 }
 function startBetaTest(minutes){
  if(!allowBetaTest)throw Object.assign(Error('Private beta testing is not configured.'),{status:409});
  if(![15,30,60].includes(minutes))throw Object.assign(Error('Choose 15, 30 or 60 minutes.'),{status:400});
  const t=now();expire(t);const friday=fridayWindow(t),until=t+minutes*60000;
  if(betaTest)throw Object.assign(Error('A private beta test is already active.'),{status:409});
  if(friday.scheduledOpen||until>friday.start)throw Object.assign(Error('Use the normal Friday session instead; test windows cannot overlap it.'),{status:409});
  if(record('beta-test-started',{minutes})===false)throw Object.assign(Error('Test window not started: activity logging unavailable.'),{status:409});
  betaTest={id:++betaSerial,until};lastChangedAt=t;return snapshot();
 }
 function stopBetaTest(){
  if(!allowBetaTest)throw Object.assign(Error('Private beta testing is not configured.'),{status:409});
  const t=now();expire(t);
  if(!betaTest)throw Object.assign(Error('No active private beta test.'),{status:409});
  betaTest=null;lastChangedAt=t;record('beta-test-stopped');return snapshot();
 }
 function snapshot(){
  const serverNow=now(),window=fridayWindow(serverNow);expire(serverNow);
  const testUntil=betaTest?.until??(overrideUntil!==null&&serverNow<overrideUntil?overrideUntil:null);
  const matchingOpen=window.scheduledOpen||testUntil!==null;
  return {...window,serverNow,testUntil,matchingOpen,openUntil:matchingOpen?Math.max(window.scheduledOpen?window.end:0,testUntil||0):null,lastChangedAt,betaTestId:betaTest?.id??null,betaTestUntil:betaTest?.until??null};
 }
 function setOverride(enabled){
  if(allowBetaTest)throw Object.assign(Error('Use the bounded private beta controls.'),{status:409});
  if(typeof enabled!=='boolean')throw Object.assign(Error('Expected enabled true or false.'),{status:400});
  lastChangedAt=now();overrideUntil=enabled?lastChangedAt+HOUR:null;return snapshot();
 }
 return {snapshot,setOverride,startBetaTest,stopBetaTest};
}
// TURN may use only regular Friday time or the explicitly authorized hosted beta window.
function turnWindow(state){
 if(state?.scheduledOpen)return 'friday:'+state.start;
 if(Number.isSafeInteger(state?.betaTestId)&&state.betaTestId>0&&Number.isFinite(state.betaTestUntil)&&state.betaTestUntil>state.serverNow)return 'beta:'+state.betaTestId;
 return null;
}
module.exports={fridayWindow,createFridaySchedule,turnWindow};
