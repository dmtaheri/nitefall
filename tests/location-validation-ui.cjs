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
 const events=[],listeners={};let ipReply={status:'ready',city:'Bethesda, MD',anchor:{lat:39,lon:-77.1},provider:'Cloudflare'},joinReply={status:'waiting'},pendingLookup=null;
 context.mock={connected:true,on(n,fn){listeners[n]=fn},emit(name,...args){
  events.push([name,args]);
  if(name==='location:ip'){
   const callback=args.at(-1);
   if(ipReply===null)pendingLookup=callback;else callback(null,ipReply);
  }
  if(name==='queue:join')args.at(-1)(null,joinReply);
 },timeout(){return this}};
 assert.equal(run('ipStatus'),'idle','live IP waits for authenticated socket');
 run('attachLiveMatchmaking(mock)');listeners.connect();await tick();
 assert.equal(run('locationSource'),'ip');assert.equal(run('locationTitle()'),'Bethesda, MD');assert.equal(run('ipProvider'),'Cloudflare');assert.match(run('locationDetail()'),/Cloudflare/);
 run('approved=true;liveMediaConsent=true;lastMatchActionAt=-Infinity');
 click('preview-media');await tick();click('demo-start');
 const j=events.filter(e=>e[0]==='queue:join').at(-1)[1][0];
 assert.equal(j.source,'ip');assert.ok(!Object.hasOwn(j,'lat'));assert.ok(!Object.hasOwn(j,'lon'));
 assert.equal(run('connectionPhase'),'waiting');click('cancel');
 // Expired backend cache triggers one renewed lookup and retries the queue.
 click('preview-media');await tick();joinReply={status:'location-refresh'};
 run('lastMatchActionAt=-Infinity');click('find-date');joinReply={status:'waiting'};await tick();assert.equal(run('connectionPhase'),'waiting');
 click('cancel');
 // Manual choice sends only city title; GPS sends rounded coordinates.
 run("locationSource='manual';manualCity='Potomac, MD';locationAnchor={lat:39,lon:-77.2};lastMatchActionAt=-Infinity");
 click('preview-media');await tick();click('find-date');
 const manual=events.filter(e=>e[0]==='queue:join').at(-1)[1][0];
 assert.equal(manual.source,'manual');assert.equal(manual.city,'Potomac, MD');assert.ok(!Object.hasOwn(manual,'lat'));
 click('cancel');
 run("locationSource='gps';locationAnchor={lat:39,lon:-77.2};gpsCity='Potomac, MD';lastMatchActionAt=-Infinity");
 click('preview-media');await tick();click('find-date');
 const gps=events.filter(e=>e[0]==='queue:join').at(-1)[1][0];assert.equal(gps.source,'gps');assert.equal(gps.lon,-77.2);
 click('cancel');
 // A failed live IP request does not erase a manual or GPS choice.
 ipReply={status:'unavailable'};await run('detectServerIP(true)');assert.equal(run('locationSource'),'gps');
 ipReply=null;run('detectServerIP(true)');assert.ok(pendingLookup);
 run("locationRequest++;locationSource='manual';manualCity='Rockville, MD';locationAnchor={lat:39.1,lon:-77.15}");
 pendingLookup(null,{status:'ready',city:'Bethesda, MD',anchor:{lat:39,lon:-77.1}});await tick();assert.equal(run('locationTitle()'),'Rockville, MD');
 console.log('PASS: authenticated default IP, source-only payloads, expired lookup retry, GPS/manual fallback, late lookup does not overwrite newer choice.');
})().catch(e=>{console.error(e);process.exitCode=1});
