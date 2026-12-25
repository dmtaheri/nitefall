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
const context={MediaStream:Stream,fetch:async()=>({ok:true,json:async()=>({city:'Bethesda',country_code:'US',region_code:'MD',latitude:39,longitude:-77.1})}),document,window:{location:{href:'http://localhost:3000/',hostname:'localhost'},addEventListener(type,fn){winHandlers[type]=fn},scrollTo(){}},navigator,localStorage:{getItem(k){return store.get(k)||null},setItem(k,v){store.set(k,v)}},setTimeout(fn){timers.set(++tid,fn);return tid},clearTimeout(i){timers.delete(i)},setInterval(){return ++tid},clearInterval(){},console,URL,Date,Intl};
vm.createContext(context);vm.runInContext(['demo-matchmaking.js','app.js'].map(file=>fs.readFileSync(require('node:path').join(__dirname,'../public/js',file),'utf8')).join('\n'),context);
const run=s=>vm.runInContext(s,context);
function click(action){handlers.click({target:{closest:()=>({dataset:{action}})}})}
function fire(){const i=run('waitTimeout');assert.ok(timers.has(i),'Missing matching timer');const t=timers.get(i);timers.delete(i);t()}
const tick=()=>new Promise(setImmediate);






(async () => {
 await tick(); cameraMode='allowed';
 const events=[];
 let ack;
 context.mock={connected:true,emit(name,...args){events.push([name,args]);if(['report:submit','block:submit'].includes(name))ack=args[1]},timeout(){return this}};
 run('liveSocket=mock;approved=true;locationAnchor={lat:39,lon:-77.1};locationSource="manual";manualCity="Bethesda, MD";prefs.radius=25;lastMatchActionAt=-Infinity');
 click('preview-media'); await tick();
 assert.equal(run('mediaReady()'),true);
 run("page='date';current={id:'verified-match',live:true};connectionPhase='connected';render()");
 assert.match(app.innerHTML,/End chat · report or block/);
 click('report');
 assert.equal(run('page'),'lobby'); assert.equal(run('mediaReady()'),false);
 assert.equal(run('dialogContext'),'live-report');
 assert.match(dlg.innerHTML,/two minutes to report or block/);
 assert.equal(events[0][0],'queue:leave');
 const form={id:'live-report-form',elements:{namedItem(name){return name==='block'?{type:'checkbox',checked:true,value:'on'}:{type:'select-one',value:'spam'}}}};
 context.form=form;
 run('handleForm(form)'); assert.equal(events.at(-1)[0],'report:submit');
 assert.equal(events.at(-1)[1][0].matchId,'verified-match');
 assert.equal(events.at(-1)[1][0].reason,'spam');assert.equal(events.at(-1)[1][0].block,true);
 const count=events.length; run('handleForm(form)'); assert.equal(events.length,count);
 ack(null,{status:'unavailable',blockStatus:'blocked'}); assert.equal(run('dialogContext'),'live-report');assert.match(el('live-report-error').textContent,/Person blocked/);
 run('handleForm(form)'); ack(null,{status:'reported',blockStatus:'blocked',reportId:'a1b2c3d4-e5f6-4789-8abc-1234567890ab'});
 assert.equal(run('dialogContext'),'live-report-receipt');
 assert.match(dlg.innerHTML,/Report saved &amp; person blocked/); assert.match(dlg.innerHTML,/a1b2c3d4-e5f6-4789-8abc-1234567890ab/);
 click('close'); assert.equal(run('liveReportDraft'),null);
 run("page='date';current={id:'second-match',live:true};connectionPhase='connected';render()");
 click('report');click('live-block-only');
 assert.equal(events.at(-1)[0],'block:submit');
 assert.equal(events.at(-1)[1][0].matchId,'second-match');
 ack(null,{status:'unavailable'});assert.equal(run('dialogContext'),'live-report');
 click('live-block-only');ack(null,{status:'blocked'});
 assert.match(dlg.innerHTML,/Person blocked/);assert.match(dlg.innerHTML,/No new report was submitted/);
 console.log('PASS: report/block UI ends chat, devices off, verified match reference, pending guard, partial success, retry and separate receipts.');
})().catch(e=>{console.error(e);process.exitCode=1});
