'use strict';
// Separate process, launched by Task Scheduler. No database dependencies.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const net=require('node:net');
const {randomBytes}=require('node:crypto');
const {fork}=require('node:child_process');
const root=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'Nitefall','Watchdog');
const allowedStates=new Set(['starting','healthy','unresponsive','waiting','cooldown','paused','port-in-use','stopping','failed']);
const allowedEvents=new Set(['watchdog-started','server-launched','server-ready','server-exited','launch-failed','probe-failed','server-unresponsive','restart-requested','restart-limit','paused','resumed','port-in-use','watchdog-stopped','stop-timeout','test-crash']);
const windowMs=15*60*1000;
function cleanTime(val){return typeof val==='string'&&Number.isFinite(Date.parse(val))?new Date(val).toISOString():null}
function safeState(data,now=Date.now()){
    if(!data||typeof data!=='object'||!allowedStates.has(data.status))return null;
    const updatedAt=cleanTime(data.updatedAt);
    if(!updatedAt||Date.parse(updatedAt)>now+60000)return null;
    const events=Array.isArray(data.events)?data.events.slice(-50).filter(x=>x&&allowedEvents.has(x.event)&&cleanTime(x.time)).map(x=>({event:x.event,time:cleanTime(x.time)})):[];
    const attempts=Array.isArray(data.attempts)?data.attempts.slice(-3).filter(t=>Number.isSafeInteger(t)&&t<=now&&t>now-windowMs):[];
    return {status:data.status,updatedAt,lastHealthy:cleanTime(data.lastHealthy),attempts,events,
        childPid:Number.isSafeInteger(data.childPid)&&data.childPid>0?data.childPid:null,
        failures:Number.isSafeInteger(data.failures)?Math.max(0,Math.min(3,data.failures)):0};
}
function readState(dir=root,now=Date.now()){
    try{
        const file=path.join(dir,'status.json'),s=fs.lstatSync(file);
        if(!s.isFile()||s.isSymbolicLink()||s.size>32768)return null;
        return safeState(JSON.parse(fs.readFileSync(file,'utf8')),now);
    }catch{return null}
}
function dashboardState(dir=root,now=Date.now()){
    const state=readState(dir,now);
    if(!state)return {status:'not-configured',events:[]};
    const {attempts,childPid,...safe}=state;
    // Do not expose process identifiers or internal restart timestamps to the UI.
    return {...safe,status:now-Date.parse(state.updatedAt)>90000?'stale':state.status,
        launchesLast15Min:attempts.length};
}
function probe(port,token,timeout=3000){
    return new Promise(resolve=>{
        let timer,req;const done=value=>{clearTimeout(timer);resolve(value)};
        req=http.get({hostname:'127.0.0.1',port,path:'/api/watchdog-liveness',headers:{'X-Nitefall-Watchdog':token},agent:false},res=>{
            const ok=res.statusCode===204;res.destroy();done(ok);
        });
        req.on('error',()=>done(false));timer=setTimeout(()=>{req.destroy();done(false)},timeout);
    });
}
function occupied(port){
    return new Promise(resolve=>{
        const sock=net.connect({host:'127.0.0.1',port});let settled=false;
        function done(value){if(settled)return;settled=true;sock.destroy();resolve(value)}
        sock.setTimeout(1500);sock.once('connect',()=>done(true));sock.once('timeout',()=>done(true));
        sock.once('error',e=>done(e.code!=='ECONNREFUSED'));
    });
}
function createSupervisor({dir=root,serverFile=path.join(__dirname,'server.js'),envFile,port=3000,adminPort=3001,
    now=Date.now,launch=fork,check=probe,checkOccupied=occupied,intervalMs=10000,graceMs=60000,retryMs=15000}={}){
    fs.mkdirSync(dir,{recursive:true});
    if(fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid watchdog directory');
    const previous=readState(dir,now());
    let state={status:'waiting',updatedAt:new Date(now()).toISOString(),lastHealthy:previous?.lastHealthy||null,
        attempts:previous?.attempts||[],events:previous?.events||[],failures:0,childPid:null};
    let child=null,token=null,launchedAt=0,lastExit=0,stoppingSince=0,timer=null,busy=false,closed=false;
    function event(name){state.events.push({time:new Date(now()).toISOString(),event:name});state.events=state.events.slice(-50)}
    function status(value,name){if(state.status!==value){state.status=value;if(name)event(name)}}
    function save(){
        state.updatedAt=new Date(now()).toISOString();
        state.attempts=state.attempts.filter(t=>t>now()-windowMs&&t<=now());
        const tmp=path.join(dir,'status-'+process.pid+'.tmp');
        fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600});
        fs.renameSync(tmp,path.join(dir,'status.json'));
    }
    function ended(c,kind){
        if(child!==c)return;
        child=null;token=null;state.childPid=null;state.failures=0;lastExit=now();stoppingSince=0;event(kind);
        if(!closed&&state.status!=='paused')state.status='waiting';
        try{save()}catch{}
    }
    function startChild(){
        state.attempts.push(now());token=randomBytes(32).toString('hex');launchedAt=now();state.failures=0;
        try{
            const c=launch(serverFile,[],{cwd:path.dirname(serverFile),execArgv:['--env-file='+envFile],env:{...process.env,NITEFALL_WATCHDOG_TOKEN:token},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
            child=c;state.childPid=c.pid||null;state.status='starting';event('server-launched');
            c.once('exit',()=>ended(c,'server-exited'));
            c.once('error',()=>{if(!c.pid)ended(c,'launch-failed')});
        }catch{child=null;lastExit=now();state.status='failed';event('launch-failed')}
    }
    function stopChild(){
        if(!child)return;
        if(!stoppingSince){
            stoppingSince=now()||1;event('restart-requested');
            try{if(child.connected)child.send({type:'nitefall-watchdog-stop'},()=>{});else child.kill()}catch{}
        }else if(now()-stoppingSince>=20000){
            // Only the ChildProcess we created; never scan/kill arbitrary node.exe processes.
            event('stop-timeout');try{child.kill()}catch{}
            stoppingSince=now();
        }
    }
    async function tick(){
        if(busy||closed)return;busy=true;
        try{
            if(fs.existsSync(path.join(dir,'paused'))){
                fs.rmSync(path.join(dir,'test-crash'),{force:true});
                status('paused','paused');stopChild();return;
            }
            if(state.status==='paused'){status('waiting','resumed')}
            const crashFlag=path.join(dir,'test-crash');
            if(fs.existsSync(crashFlag)){
                fs.rmSync(crashFlag,{force:true});
                if(child&&state.status==='healthy'){event('test-crash');child.kill();return}
            }
            if(child){
                if(stoppingSince){stopChild();return}
                const observed=child,ok=await check(port,token);
                if(observed!==child)return;
                if(ok){
                    state.lastHealthy=new Date(now()).toISOString();state.failures=0;
                    status('healthy','server-ready');return;
                }
                if(now()-launchedAt<graceMs)return;
                if(state.failures<3){state.failures++;event('probe-failed')}
                status('unresponsive','server-unresponsive');
                if(state.failures>=3){state.status='stopping';stopChild()}
                return;
            }
            state.attempts=state.attempts.filter(t=>t>now()-windowMs&&t<=now());
            if(state.attempts.length>=3){status('cooldown','restart-limit');return}
            if(lastExit&&now()-lastExit<retryMs){status('waiting');return}
            if(await checkOccupied(port)||await checkOccupied(adminPort)){status('port-in-use','port-in-use');return}
            // Recheck maintenance flag after asynchronous probes.
            if(closed)return;
            if(fs.existsSync(path.join(dir,'paused'))){status('paused','paused');return}
            startChild();
        }finally{try{save()}finally{busy=false}}
    }
    function start(){
        event('watchdog-started');save();
        const run=()=>tick().catch(()=>{process.exitCode=1;close();});
        timer=setInterval(run,intervalMs);run();
    }
    function close(){
        if(closed)return;closed=true;clearInterval(timer);
        if(child){try{child.kill()}catch{}}
        state.status='stopping';event('watchdog-stopped');try{save()}catch{}
    }
    return {tick,start,close,snapshot:()=>JSON.parse(JSON.stringify(state))};
}
if(require.main===module){
    const envFile=process.argv[2];
    if(!envFile||!fs.existsSync(envFile)){console.error('Nitefall watchdog: env file missing.');process.exit(1)}
    const supervisor=createSupervisor({envFile});
    process.once('SIGINT',()=>{supervisor.close();process.exitCode=0});
    process.once('SIGTERM',()=>{supervisor.close();process.exitCode=0});
    supervisor.start();
}
module.exports={createSupervisor,readState,dashboardState,probe,occupied};
