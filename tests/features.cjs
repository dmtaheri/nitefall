const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const elements=new Map();
function el(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){},toggle(){}},addEventListener(){},setAttribute(){},removeAttribute(){},scrollIntoView(){},showModal(){this.open=true},close(){this.open=false},play(){return Promise.resolve()},focus(){},select(){}});return elements.get(id)}
const app=el('app'),dlg=el('dialog'),store=new Map(),timers=new Map();let tid=0;
const handlers={},winHandlers={};
const document={body:el('body'),querySelector(sel){const id=sel.replace('#','');if(sel==='.studio-you'||sel==='.studio-date-partner')return app.innerHTML.includes(sel.slice(1))?el(sel):null;return ['app','dialog','toast'].includes(id)||app.innerHTML.includes('id="'+id+'"')||dlg.innerHTML.includes('id="'+id+'"')?el(id):null},addEventListener(type,fn){handlers[type]=fn}};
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
 const clickKey=(key)=>handlers.keydown({key,target:{closest:()=>null},preventDefault(){}});
 run("locationAnchor={lat:38.98,lon:-77.1};locationSource='manual';manualCity='Bethesda, MD';approved=true");
 click('privacy');click('policy-legal');assert.match(dlg.innerHTML,/Browser compatibility/);
 click('compatibility-open');assert.match(dlg.innerHTML,/WebRTC/);assert.match(dlg.innerHTML,/WebSocket/);click('support-back');
 click('captcha-open');assert.match(dlg.innerHTML,/Bot protection preview only/);click('captcha-fail');assert.match(dlg.innerHTML,/Check unsuccessful/);click('captcha-retry');click('captcha-pass');assert.match(dlg.innerHTML,/No real CAPTCHA token/);click('support-back');
 click('service-preview-menu');click('preview-state:expired');assert.equal(run('dialogContext'),'expired-session');assert.match(dlg.innerHTML,/Session expired/);click('renew-demo-session');assert.equal(run('approved'),false);assert.equal(run('page'),'home');
 click('privacy');click('policy-legal');click('service-preview-menu');click('preview-state:not-found');assert.equal(run('page'),'service');assert.match(app.innerHTML,/404/);click('service-exit');
 click('privacy');click('policy-legal');click('service-preview-menu');click('preview-state:server-error');assert.match(app.innerHTML,/500/);click('service-exit');
 cameraMode='allowed';run('approved=true');click('preview-media');await tick();assert.equal(run('mediaReady()'),true);
 run('const originalPool=pool;pool=()=>[]');click('demo-start');assert.equal(run('page'),'queue');assert.match(app.innerHTML,/queue-wait-detail/);assert.match(app.innerHTML,/Waiting (?:\d+m )?\d+s/);assert.doesNotMatch(app.innerHTML,/Live wait estimate unavailable/);
 fire();assert.equal(run('connectionPhase'),'waiting');const initial=run('queueStartedAt');fire();assert.equal(run('queueStartedAt'),initial);assert.match(app.innerHTML,/network-quality-dot/);
 run('productMetrics.enabled=true;productMetrics.matched=3;productMetrics.waitTotalMs=15000');assert.match(run('queueWaitText()'),/^Waiting (?:\d+m )?\d+s$/);assert.equal(run('metricSnapshot().averageMatchSeconds'),5);
 clickKey('Escape');assert.equal(run('page'),'lobby');assert.equal(run('queueStartedAt'),null);assert.equal(run('mediaReady()'),false);
 console.log('PASS: compatibility, CAPTCHA preview, session expiry popup/reset, 404/500 states, queue clock, local average, network indicator, Esc to stop');
})().catch(e=>{console.error(e);process.exitCode=1});
