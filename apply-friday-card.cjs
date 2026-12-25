'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const js=path.join(__dirname,'public','js','app.js');
const css=path.join(__dirname,'public','css','styles.css');
const original=fs.readFileSync(js,'utf8');
let s=original;
function edit(before,after){
 if(s.includes(after))return;
 if(s.split(before).length!==2)throw Error('Expected one matching app.js section: '+before.slice(0,90));
 s=s.replace(before,after);
}
const marker='/* Nitefall Friday announcement v1 */';
const styles=`
${marker}
.app-shell #friday.studio-event{
 box-sizing:border-box;
 width: min(100%, 380px);
 max-width:100%;
 padding:18px 24px 16px;
 gap:9px;
 border:1px solid #7767bc;
 border-radius:12px;
 background:#302e50;
 text-align:center;
 margin:0 auto;
}
.app-shell #friday .studio-event-status{
 font-size:17px;font-weight:750;color:#c4b8ff;line-height:1.25
}
.app-shell #friday .studio-event-hours{
 color:#fff;font:750 clamp(27px,3vw,36px)/1.12 Arial,sans-serif;
 letter-spacing:-.4px
}
.app-shell #friday .studio-event-date{
 gap:6px;font-size:14px;color:#d6d9e6;line-height:1.3
}
.app-shell #friday .studio-event-date strong{font-weight:600}
.app-shell #friday .studio-event-date span{color:#c5c3db}
.app-shell #friday .studio-event-count strong{
 color:#fff;font-size:clamp(19px,1.9vw,24px);font-weight:750;line-height:1.25;
}
.app-shell #friday .studio-rsvp{
 width:100%;min-height:54px;margin:3px 0 0;padding:10px 12px;
 font-size:16px;font-weight:750;border-radius:7px;
 background:#7867df;border-color:#9588f2;color:#fff;white-space:normal;
}
.app-shell #friday .studio-rsvp:hover{background:#6957d1;border-color:#a59afb}
.app-shell #friday .studio-event-note{
 color:#c5c7dc;font-size:12px;line-height:1.3
}
@media(max-width:620px),(max-height:730px){
 .app-shell #friday.studio-event{padding:12px 15px 11px;gap:5px;max-width:360px}
 .app-shell #friday .studio-event-hours{font-size:27px}
 .app-shell #friday .studio-event-status{font-size:15px}
 .app-shell #friday .studio-event-date{font-size:13px}
 .app-shell #friday .studio-event-count strong{font-size:18px}
 .app-shell #friday .studio-rsvp{min-height:46px;font-size:15px;padding:8px 9px}
 .app-shell #friday .studio-event-note{font-size:11px}
}
@media(min-width:621px) and (max-height:640px){
 .app-shell .studio-home .studio-center{padding:21px 12px 20px}
 .app-shell .studio-home .studio-wordmark{font-size:clamp(38px,5.6vw,62px)}
 .app-shell .studio-home .studio-center h1.studio-landing-title{margin:8px 0 2px}
 .app-shell .studio-home .studio-center .studio-launch-details{margin:0 auto 9px}
 .app-shell #friday.studio-event{padding:9px 13px;gap:4px}
 .app-shell #friday .studio-event-hours{font-size:24px}
 .app-shell #friday .studio-event-date{font-size:12px}
 .app-shell #friday .studio-event-count strong{font-size:17px}
 .app-shell #friday .studio-rsvp{min-height:44px}
}
`;
try{
 edit("function eventDate(ts){return dateFormatter.format(new Date(ts))}",
 "function eventDate(ts){return dateFormatter.format(new Date(ts))}\nfunction eventPanelDate(ts){return eventDate(ts).replace(/^Friday, /,'')}");
 edit(`<div class="studio-event-status" id="event-status" '+(e.open?'':'hidden')+'><span class="event-dot '+(e.open?'live':'')+'"></span>'+(e.open?'Friday session open · Demo':'Next session')+'</div><div class="studio-event-date"><strong id="event-date">'+eventDate(e.start)+'</strong><span>8–10 PM ET</span></div><div class="studio-event-count"><span id="event-count-label" '+(e.open?'':'hidden')+'>Ends in</span>`,
 `<div class="studio-event-status" id="event-status">'+(e.open?'<span class="event-dot live"></span>Friday session open · Demo':'Friday night.')+'</div><div class="studio-event-hours">8–10 PM ET</div><div class="studio-event-date"><strong id="event-date">'+eventPanelDate(e.start)+'</strong><span aria-hidden="true">·</span><span id="event-count-label">'+(e.open?'Ends in':'Starts in')+'</span></div><div class="studio-event-count">`);
 edit(`if(status){status.hidden=!e.open;const next=e.open?'Friday session open · Demo':'Next session';if(status.textContent!==next)status.innerHTML='<span class="event-dot '+(e.open?'live':'')+'"></span>'+next;}
 if(label)label.hidden=!e.open;`,
 `if(status){status.hidden=false;const next=e.open?'Friday session open · Demo':'Friday night.';if(status.textContent!==next)status.innerHTML=(e.open?'<span class="event-dot live"></span>':'')+next;}
 if(label){label.hidden=false;label.textContent=e.open?'Ends in':'Starts in';}`);
 edit("if(date)date.textContent=eventDate(e.start);","if(date)date.textContent=eventPanelDate(e.start);");
 new vm.Script(s);
 const oldCss=fs.readFileSync(css,'utf8');
 // Preserve all existing CSS (including mobile control patches).
 if(s!==original)fs.writeFileSync(js,s);
 if(!oldCss.includes(marker))fs.appendFileSync(css,'\n'+styles);
 console.log('Friday announcement ready (safe to rerun).');
}catch(e){console.error(e.message);process.exitCode=1}
