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
function createFridaySchedule({now=Date.now}={}){
 let overrideUntil=null,lastChangedAt=null;
 function snapshot(){
  const serverNow=now(),window=fridayWindow(serverNow);
  const testUntil=overrideUntil!==null&&serverNow<overrideUntil?overrideUntil:null;
  const matchingOpen=window.scheduledOpen||testUntil!==null;
  return {...window,serverNow,testUntil,matchingOpen,openUntil:matchingOpen?Math.max(window.scheduledOpen?window.end:0,testUntil||0):null,lastChangedAt};
 }
 function setOverride(enabled){
  if(typeof enabled!=='boolean')throw Object.assign(Error('Expected enabled true or false.'),{status:400});
  lastChangedAt=now();overrideUntil=enabled?lastChangedAt+HOUR:null;return snapshot();
 }
 return {snapshot,setOverride};
}
module.exports={fridayWindow,createFridaySchedule};
