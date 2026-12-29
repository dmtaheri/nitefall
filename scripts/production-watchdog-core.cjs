'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const WINDOW=900000, MAX=3;
const allowedEvents=new Set(['watchdog-started','server-launched','server-ready','server-exited','launch-failed','server-unresponsive','restart-requested','restart-limit','paused','port-in-use','stop-timeout','test-crash','stale-lock-recovered']);
const states=new Set(['starting','healthy','unresponsive','waiting','cooldown','paused','port-in-use','stopping','failed']);
function timeValid(t){return Number.isSafeInteger(t)&&t>=0;}
function attempts(s,now){return (s||[]).filter(x=>timeValid(x)&&x<=now&&x>now-WINDOW).slice(-MAX)}
function readPrior(dir,now){
 const file=path.join(dir,'status.json');if(!fs.existsSync(file))return null;
 const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)throw Error('Invalid watchdog state');
 const s=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!states.has(s.status)||!Array.isArray(s.attempts)||s.attempts.length>MAX||!s.attempts.every(timeValid)||s.attempts.some(t=>t>now+60000))throw Error('Invalid watchdog restart history');
 return s;
}
function atomicWrite(file,obj){
 const tmp=file+'.'+crypto.randomUUID()+'.tmp';
 try{fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
function createSupervisor({dir,launch,blocked,profile='production',now=Date.now,retryMs=15000,heartbeatMs=120000,startupMs=360000,stopMs=150000}){
 const prior=readPrior(dir,now());
 const state={status:'waiting',updatedAt:new Date(now()).toISOString(),lastHealthy:prior?.lastHealthy||null,attempts:attempts(prior?.attempts,now()),events:Array.isArray(prior?.events)?prior.events.slice(-50).filter(e=>e&&allowedEvents.has(e.event)&&Number.isFinite(Date.parse(e.time))).map(e=>({event:e.event,time:new Date(e.time).toISOString()})):[],failures:0,childPid:null};
 let child=null,started=0,lastMessage=0,lastExit=-Infinity,stopping=0,busy=false,closing=false,everReady=false;
 const flag=n=>path.join(dir,n);
 function event(name){state.events.push({time:new Date(now()).toISOString(),event:name});state.events=state.events.slice(-50)}
 function status(value,e){if(state.status!==value){state.status=value;if(e)event(e)}}
 function save(){state.updatedAt=new Date(now()).toISOString();state.attempts=attempts(state.attempts,now());atomicWrite(flag('status.json'),state)}
 function stop(){if(!child||stopping)return;stopping=now()||1;status('stopping','restart-requested');try{child.send({type:profile+'-watchdog-stop'},()=>{})}catch{}}
 function ended(c){if(c!==child)return;child=null;state.childPid=null;state.failures=0;stopping=0;lastExit=now();status('waiting','server-exited');save()}
 function start(){
  state.attempts.push(now());status('starting','server-launched');save();
  try{
   const c=launch();child=c;started=lastMessage=now();everReady=false;state.childPid=c.pid||null;
   c.on('message',m=>{
    if(child!==c||stopping||m?.type!==profile+'-watchdog'||!['healthy','unresponsive'].includes(m.status)||!Number.isInteger(m.failures)||m.failures<0||m.failures>3)return;
    lastMessage=now();state.failures=m.failures;
    if(m.status==='healthy'&&m.failures===0){everReady=true;state.lastHealthy=new Date(now()).toISOString();status('healthy','server-ready')}
    else status('unresponsive','server-unresponsive');
    save();
   });
   c.once('exit',()=>ended(c));c.once('error',()=>{if(!c.pid)ended(c)});
  }catch{child=null;lastExit=now();status('failed','launch-failed')}
 }
 async function tick(){
  if(busy)return;busy=true;
  try{
   state.attempts=attempts(state.attempts,now());
   const paused=closing||fs.existsSync(flag('paused'));
   const crash=profile==='production'&&fs.existsSync(flag('test-crash'));
   if(crash){fs.unlinkSync(flag('test-crash'));if(!paused&&child&&!stopping&&state.status==='healthy'&&state.attempts.length<MAX){event('test-crash');child.send({type:'production-watchdog-test-crash'},()=>{})}}
   if(child){
    if(paused)stop();
    if(stopping){if(now()-stopping>stopMs)status('unresponsive','stop-timeout');return;}
    if((everReady&&now()-lastMessage>heartbeatMs)||(!everReady&&now()-started>startupMs)){stop();status('unresponsive','server-unresponsive')}
    return;
   }
   if(paused){status('paused','paused');return}
   if(state.attempts.length>=MAX){status('cooldown','restart-limit');return}
   if(now()-lastExit<retryMs){status('waiting');return}
   if(await blocked()){status('port-in-use','port-in-use');return}
   if(closing||fs.existsSync(flag('paused'))){status('paused','paused');return}
   start();
  }finally{try{save()}finally{busy=false}}
 }
 event('watchdog-started');save();
 return {tick,recordRecovery(){event('stale-lock-recovered');save()},close(){closing=true;stop()},done:()=>closing&&!child,snapshot:()=>JSON.parse(JSON.stringify(state))};
}
module.exports={createSupervisor,attempts,readPrior};
