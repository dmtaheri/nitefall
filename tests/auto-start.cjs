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
 await tick();
 const listeners={},events=[];
 context.mock={connected:true,on(n,fn){listeners[n]=fn},emit(name,...args){events.push([name,args])},timeout(){return this}};
 run('attachLiveMatchmaking(mock);approved=false;locationAnchor={lat:39,lon:-77.1};locationSource="manual";prefs.radius=25;liveMediaConsent=false;lastMatchActionAt=-Infinity');
 const ageForm=checked=>({id:'age-form',elements:{namedItem(name){return name==='adult'?{type:'checkbox',checked}:null}}});
 const submitAge=checked=>handlers.submit({preventDefault(){},target:ageForm(checked)});
 click('demo-start');assert.equal(run('dialogContext'),'age');
 submitAge(false);assert.equal(run('approved'),false);assert.equal(run('dialogContext'),'age');assert.equal(captures.length,0);
 submitAge(true);assert.equal(run('approved'),true);assert.equal(run('dialogContext'),'live-video-consent');assert.equal(captures.length,0);
 assert.ok(!events.some(e=>e[0]==='queue:join'));
 click('live-video-accept');assert.equal(run('dialogContext'),'camera-gate');
 click('camera-gate-enable');await tick();assert.equal(run('mediaReady()'),false);assert.equal(run('dialogContext'),'camera-gate');assert.ok(!events.some(e=>e[0]==='queue:join'));
 cameraMode='allowed';click('camera-gate-enable');await tick();
 assert.equal(run('page'),'queue');assert.equal(run('mediaReady()'),true);assert.ok(events.some(e=>e[0]==='queue:join'));
 click('cancel');assert.equal(run('mediaReady()'),false);
 // Returning visitor with remembered access still needs age confirmation, but
 // does not need another Start or a redundant app-level media gate.
 run('approved=false;liveMediaConsent=true;lastMatchActionAt=-Infinity');
 click('find-date');assert.equal(run('dialogContext'),'age');submitAge(true);await tick();assert.equal(run('page'),'queue');
 click('cancel');
 // Permission cancellation invalidates even a late successful browser reply.
 run('approved=false;rememberedMediaAccess=false;lastMatchActionAt=-Infinity');
 click('find-date');submitAge(true);assert.equal(run('dialogContext'),'camera-gate');
 cameraMode='pending';click('camera-gate-enable');await tick();assert.ok(pendingCamera);
 click('close');const late=makeStream({video:true,audio:true});pendingCamera(late);await tick();
 assert.ok(late.getTracks().every(t=>t.readyState==='ended'));assert.equal(run('mediaReady()'),false);assert.notEqual(run('page'),'queue');
 // Location entered after age approval also continues automatically.
 cameraMode='allowed';
 run('locationAnchor=null;approved=true;rememberedMediaAccess=false;lastMatchActionAt=-Infinity');
 click('find-date');assert.equal(run('dialogContext'),'location');
 run('locationAnchor={lat:39,lon:-77.1};locationSource="manual";cityQuery=""');
 const locationForm={id:'location-form',elements:{namedItem(name){return name==='radius'?{value:'25'}:name==='citySearch'?{value:''}:null}}};
 handlers.submit({preventDefault(){},target:locationForm});assert.equal(run('dialogContext'),'camera-gate');
 click('camera-gate-enable');await tick();assert.equal(run('page'),'queue');
 click('cancel');
 console.log('PASS: age and location confirmation continue automatically; consent stays required, denied permissions prevent searching, retry and remembered access work, cancellation releases late media.');
})().catch(e=>{console.error(e);process.exitCode=1});
