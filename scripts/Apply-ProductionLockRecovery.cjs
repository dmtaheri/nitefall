'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
function once(s,before,after){if(s.includes(after))return s;if(s.split(before).length!==2)throw Error('Expected source anchor not found: '+before.slice(0,100));return s.replace(before,after)}
function controller(s){
 s=once(s,"const {spawn,spawnSync}=require('node:child_process');","const {spawn,spawnSync}=require('node:child_process');\nconst {windowsBoot,acquireGate}=require('./production-lock-recovery.cjs');\nlet releaseRecoveryGate=null;");
 s=once(s,"function acquire(){\n  try{lockFd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(lockFd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));}","function acquire(){\n  try{lockFd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(lockFd,JSON.stringify({pid:process.pid,time:new Date().toISOString()}));if(releaseRecoveryGate){releaseRecoveryGate();releaseRecoveryGate=null;}}");
 s=once(s,"function unlock(){if(lockFd!==null){fs.closeSync(lockFd);fs.unlinkSync(lock);lockFd=null;}}","function unlock(){try{if(lockFd!==null){fs.closeSync(lockFd);fs.unlinkSync(lock);lockFd=null;}}finally{if(releaseRecoveryGate){releaseRecoveryGate();releaseRecoveryGate=null;}}}");
 s=once(s,"if(supervised&&action!=='start')throw Error('Watchdog may only start the recorded release');","// Serialize lock acquisition and manual recovery with the watchdog.\n  releaseRecoveryGate=acquireGate(deployments,windowsBoot());\n  if(supervised&&fs.existsSync(path.join(watchDir,'paused')))throw Error('Production watchdog is paused');\n  if(supervised&&action!=='start')throw Error('Watchdog may only start the recorded release');");
 // Verify the existing watchdog integration remains in place.
 if(!s.includes("const supervised=process.connected===true")||!s.includes("production-watchdog-test-crash"))throw Error('Install previous production watchdog integration first');
 return s;
}
function workflow(s){return once(s,"      - name: Verify production watchdog safety","      - name: Verify stale-lock recovery safety\n        run: node integration/production-lock-recovery-test.cjs\n      - name: Verify production watchdog safety")}
function apply(){
 const specs=[['scripts/Production-Release.cjs',controller],['.github/workflows/nitefall-regression.yml',workflow]];
 const pending=specs.map(([name,fn])=>{const p=path.join(root,name),raw=fs.readFileSync(p,'utf8');return {p,raw,next:fn(raw.replace(/\r\n/g,'\n'))}});
 for(const {p,raw,next} of pending)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Production stale-lock recovery integration applied.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={controller,workflow};
