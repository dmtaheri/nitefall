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
 run('captureForm=()=>{};locationAnchor=null;locationSource="none"');
 let success,failure;
 navigator.geolocation={getCurrentPosition(ok,err){success=ok;failure=err}};
 click('home-area');click('enable-location');
 success({coords:{latitude:39.02,longitude:-77.21}});
 assert.equal(run('locationSource'),'gps');
 assert.equal(run('gpsCity'),'Potomac, MD');
 assert.equal(run('locationTitle()'),'Potomac, MD');
 assert.match(run('locationLabel()'),/^Potomac, MD · /);
 assert.equal(run('locationAnchor.lat'),39.0);
 assert.equal(run('locationAnchor.lon'),-77.2);
 assert.match(dlg.innerHTML,/Potomac, MD/);
 run('closeDialog(true)');
 assert.match(app.innerHTML,/Potomac, MD/);
 click('home-area');click('enable-location');
 success({coords:{latitude:39.0,longitude:-76.95}});
 assert.notEqual(run('gpsCity'),'Potomac, MD');
 click('close');
 assert.equal(run('gpsCity'),'Potomac, MD');
 click('home-area');click('enable-location');
 success({coords:{latitude:34,longitude:-118}});
 assert.equal(run('gpsCity'),'Potomac, MD');
 assert.match(run('locationMessage'),/not close to a supported DMV city/);
 click('close');
 // A manual selection overrides GPS; cancellation restores the prior location.
 click('home-area');run('applyCity(demoCities.findIndex(c=>c[0]==="Arlington, VA"))');
 assert.equal(run('locationTitle()'),'Arlington, VA');assert.equal(run('gpsCity'),'');
 click('close');assert.equal(run('gpsCity'),'Potomac, MD');
 // IP results have their own label and do not expose exact coordinates.
 run('ipAnchor={lat:39,lon:-77.1};ipCity="Bethesda, MD";ipStatus="ready"');
 click('home-area');click('use-ip');assert.equal(run('locationTitle()'),'Bethesda, MD');assert.equal(run('gpsCity'),'');
 click('close');assert.equal(run('gpsCity'),'Potomac, MD');
 winHandlers.pagehide();assert.equal(run('gpsCity'),'');
 console.log('PASS: GPS city label, rounded matching anchor, popup cancel/restore, out-of-area failure, manual/IP override, page cleanup');
})().catch(e=>{console.error(e);process.exitCode=1});
