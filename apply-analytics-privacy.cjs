'use strict';
// Small, idempotent edit of the hidden Privacy policy. Do not replace app.js,
// since local fixes may have been applied after the last delivered ZIP.
const fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'public','js','app.js');
const old='Nothing is sent to an analytics service.';
const addition=' Private live testing also collects operational analytics on the Nitefall server: anonymous session IDs by Eastern calendar day, coarse mobile/desktop categories, aggregate approximate search areas, matchmaking wait and duration totals, and concurrency. No raw user-agent, IP address, GPS coordinates, or chat content are stored in analytics. Analytics records are retained for up to 42 calendar days while the server is running. These server-side measurements are separate from optional local demo metrics; clearing local metrics does not delete server records.';
const source=fs.readFileSync(file,'utf8');
if(source.includes(addition)){console.log('Analytics privacy disclosure already installed.');process.exit(0);}
if(source.split(old).length!==2){console.error('Could not find the original privacy text exactly once. No files changed.');process.exit(1);}
fs.writeFileSync(file,source.replace(old,old+addition));
console.log('Updated hidden Privacy policy only.');
