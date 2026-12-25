const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const elements=new Map();
function el(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){},toggle(){}},addEventListener(){},setAttribute(){},removeAttribute(){},scrollIntoView(){},showModal(){this.open=true},close(){this.open=false},play(){return Promise.resolve()},focus(){},select(){}});return elements.get(id)}
const app=el('app'),dlg=el('dialog'),store=new Map(),timers=new Map();let tid=0;
const handlers={},winHandlers={};
let html='',draftInput=null,reloads=0;
Object.defineProperty(app,'innerHTML',{get(){return html},set(v){html=v;draftInput=v.includes('id="chat-form"')?{value:'',tagName:'INPUT'}:null}});
app.querySelector=sel=>sel.includes('#chat-form')?draftInput:null;

const document={hidden:false,body:el('body'),querySelector(sel){const id=sel.replace('#','');if(sel==='.studio-you'||sel==='.studio-date-partner')return app.innerHTML.includes(sel.slice(1))?el(sel):null;return ['app','dialog','toast'].includes(id)||app.innerHTML.includes('id="'+id+'"')||dlg.innerHTML.includes('id="'+id+'"')?el(id):null},addEventListener(type,fn){handlers[type]=fn}};
const captures=[],clipboard=[];let cameraMode='denied',pendingCamera=null;
class Stream {constructor(tracks){this.tracks=tracks}getTracks(){return this.tracks}getVideoTracks(){return this.tracks.filter(t=>t.kind==='video')}getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio')}}
function makeStream(c){return new Stream([...(c.video?['video']:[]),...(c.audio?['audio']:[])].map(kind=>({kind,readyState:'live',enabled:true,stop(){this.readyState='ended'},addEventListener(name,fn){this[name]=fn},end(){this.stop();this.ended?.()}})))}
const navigator={onLine:true,mediaDevices:{enumerateDevices:async()=>[{kind:'videoinput',deviceId:'cam-one',label:'Camera A'},{kind:'audioinput',deviceId:'mic-one',label:'Mic A'}],getUserMedia:async c=>{captures.push(c);if(c.video&&cameraMode==='denied'){const e=Error('Denied');e.name='NotAllowedError';throw e;}if(c.video&&cameraMode==='pending')return new Promise(r=>pendingCamera=r);return makeStream(c)}},clipboard:{writeText:async s=>clipboard.push(s)}};
const context={MediaStream:Stream,fetch:async()=>({ok:true,json:async()=>({city:'Bethesda',country_code:'US',region_code:'MD',latitude:39,longitude:-77.1})}),document,window:{location:{href:'http://localhost:3000/',hostname:'localhost',reload(){reloads++}},addEventListener(type,fn){winHandlers[type]=fn},scrollTo(){}},navigator,localStorage:{getItem(k){return store.get(k)||null},setItem(k,v){store.set(k,v)}},setTimeout(fn){timers.set(++tid,fn);return tid},clearTimeout(i){timers.delete(i)},setInterval(){return ++tid},clearInterval(){},console,URL,Date,Intl};
vm.createContext(context);vm.runInContext(['demo-matchmaking.js','app.js'].map(file=>fs.readFileSync(require('node:path').join(__dirname,'../public/js',file),'utf8')).join('\n'),context);
const run=s=>vm.runInContext(s,context);
function click(action){handlers.click({target:{closest:()=>({dataset:{action}})}})}
function fire(){const i=run('waitTimeout');assert.ok(timers.has(i),'Missing matching timer');const t=timers.get(i);timers.delete(i);t()}
const tick=()=>new Promise(setImmediate);











(async()=>{
 await tick();cameraMode='allowed';
 const events=[],listeners={};
 context.mock={connected:true,on(n,fn){listeners[n]=fn},emit(name,...args){
  events.push([name,args]);
  if(name==='location:ip')args.at(-1)(null,{status:'ready',city:'Bethesda, MD',anchor:{lat:39,lon:-77.1}});
  if(name==='queue:join')args.at(-1)(null,{status:'waiting'});
 },timeout(){return this}};
 run('attachLiveMatchmaking(mock)');listeners.connect();await tick();
 const serverNow=Date.parse('2026-12-25T17:51:00Z'),start=Date.parse('2026-12-26T01:00:00Z'),end=start+7200000;
 const state={serverNow,start,end,scheduledOpen:false,matchingOpen:false,openUntil:null,testUntil:null};
 listeners['session:schedule'](state);
 assert.equal(run('matchingAllowed()'),false);
 assert.equal(run('fridayEvent().start'),start);
 run('approved=true;liveMediaConsent=true;lastMatchActionAt=-Infinity');
 click('demo-start');await tick();
 assert.equal(run('page'),'home');assert.equal(events.filter(e=>e[0]==='queue:join').length,0);
 listeners['session:schedule']({...state,matchingOpen:true,openUntil:serverNow+3600000,testUntil:serverNow+3600000});
 assert.equal(run('matchingAllowed()'),true);
 click('preview-media');await tick();run('lastMatchActionAt=-Infinity');click('demo-start');
 assert.equal(run('page'),'queue');assert.equal(events.filter(e=>e[0]==='queue:join').length,1);
 listeners['queue:schedule-closed'](state);
 assert.equal(run('page'),'home');assert.equal(run('mediaReady()'),false);
 assert.equal(run('matchingAllowed()'),false);
 // A schedule push must not forcibly end an already matched conversation.
 run("page='date';current={id:'existing',live:true};eventMode=true");
 listeners['session:schedule'](state);
 assert.equal(run('page'),'date');assert.equal(run('current.id'),'existing');
 // On Next, the call ends and no new search can begin.
 run("start(true,'next')");
 assert.equal(run('page'),'home');assert.equal(events.filter(e=>e[0]==='queue:join').length,1);
 console.log('PASS: server time sync, Start closed, test override, queue closure, media release and existing-call continuation.');
})().catch(e=>{console.error(e);process.exitCode=1});
