const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const elements=new Map();
function el(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){},toggle(){}},addEventListener(){},setAttribute(){},removeAttribute(){},scrollIntoView(){},showModal(){this.open=true},close(){this.open=false},play(){return Promise.resolve()},focus(){},select(){}});return elements.get(id)}
const app=el('app'),dlg=el('dialog'),store=new Map(),timers=new Map();let tid=0;
const handlers={},winHandlers={};
let html='',draftInput=null;
Object.defineProperty(app,'innerHTML',{get(){return html},set(v){html=v;draftInput=v.includes('id="chat-form"')?{value:'',tagName:'INPUT'}:null}});
app.querySelector=sel=>sel.includes('#chat-form')?draftInput:null;

const document={hidden:false,body:el('body'),querySelector(sel){const id=sel.replace('#','');if(sel==='.studio-you'||sel==='.studio-date-partner')return app.innerHTML.includes(sel.slice(1))?el(sel):null;return ['app','dialog','toast'].includes(id)||app.innerHTML.includes('id="'+id+'"')||dlg.innerHTML.includes('id="'+id+'"')?el(id):null},addEventListener(type,fn){handlers[type]=fn}};
const captures=[],clipboard=[];let cameraMode='denied',pendingCamera=null;
class Stream {constructor(tracks){this.tracks=tracks}getTracks(){return this.tracks}getVideoTracks(){return this.tracks.filter(t=>t.kind==='video')}getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio')}}
function makeStream(c){return new Stream([...(c.video?['video']:[]),...(c.audio?['audio']:[])].map(kind=>({kind,readyState:'live',enabled:true,stop(){this.readyState='ended'},addEventListener(name,fn){this[name]=fn},end(){this.stop();this.ended?.()}})))}
const navigator={onLine:true,mediaDevices:{enumerateDevices:async()=>[{kind:'videoinput',deviceId:'cam-one',label:'Camera A'},{kind:'audioinput',deviceId:'mic-one',label:'Mic A'}],getUserMedia:async c=>{captures.push(c);if(c.video&&cameraMode==='denied'){const e=Error('Denied');e.name='NotAllowedError';throw e;}if(c.video&&cameraMode==='pending')return new Promise(r=>pendingCamera=r);return makeStream(c)}},clipboard:{writeText:async s=>clipboard.push(s)}};
const context={MediaStream:Stream,fetch:async()=>({ok:true,json:async()=>({city:'Bethesda',country_code:'US',region_code:'MD',latitude:39,longitude:-77.1})}),document,window:{location:{href:'https://nitefall.example/demo?token=private#foo'},addEventListener(type,fn){winHandlers[type]=fn},scrollTo(){}},navigator,localStorage:{getItem(k){return store.get(k)||null},setItem(k,v){store.set(k,v)}},setTimeout(fn){timers.set(++tid,fn);return tid},clearTimeout(i){timers.delete(i)},setInterval(){return ++tid},clearInterval(){},console,URL,Date,Intl};
vm.createContext(context);vm.runInContext(['demo-matchmaking.js','app.js'].map(file=>fs.readFileSync(require('node:path').join(__dirname,'../public/js',file),'utf8')).join('\n'),context);
const run=s=>vm.runInContext(s,context);
function click(action){handlers.click({target:{closest:()=>({dataset:{action}})}})}
function fire(){const i=run('waitTimeout');assert.ok(timers.has(i),'Missing matching timer');const t=timers.get(i);timers.delete(i);t()}
const tick=()=>new Promise(setImmediate);





(async()=>{
 await tick();
 const prepare=()=>run("approved=true;locationAnchor={lat:38.98,lon:-77.1};locationSource='manual';manualCity='Bethesda, MD';prefs.radius=50;lastMatchActionAt=-Infinity");
 prepare(); click('demo-start');assert.equal(run('dialogContext'),'camera-gate');
 click('camera-gate-enable');await tick();assert.equal(run('mediaReady()'),false);assert.match(dlg.innerHTML,/permission was denied/);
 cameraMode='allowed';click('camera-gate-enable');await tick();assert.equal(run('mediaReady()'),true);assert.equal(run('page'),'queue');
 const first=run('waitTimeout');click('demo-start');click('start');assert.equal(run('waitTimeout'),first,'duplicate clicks cannot replace the queue timer');
 fire();assert.equal(run('connectionPhase'),'connecting');fire();assert.equal(run('page'),'date');
 draftInput.value='not sent yet';
 navigator.onLine=false;winHandlers.offline();assert.equal(run('connectionPhase'),'reconnecting');assert.equal(draftInput.value,'not sent yet');
 navigator.onLine=true;winHandlers.online();assert.equal(run('connectionPhase'),'connected');assert.equal(draftInput.value,'not sent yet');
 // Next invalidates the first match and ignores a second click.
 run('lastMatchActionAt=-Infinity');click('next');const nextTimer=run('waitTimeout');click('next');assert.equal(run('waitTimeout'),nextTimer);assert.equal(run('page'),'queue');
 const stale=timers.get(nextTimer);click('cancel');assert.equal(run('page'),'lobby');assert.equal(run('mediaReady()'),false);stale();assert.equal(run('page'),'lobby');
 // Even a permission reply that arrives after the page leaves must release its tracks.
 cameraMode='pending';prepare();click('find-date');await tick();assert.ok(pendingCamera);let late=makeStream({video:true,audio:true});winHandlers.pagehide();pendingCamera(late);await tick();assert.equal(run('mediaReady()'),false);assert.ok(late.getTracks().every(t=>t.readyState==='ended'));winHandlers.pageshow({persisted:true});assert.equal(run('page'),'home');assert.equal(run('approved'),false);
 // Re-enter after refresh; camera hardware disconnect ends a date.
 cameraMode='allowed';prepare();click('demo-start');await tick();assert.equal(run('page'),'queue');fire();fire();assert.equal(run('page'),'date');
 run("cameraStream.getVideoTracks()[0].end()");assert.equal(run('page'),'lobby');assert.equal(run('mediaReady()'),false);
 // Pagehide releases both live tracks and invalidates any queued callbacks.
 prepare();click('find-date');await tick();assert.equal(run('page'),'queue');const activeTracks=run("[...cameraStream.getTracks(),...micStream.getTracks()]");const scheduled=timers.get(run('waitTimeout'));winHandlers.pagehide();assert.equal(run('waitTimeout'),null);assert.equal(run('page'),'home');assert.ok(activeTracks.every(t=>t.readyState==='ended'));scheduled();assert.equal(run('page'),'home');winHandlers.pageshow({persisted:true});assert.equal(run('approved'),false);
 console.log('PASS: denied permission and retry, duplicate Start/Next, offline/online with draft, stale timer, late capture teardown, hardware camera loss, pagehide and back/forward reset');
})().catch(e=>{console.error(e);process.exitCode=1});
