'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'public','js','app.js');
const original=fs.readFileSync(file,'utf8');
let updated=original;
const fixes=[
 ["const demoCities=[","let demoCities=["],
 ["(ipAttempt==='IP.SB'?'Trying backup IP lookup…':'Checking your approximate area by IP…')","(ipAttempt==='IP.SB'&&!localMatchMode?'Trying backup IP lookup…':'Checking your approximate area by IP…')"],
 ["async function detectIP(preferIP=false){\n if(ipStatus==='loading')return;",
 `async function loadLocationCatalog(){
 try{
  const res=await fetch('/api/location/cities',{cache:'no-store',credentials:'same-origin'});
  if(!res.ok)return;
  const data=await res.json();
  if(Array.isArray(data.cities)&&data.cities.length>0&&data.cities.length<=200&&data.cities.every(c=>Array.isArray(c)&&c.length===3&&typeof c[0]==='string'&&validCoordinates(c[1],c[2]))&&!locationEditing()&&page!=='date'&&page!=='queue')demoCities=data.cities;
 }catch{}
}
async function detectServerIP(preferIP=false){
 if(ipStatus==='loading'||!liveSocket?.connected)return false;
 const ticket=++ipRequest,locationTicket=locationRequest;
 ipStatus='loading';ipAttempt='IP.SB';ipFailure='';if(locationSource!=='gps')locationMessage='';paintLocation();
 try{
  const result=await new Promise(resolve=>liveSocket.timeout(6500).emit('location:ip',{refresh:preferIP},(err,value)=>resolve(err?null:value)));
  if(ticket!==ipRequest)return false;
  if(result?.status==='ready'&&typeof result.city==='string'&&validCoordinates(result.anchor?.lat,result.anchor?.lon)){
   ipAnchor=roundedLocation(result.anchor.lat,result.anchor.lon);ipCity=result.city;ipProvider='IP.SB';ipStatus='ready';ipFailure='';
   if(locationSource==='none'||locationSource==='ip'||(preferIP&&locationTicket===locationRequest&&locationEditing())){
    locationAnchor=ipAnchor;locationSource='ip';manualCity='';gpsCity='';locationMessage='';
   }
   return true
  }
  ipStatus=result?.status==='outside'?'outside':'error';ipAnchor=null;ipCity='';ipProvider='';
  ipFailure=result?.status==='outside'?'IP estimate is outside the supported DMV area. Choose your city or GPS if this is wrong.':result?.status==='rate-limited'?'IP lookup is temporarily limited. Try again shortly, or choose a city or GPS.':'IP lookup unavailable. Choose your city or use GPS.';
  if(locationSource==='none'||locationSource==='ip'){locationAnchor=null;locationSource='none'}
  return false;
 }finally{if(ticket===ipRequest){ipAttempt='';paintLocation()}}
}
async function detectIP(preferIP=false){
 if(localMatchMode)return detectServerIP(preferIP);
 if(ipStatus==='loading')return;`],
 ["function defaultIP(){\n if(locationSource!=='none'||locationStatus==='requesting')return;",
 `function defaultIP(){
 if(localMatchMode&&!liveSocket?.connected)return;
 if(locationSource!=='none'||locationStatus==='requesting')return;`],
 ["  lat:locationAnchor.lat,lon:locationAnchor.lon,radius:prefs.radius,",
 `  source:locationSource,
  ...(locationSource==='manual'?{city:manualCity||demoCities.find(c=>c[1]===locationAnchor.lat&&c[2]===locationAnchor.lon)?.[0]}:locationSource==='gps'?{lat:locationAnchor.lat,lon:locationAnchor.lon}:{}),
  radius:prefs.radius,`],
 ["  if(response?.status==='banned'){showLiveBan(response);return}\n  if(response?.status==='rate-limited'){",
 `  if(response?.status==='banned'){showLiveBan(response);return}
  if(response?.status==='location-refresh'){
   connectionPhase='searching';render();
   detectIP(true).then(ok=>{
    if(liveRequestId!==requestId||page!=='queue'||dialogContext==='location')return;
    if(ok&&locationSource==='ip'&&locationAnchor){liveQueueJoin();return}
    leaveLiveQueue();stopCamera();stopMic();go('lobby');notify('Choose your location or retry IP before starting.');
   });
   return
  }
  if(response?.status==='rate-limited'){`],
 [" liveSocket=s;\n s.on('connect',()=>{\n  if(page==='queue'",
 ` liveSocket=s;
 s.on('connect',()=>{
  // Default live IP lookup occurs only after the anonymous session is authenticated.
  loadLocationCatalog();defaultIP();
  if(page==='queue'`],
 ["On page load, Nitefall automatically requests an approximate location from ipapi.co using your public IP address. If unavailable, it tries the evaluation endpoint from IP.SB. Each attempted provider receives your public IP address; the browser does not send GPS coordinates or manually selected cities. Production IP lookup needs an approved service or server-side database.",
 "In private live testing, Nitefall requests an approximate city from IP.SB after the anonymous session connects. For the configured ngrok tunnel, the backend uses the proxy-observed public IP; on localhost, IP.SB estimates the server computer’s public IP. IP.SB receives the lookup IP. Nitefall caches only the resulting approximate city for up to 30 minutes per anonymous session in server memory. The standalone simulation uses browser-side ipapi.co and IP.SB if available. GPS and manually selected cities are not sent to those IP services. Production proxy trust and provider terms require review."],
 ["The rounded matching location and radius are sent to the Nitefall backend and held in its active matchmaking memory.",
 "The backend validates the selected city, or checks rounded browser-reported GPS coordinates against its supported city list; IP mode uses a server-derived city center. Matching location, radius and source are held in active matchmaking memory. The private admin sees source only during active searches or calls, not coordinates."],
 ["The displayed nearby city is estimated locally using supported city centers, not an address lookup. City selection does not verify your physical location.",
 "The displayed city is approximate, not an address lookup. IP estimates, manual city selection and browser-reported GPS do not verify physical location."],
 ["IP lookup uses ipapi.co and, if unavailable, IP.SB. Each attempted provider receives your public IP. IP, GPS or a supported DMV city is required. GPS and manual coordinates are not sent to either provider. Demo guests and distances are fictional.",
 "IP lookup uses IP.SB in private live testing and browser-side providers in the standalone simulation. Providers receive the lookup IP. Use IP, GPS or a supported city. GPS and manual locations are not sent to IP services."],
 ["Current HTML: approximate IP lookup through ipapi.co, with IP.SB as a fallback; each attempted provider sees your IP address.",
 "Private live testing uses backend IP.SB lookup; the standalone simulation uses browser-side ipapi.co and IP.SB. IP lookup providers receive the lookup IP."],
 ["Current approximate IP lookup providers: ipapi.co and IP.SB fallback.","Current private live-test IP lookup provider: IP.SB through the Nitefall server; standalone simulation uses ipapi.co and IP.SB. Providers receive IP addresses and have their own terms."]
];
for(const [before,after] of fixes){
 if(updated.includes(after))continue;
 if(updated.split(before).length!==2){console.error('Expected code not found exactly once: '+before.slice(0,80)+'. No files changed.');process.exit(1)}
 updated=updated.replace(before,after);
}
new vm.Script(updated,{filename:file});
if(updated!==original)fs.writeFileSync(file,updated);
console.log('Backend location UI installed. Existing layout, GPS, manual city, analytics disclosure and onboarding preserved.');
