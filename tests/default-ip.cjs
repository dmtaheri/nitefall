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
const ipRequests=[];let ipResponse;
const context={MediaStream:Stream,fetch:(url)=>{ipRequests.push(url);return new Promise(resolve=>{ipResponse=resolve})},document,window:{location:{href:'https://nitefall.example/demo?token=private#foo'},addEventListener(type,fn){winHandlers[type]=fn},scrollTo(){}},navigator,localStorage:{getItem(k){return store.get(k)||null},setItem(k,v){store.set(k,v)}},setTimeout(fn){timers.set(++tid,fn);return tid},clearTimeout(i){timers.delete(i)},setInterval(){return ++tid},clearInterval(){},console,URL,Date,Intl};
vm.createContext(context);vm.runInContext(['demo-matchmaking.js','app.js'].map(file=>fs.readFileSync(require('node:path').join(__dirname,'../public/js',file),'utf8')).join('\n'),context);
const run=s=>vm.runInContext(s,context);
function click(action){handlers.click({target:{closest:()=>({dataset:{action}})}})}
function fire(){const i=run('waitTimeout');assert.ok(timers.has(i),'Missing matching timer');const t=timers.get(i);timers.delete(i);t()}
const tick=()=>new Promise(setImmediate);







(async()=>{
 assert.equal(run('ipStatus'),'loading');
 assert.equal(ipRequests.length,1);
 assert.match(app.innerHTML,/Detecting/);
 run('captureForm=()=>{}');
 let gpsSuccess;
 navigator.geolocation={getCurrentPosition(ok){gpsSuccess=ok}};
 click('home-area');click('enable-location');
 gpsSuccess({coords:{latitude:39.02,longitude:-77.21}});
 assert.equal(run('locationTitle()'),'Potomac, MD');
 ipResponse({ok:true,json:async()=>({city:'Bethesda',country_code:'US',region_code:'MD',latitude:39,longitude:-77.1})});
 await tick();await tick();
 assert.equal(run('ipCity'),'Bethesda, MD');
 assert.equal(run('locationTitle()'),'Potomac, MD','late IP result cannot overwrite GPS');
 run('closeDialog(true)');
 assert.match(app.innerHTML,/Potomac, MD · 25 mi/);
 click('home-area');click('use-ip');run('closeDialog(true)');
 assert.equal(run('locationTitle()'),'Bethesda, MD');
 assert.equal(ipRequests.length,1,'cached result should avoid extra fetch');
 // reset and confirm the next location setup retries automatically.
 click('reset');assert.equal(run('ipStatus'),'idle');assert.equal(ipRequests.length,1);
 click('home-area');assert.equal(ipRequests.length,2);assert.equal(run('ipStatus'),'loading');
 ipResponse({ok:false,status:429});await tick();await tick();assert.equal(ipRequests.length,3);
 ipResponse({ok:true,json:async()=>({city:'Arlington',country_code:'US',region_code:'VA',latitude:38.9,longitude:-77.1})});await tick();await tick();
 assert.equal(run('locationTitle()'),'Arlington, VA');
 assert.match(dlg.innerHTML,/Use GPS \(more accurate\)/);
 console.log('PASS: automatic IP, optional GPS override, late IP result safety, cached switching, automatic retry and backup provider');
})().catch(e=>{console.error(e);process.exitCode=1});
