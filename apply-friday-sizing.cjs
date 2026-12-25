'use strict';
const fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'public','css','styles.css');
const css=fs.readFileSync(file,'utf8');
const marker='/* Nitefall Friday announcement proportions v2 */';
if(!css.includes('/* Nitefall Friday announcement v1 */')){
 console.error('Install the Friday Card update first. No changes written.');
 process.exitCode=1;
}else if(css.includes(marker)){
 console.log('Friday card sizing already updated.');
}else{
 fs.appendFileSync(file,`
${marker}
/* Landing only; preserve video layout, colors, countdown and controls. */
.app-shell .studio-home .studio-center .studio-landing-title,
.app-shell .studio-home .studio-center .studio-launch-details,
.app-shell #friday.studio-event,
.app-shell #friday .studio-event-hours,
.app-shell #friday .studio-event-count strong,
.app-shell #friday .studio-rsvp{
 font-family:"Segoe UI",system-ui,-apple-system,BlinkMacSystemFont,Arial,sans-serif;
 letter-spacing:normal
}
.app-shell #friday.studio-event{
 width:min(100%,350px);
 padding:19px 20px 18px;
 gap:8px
}
.app-shell #friday .studio-event-status{font-size:18px;font-weight:650}
.app-shell #friday .studio-event-hours{font-size:30px;font-weight:700;line-height:1.16}
.app-shell #friday .studio-event-date{font-size:15px;font-weight:400}
.app-shell #friday .studio-event-date strong{font-weight:500}
.app-shell #friday .studio-event-count strong{font-size:23px;font-weight:700;line-height:1.25}
.app-shell #friday .studio-rsvp{min-height:56px;font-size:16px;font-weight:650}
.app-shell #friday .studio-event-note{font-size:12px;font-weight:400}
@media(min-width:621px) and (min-height:731px){
 .app-shell .studio-home .studio-center{padding:25px 16px 26px}
 .app-shell .studio-home .studio-wordmark{font-size:clamp(56px,min(10.4vw,17vh),148px)}
 .app-shell .studio-home .studio-center h1.studio-landing-title{font-size:16px;margin:24px 0 8px}
 .app-shell .studio-home .studio-center .studio-launch-details{font-size:16px;margin:0 auto 26px}
}
@media(max-width:620px){
 .app-shell .studio-home .studio-wordmark{font-size:clamp(46px,17vw,88px)}
 .app-shell .studio-home .studio-center h1.studio-landing-title{font-size:15px;margin:15px 0 4px}
 .app-shell .studio-home .studio-center .studio-launch-details{font-size:15px;margin:0 auto 17px}
 .app-shell #friday.studio-event{padding:14px 16px;gap:6px}
 .app-shell #friday .studio-event-status{font-size:16px}
 .app-shell #friday .studio-event-hours{font-size:27px}
 .app-shell #friday .studio-event-date{font-size:13px}
 .app-shell #friday .studio-event-count strong{font-size:20px}
 .app-shell #friday .studio-rsvp{min-height:50px;font-size:15px}
 .app-shell #friday .studio-event-note{font-size:11px}
}
@media(min-width:621px) and (max-height:730px){
 .app-shell #friday.studio-event{padding:10px 15px;gap:5px}
 .app-shell #friday .studio-event-status{font-size:15px}
 .app-shell #friday .studio-event-hours{font-size:25px}
 .app-shell #friday .studio-event-date{font-size:13px}
 .app-shell #friday .studio-event-count strong{font-size:18px}
 .app-shell #friday .studio-rsvp{min-height:46px;font-size:14px}
 .app-shell #friday .studio-event-note{font-size:11px}
}
`);
 console.log('Updated Friday card proportions and typography.');
}
