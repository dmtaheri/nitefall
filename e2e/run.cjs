'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { startFixture } = require('./server.cjs');
const TIMEOUT=12000;
const action=(p,name)=>p.locator('[data-action="'+name+'"]');
async function check(p,fn,description,arg,timeout=TIMEOUT){
    try { await p.waitForFunction(fn,arg,{timeout}); }
    catch(e){ throw Error(description+': '+e.message.split('\n')[0]); }
}
async function visible(locator){await locator.waitFor({state:'visible',timeout:TIMEOUT})}
async function bootstrap(p){
    await p.goto(p.fixtureOrigin,{waitUntil:'domcontentloaded'});
    await check(p,()=>typeof liveSocket!=='undefined'&&liveSocket?.connected===true&&liveSchedule?.matchingOpen===true,
        'Socket.IO session and private test schedule must initialize (check public/index.html loads socket.io.js and socket-client.js)');
    await check(p,()=>ipStatus!=='loading','Manual-location selection must be available');
}
async function newUser(browser,fixture,contexts,errors,{mobile=false,deny=false}={}){
    const context=await browser.newContext({
        viewport:mobile?{width:390,height:844}:{width:1440,height:900},
        ...(mobile?{isMobile:true,hasTouch:true,deviceScaleFactor:2}:{}),
        permissions:['camera','microphone'], serviceWorkers:'block'
    });
    contexts.push(context);
    await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        return url.origin===fixture.origin?route.continue():route.abort();
    });
    // Real native RTCPeerConnection, but use host candidates on the same machine
    // instead of contacting the public STUN provider during CI.
    await context.addInitScript(({deny})=>{
        const Native=window.RTCPeerConnection;
        if(Native)window.RTCPeerConnection=class extends Native{
            constructor(configuration,...rest){super({...configuration,iceServers:[]},...rest)}
        };
        if(deny)navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Simulated denial','NotAllowedError')};
    },{deny});
    const p=await context.newPage();
    p.fixtureOrigin=fixture.origin;
    p.setDefaultTimeout(TIMEOUT);
    p.on('pageerror',e=>errors.push(e.message));
    await bootstrap(p);
    return p;
}
async function prepare(p,{city='Bethesda, MD',radius=25,verifyAge=false}={}){
    // The location is set using the real city picker; no coordinates or queue
    // packets are injected by the browser tests.
    await p.locator('[data-action="demo-start"], [data-action="find-date"]').click();
    const form=p.locator('#location-form');
    if(await form.isVisible()){
        await form.locator('#city-search').fill(city);
        await form.getByRole('button',{name:city,exact:true}).click();
        const slider=form.locator('input[name="radius"]');
        await slider.press('Home');
        for(let n=5;n<radius;n+=5)await slider.press('ArrowRight');
        await action(p,'location-done').click();
    }
    if(await p.locator('#age-form').isVisible()){
        if(verifyAge){
            await action(p,'age-confirm').click();
            await check(p,()=>document.querySelector('#age-error')?.textContent.includes('18'),'Unchecked age gate rejects Start');
            assert.equal(await p.evaluate(()=>cameraLive()||micLive()),false);
        }
        await p.locator('#age-form input[name="adult"]').check();
        await action(p,'age-confirm').click();
    }
    // No second Start click: adult confirmation advances to media consent.
    if(!await p.evaluate(()=>liveMediaConsent)){
        const consent=action(p,'live-video-accept');
        await visible(consent);
        await consent.click();
    }
}
async function enable(p){
    // Remembered permission may skip the gate after reload; either path must
    // acquire actual browser-provided fake tracks and join the queue.
    await check(p,()=>document.querySelector('[data-action="camera-gate-enable"]')|| (cameraLive()&&micLive()),'Media permission gate or active media');
    if(await action(p,'camera-gate-enable').isVisible())await action(p,'camera-gate-enable').click();
    await check(p,()=>cameraLive()&&micLive()&&['queue','date'].includes(page),'Camera and mic active and Start completed');
}
async function start(p,opts){await prepare(p,opts);await enable(p)}
async function queued(p){
    await check(p,()=>page==='queue'&&connectionPhase==='waiting'&&cameraLive()&&micLive()&&!document.querySelector('#remote-video'),'Searching with preview and no partner');
}
async function connected(p){
    await check(p,()=>{
        const v=document.querySelector('#remote-video');
        return page==='date'&&livePeer?.pc.connectionState==='connected'&&v?.srcObject?.getVideoTracks().some(t=>t.readyState==='live')&&v.srcObject.getAudioTracks().some(t=>t.readyState==='live')&&v.videoWidth>0&&v.readyState>=2;
    },'Connected WebRTC video frame and live remote audio track',undefined,20000);
    await check(p,async()=>{
        if(!livePeer)return false;
        const stats=await livePeer.pc.getStats();
        const inbound=[...stats.values()].filter(s=>s.type==='inbound-rtp'&&s.packetsReceived>0);
        return ['audio','video'].every(k=>inbound.some(s=>(s.kind||s.mediaType)===k));
    },'Actual incoming audio and video RTP packets',undefined,12000);
    await check(p,()=>{const v=document.querySelector('#remote-video');return !!v&&!v.muted&&!v.paused&&v.volume>0&&micLive()&&!livePeer.muted},'Both microphones and partner playback on by default');
    await visible(action(p,'next'));
}
async function matchId(p){return p.evaluate(()=>current?.live?current.id:null)}
async function chat(from,to,message){
    await from.locator('#chat-form input[name="message"]').fill(message);
    await action(from,'chat-submit').click();
    await visible(to.locator('#chat .bubble').filter({hasText:message}));
    await visible(from.locator('#chat .bubble.me').filter({hasText:message}));
    assert.equal(await to.locator('#chat .bubble').filter({hasText:message}).textContent(),message);
}
async function stop(p,which='end'){
    // Keep references to the actual tracks to prove Stop releases them,
    // rather than only hiding the camera preview.
    await p.evaluate(()=>{window.__e2eTracks=[...(cameraStream?.getTracks()||[]),...(micStream?.getTracks()||[])]});
    assert.ok(await p.evaluate(()=>window.__e2eTracks.length>=2));
    await action(p,which).click();
    await check(p,()=>!cameraLive()&&!micLive()&&!livePeer&&window.__e2eTracks.every(t=>t.readyState==='ended')&&!document.querySelector('#remote-video'),'Stop releases both media devices and closes peer');
}
async function until(fn,description){
    const end=Date.now()+TIMEOUT;
    while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,40))}
    throw Error(description);
}
const results=[];
async function scenario(browser,name,run){
    const before=Date.now(),contexts=[],errors=[];
    const fixture=await startFixture();
    let failure;
    try{
        const user=opts=>newUser(browser,fixture,contexts,errors,opts);
        await run(fixture,user);
        assert.deepEqual(errors,[],'Unexpected browser JavaScript error');
    }catch(e){failure=e;console.error('FAIL:',name,'\n',e.stack||e)}
    finally{
        for(const ctx of contexts)await ctx.close().catch(e=>{failure||=e});
        try{await fixture.close()}catch(e){failure||=e;console.error(e)}
    }
    results.push({name,pass:!failure,seconds:((Date.now()-before)/1000).toFixed(1)});
    if(!failure)console.log('PASS:',name);
}
async function main(){
    const browser=await chromium.launch({headless:true,args:[
        '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
        '--allow-loopback-in-peer-connection','--autoplay-policy=no-user-gesture-required','--disable-features=WebRtcHideLocalIpsWithMdns'
    ]});
    try{
        await scenario(browser,'Age gate, media consent, permission denial and no queue',async(f,user)=>{
            const a=await user({deny:true});
            await prepare(a,{verifyAge:true});
            await action(a,'camera-gate-enable').click();
            await check(a,()=>document.querySelector('#dialog')?.textContent.includes('permission was denied'),'Permission denial displayed');
            assert.equal(await a.evaluate(()=>cameraLive()||micLive()),false);
            assert.equal(f.stats().waiting,0);
            assert.equal(f.stats().conversations,0);
        });
        await scenario(browser,'Manual location and mutual radius prevent distant matching',async(f,user)=>{
            const a=await user(),b=await user();
            await start(a,{city:'Bethesda, MD',radius:5});await queued(a);
            await start(b,{city:'Baltimore, MD',radius:5});await queued(b);
            assert.equal(f.stats().waiting,2);
            assert.equal(f.stats().conversations,0);
            await stop(a,'cancel');await stop(b,'cancel');
            await until(()=>f.stats().waiting===0,'Stop must clear both queue entries');
        });
        await scenario(browser,'Two browsers: real media, bidirectional chat, Next and mobile layout',async(f,user)=>{
            const a=await user({mobile:true}),b=await user(),c=await user();
            await start(a,{verifyAge:true});await queued(a);
            await start(b);
            await Promise.all([connected(a),connected(b)]);
            const first=await matchId(a);
            assert.ok(first);assert.equal(await matchId(b),first);
            assert.equal(f.stats().conversations,1);
            assert.equal(await action(a,'remote-sound').count(),0,'No redundant partner sound button while audio is playing');
            assert.equal(await action(b,'remote-sound').count(),0,'No redundant partner sound button on either side');
            await chat(a,b,'Hello from the mobile browser');
            await chat(b,a,'<b>Literal chat text</b>');
            assert.equal(await a.locator('#chat .bubble b').count(),0,'Chat must render text, not HTML');
            // Playwright clicks the actual Next control in a phone-sized layout.
            await action(a,'next').click();
            await Promise.all([queued(a),queued(b)]);
            assert.equal(f.stats().conversations,0,'Immediately skipped pair must not rematch');
            await start(c);
            await connected(c);
            const newId=await matchId(c);
            assert.notEqual(newId,first);
            const ids=await Promise.all([matchId(a),matchId(b)]);
            assert.equal(ids.filter(id=>id===newId).length,1);
            const partner=ids[0]===newId?a:b;
            await connected(partner);
            await stop(ids[0]===newId?b:a,'cancel');
            await stop(c);
            await queued(partner);
            assert.equal(f.stats().conversations,0);
        });
        await scenario(browser,'Refresh releases old match, keeps session and permits rematch',async(f,user)=>{
            const a=await user(),b=await user();
            await start(a);await queued(a);await start(b);
            await Promise.all([connected(a),connected(b)]);
            const first=await matchId(a),count=f.sessions.size;
            await bootstrap(b);
            await queued(a);
            assert.equal(f.sessions.size,count,'Refresh should resume anonymous session');
            assert.equal(await b.evaluate(()=>cameraLive()||micLive()),false,'Reload must not automatically transmit media');
            // The saved location and age are reused, but consent still applies.
            await start(b);
            await Promise.all([connected(a),connected(b)]);
            assert.notEqual(await matchId(a),first);
            assert.equal(await matchId(a),await matchId(b));
            await stop(b);await queued(a);
        });
        await scenario(browser,'Report and block end media and exclude existing sessions',async(f,user)=>{
            const a=await user(),b=await user();
            await start(a);await queued(a);await start(b);
            await Promise.all([connected(a),connected(b)]);
            const first=await matchId(a);
            await a.evaluate(()=>{window.__e2eTracks=[...cameraStream.getTracks(),...micStream.getTracks()]});
            await action(a,'report').click();
            await check(a,()=>!cameraLive()&&!micLive()&&!livePeer&&window.__e2eTracks.every(t=>t.readyState==='ended'),'Reporting stops sharing immediately');
            await queued(b);
            await a.locator('#live-report-form select[name="reason"]').selectOption('hate_speech');
            await a.locator('#live-report-form input[name="block"]').check();
            await a.locator('#live-report-submit').click();
            await check(a,()=>document.querySelector('#dialog')?.textContent.includes('Report saved & person blocked'),'Report and block confirmation');
            assert.equal(f.reports.length,1);
            assert.equal(f.reports[0].matchId,first);
            assert.equal(f.reports[0].reason,'hate_speech');
            assert.notEqual(f.reports[0].reporter,f.reports[0].reported);
            assert.equal(f.pairs.size,1);
            await a.locator('#dialog [data-action="close"]').filter({hasText:'Done'}).click();
            // Reload to clear the temporary Next/Report skip preference but
            // preserve the same anonymous cookie and server-side block.
            await bootstrap(a);
            await start(a);await queued(a);
            assert.equal(f.stats().waiting,2);
            assert.equal(f.stats().conversations,0);
        });
    }finally{await browser.close()}
    const passed=results.filter(r=>r.pass).length;
    const summary='## Nitefall real-browser checks (Chromium)\n\n'+passed+'/'+results.length+' scenarios passed\n\n| Scenario | Result | Duration |\n| --- | --- | --- |\n'+results.map(r=>'| '+r.name+' | '+(r.pass?'PASS':'FAIL')+' | '+r.seconds+' s |').join('\n')+'\n';
    console.log(summary);
    if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
    if(passed!==results.length)process.exitCode=1;
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1});
