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
 const events=[],listeners=[];let reply={status:'rate-limited',retryAfterMs:2500};
 context.mock={connected:true,on(n,fn){listeners.push([n,fn])},emit(name,...args){
  events.push([name,args]);if(name==='queue:join'&&typeof args.at(-1)==='function')args.at(-1)(null,reply)
 },timeout(){return this}};
 run('attachLiveMatchmaking(mock);approved=true;locationAnchor={lat:39,lon:-77.1};locationSource="manual";prefs.radius=25;liveMediaConsent=true');
 click('preview-media');await tick();
 run("page='date';current={id:'test-match',live:true};connectionPhase='connected';render();lastMatchActionAt=-Infinity");
 click('next');assert.equal(run('page'),'queue');assert.equal(run('connectionPhase'),'cooldown');
 assert.match(app.innerHTML,/One sec/);assert.ok(run('mediaReady()'));
 assert.equal(events.find(e=>e[0]==='queue:leave')[1][0].reason,'next');
 reply={status:'waiting'};fire();assert.equal(run('connectionPhase'),'waiting');
 assert.equal(events.filter(e=>e[0]==='queue:join').length,2);
 click('cancel');assert.equal(run('mediaReady()'),false);
 // Stop while cooling down cancels the timer and releases both streams.
 click('preview-media');await tick();reply={status:'rate-limited',retryAfterMs:5000};
 run('lastMatchActionAt=-Infinity');click('find-date');assert.equal(run('connectionPhase'),'cooldown');
 const stale=timers.get(run('waitTimeout'));const count=events.filter(e=>e[0]==='queue:join').length;
 click('cancel');stale();assert.equal(events.filter(e=>e[0]==='queue:join').length,count);
 assert.equal(run('mediaReady()'),false);assert.equal(run('page'),'lobby');
 // A second tab's rejection does not leave the browser stuck searching.
 click('preview-media');await tick();reply={status:'session-busy'};
 run('lastMatchActionAt=-Infinity');click('find-date');assert.equal(run('page'),'lobby');assert.equal(run('mediaReady()'),false);
 console.log('PASS: cooldown auto-retry, Stop cancels retry and media, duplicate session returns to lobby.');
})().catch(e=>{console.error(e);process.exitCode=1});
