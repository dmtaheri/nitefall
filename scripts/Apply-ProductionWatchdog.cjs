'use strict';
// Guarded textual changes to the known production controller, preserving local fixes.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
function once(s,before,after){
 if(s.includes(after))return s;
 if(s.split(before).length!==2)throw Error('Expected unique source anchor not found: '+before.slice(0,110));
 return s.replace(before,after);
}
function transformController(s){
 s=once(s,"const dev=path.resolve(__dirname,'..');", "const supervised=process.connected===true&&process.env.NITEFALL_PRODUCTION_SUPERVISED==='1';\nconst dev=supervised?path.resolve(process.env.NITEFALL_PRODUCTION_REPO||''):path.resolve(__dirname,'..');");
 const minimal="'PATH','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','LANG','TZ','USERNAME','USERDOMAIN'";
 const extra=",'OS','SYSTEMDRIVE','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA','COMMONPROGRAMFILES','HOMEDRIVE','HOMEPATH','PUBLIC','COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'";
 if(s.includes(minimal+']'))s=s.replace(minimal+']',minimal+extra+']');
 if(!s.includes("'SYSTEMDRIVE'")&&!s.includes('SYSTEMDRIVE'))throw Error('Check Windows child environment allowlist');
 if(s.includes("stdio:['ignore','pipe','pipe']"))s=once(s,"stdio:['ignore','pipe','pipe']","stdio:path.basename(exe).toLowerCase()==='pg_ctl.exe'&&args.some(a=>a==='start'||a==='stop')?'ignore':['ignore','pipe','pipe']");
 if(!s.includes("pg_ctl.exe'&&args.some"))throw Error('Check pg_ctl Windows pipe fix');
 s=once(s,"let quitting=false, liveChild=null, pgStarted=false, lockFd=null;", "let quitting=false, liveChild=null, pgStarted=false, lockFd=null;\nconst watchDir=path.join(prod,'Watchdog');\nfunction reportWatch(status,failures=0){if(supervised&&process.connected)try{process.send({type:'production-watchdog',status,failures},()=>{})}catch{}}");
 s=once(s,"if(pgStarted) {\n    run(pgTool(),['-D',data,'-m','fast','-w','-t','60','stop'],{timeout:70000,quiet:true,env:childEnv});\n    pgStarted=false;\n  }","if(pgStarted) {\n    const ctl=pgTool();\n    const st=run(ctl,['-D',data,'status'],{allowFailure:true,quiet:true,env:childEnv}).status;\n    if(st===0)run(ctl,['-D',data,'-m','fast','-w','-t','60','stop'],{timeout:70000,quiet:true,env:childEnv});\n    else if(st!==3)throw Error('Production database status uncertain; inspect before restart');\n    pgStarted=false;\n  }");
 if(!s.includes("stdio:supervised?['ignore','ignore','ignore','ipc']:privateReadiness?['inherit','inherit','inherit','ipc']:'inherit'"))
  s=once(s,"env:{...childEnv,NITEFALL_ENV:'production',NODE_ENV:'production'},stdio:'inherit',windowsHide:true","env:{...childEnv,NITEFALL_ENV:'production',NODE_ENV:'production',...(supervised?{NITEFALL_PRODUCTION_CONTROLLER:'1'}:{})},stdio:supervised?['ignore','ignore','ignore','ipc']:'inherit',windowsHide:true");
 if(!s.includes("if(child.connected){\n      try{child.send({type:'production-controller-stop'},()=>{})}catch{}"))
  s=once(s,"if(quitting)for(let i=0;i<16&&alive(child);i++)await delay(1000);","if(supervised&&child.connected){\n      try{child.send({type:'production-controller-stop'},()=>{})}catch{}\n      for(let i=0;i<16&&alive(child);i++)await delay(1000);\n    }else if(quitting)for(let i=0;i<16&&alive(child);i++)await delay(1000);");
 s=once(s,"// Recovery is intentionally manual and only possible when no managed PID","if(supervised&&action!=='start')throw Error('Watchdog may only start the recorded release');\n  if(!supervised&&fs.existsSync(path.join(watchDir,'installed'))&&!fs.existsSync(path.join(watchDir,'paused')))throw Error('Pause the production watchdog before manual production operations');\n  // Recovery is intentionally manual and only possible when no managed PID");
 s=once(s,"if(!s.active) {\n    if(action!=='start')","if(!s.active) {\n    if(supervised)throw Error('No previously approved active release');\n    if(action!=='start')");
 s=once(s,"const result=await transition({state:s,target,persist,launch,ready,stop,cancelled:()=>quitting,simulate:action==='test-rollback',onEvent:console.log});","let result;\n  if(supervised){\n    // An ordinary restart never changes the approved active release or retries a different release.\n    const child=await launch(target);await ready(child);\n    if(quitting)throw Error('cancelled');\n    note(s,'watchdog-startup-healthy',target.sha);persist(s);result={child,rolledBack:false};\n  }else result=await transition({state:s,target,persist,launch,ready,stop,cancelled:()=>quitting,simulate:action==='test-rollback',onEvent:console.log});");
 s=once(s,"while(alive(result.child)&&!quitting)await delay(500);","if(supervised){\n    let failures=0, nextProbe=0;\n    reportWatch('healthy');\n    while(alive(result.child)&&!quitting){\n      if(Date.now()>=nextProbe){\n        let ok=false;try{ok=await probe(result.child)}catch{}\n        if(quitting)break;\n        failures=ok?0:failures+1;reportWatch(ok?'healthy':'unresponsive',failures);\n        if(failures>=3){note(s,'application-unhealthy',s.active.sha);persist(s);throw Error('Three production health probes failed');}\n        nextProbe=Date.now()+10000;\n      }\n      await delay(500);\n    }\n  }else while(alive(result.child)&&!quitting)await delay(500);");
 s=once(s,"process.on('SIGINT',()=>{quitting=true;});","if(supervised){\n  process.on('disconnect',()=>{quitting=true;});\n  process.on('message',msg=>{\n    if(msg?.type==='production-watchdog-stop')quitting=true;\n    if(msg?.type==='production-watchdog-test-crash'&&liveChild&&alive(liveChild))liveChild.kill();\n  });\n}\nprocess.on('SIGINT',()=>{quitting=true;});");
 s=once(s,"finally{unlock();}","finally{unlock();if(supervised&&process.connected)process.disconnect();}");
 return s;
}
function transformServer(s){
 if(s.includes("if(managedProduction){\n    process.on('disconnect',()=>watchdogShutdown());\n    process.on('message',msg=>{if(msg?.type==='production-controller-stop')watchdogShutdown()});"))return s;
 return once(s,"const eventLog=configureEventLog();","// Private IPC from the production release controller, never an HTTP endpoint.\nif(config.name==='production'&&process.env.NITEFALL_PRODUCTION_CONTROLLER==='1'&&process.connected){\n    process.on('disconnect',()=>watchdogShutdown());\n    process.on('message',msg=>{if(msg?.type==='production-controller-stop')watchdogShutdown()});\n}\nconst eventLog=configureEventLog();");
}
function transformHealth(s){return once(s,"watchdog:profileFor().name==='production'?{status:'not-configured',events:[]}:dashboardState()","watchdog:profileFor().name==='production'?dashboardState(runtimeDirectory('Watchdog')):dashboardState()")}
function transformWorkflow(s){return once(s,"      - name: Verify backup retention rules","      - name: Verify production watchdog safety\n        run: node integration/production-watchdog-test.cjs\n      - name: Verify backup retention rules")}
function apply(){
 const specs=[['scripts/Production-Release.cjs',transformController],['server.js',transformServer],['system-health.js',transformHealth],['.github/workflows/nitefall-regression.yml',transformWorkflow]];
 const pending=specs.map(([name,fn])=>{const p=path.join(root,name),raw=fs.readFileSync(p,'utf8'),original=raw.replace(/\r\n/g,'\n');return {p,raw,next:fn(original)}});
 for(const {p,raw,next} of pending)if(raw.replace(/\r\n/g,'\n')!==next)fs.writeFileSync(p,raw.includes('\r\n')?next.replace(/\n/g,'\r\n'):next);
 console.log('Production watchdog integration applied. Review git diff and run tests.');
}
if(require.main===module)try{apply()}catch(e){console.error(e.message);process.exitCode=1}
module.exports={transformController,transformServer,transformHealth,transformWorkflow};
