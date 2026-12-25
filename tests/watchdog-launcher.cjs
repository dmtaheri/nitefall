'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const scripts=path.join(__dirname,'../scripts');
const launcher=fs.readFileSync(path.join(scripts,'Launch-NitefallWatchdog.js'),'utf8');
const installer=fs.readFileSync(path.join(scripts,'Install-NitefallWatchdog.ps1'),'utf8');
function run(args,exitCode=0,fail=false){
    const calls=[],exits=[];
    vm.runInNewContext(launcher,{
        WScript:{Arguments:{length:args.length,Item:i=>args[i]},Quit:code=>exits.push(code)},
        ActiveXObject:function(name){assert.equal(name,'WScript.Shell');if(fail)throw Error('Disabled');return {Run:(...values)=>{calls.push(values);return exitCode}}},
    });
    return {calls,exits};
}
const args=['C:\\Program Files\\nodejs\\node.exe','C:\\Users\\Daniel\\Documents\\Nitefall\\watchdog.js','C:\\Users\\Daniel\\Documents\\Nitefall-Secrets\\nitefall.env'];
assert.deepEqual(run(args,17),{calls:[[args.map(x=>'"'+x+'"').join(' '),0,true]],exits:[17]});
assert.deepEqual(run(['/check']),{calls:[],exits:[0]});
assert.deepEqual(run(['/check'],0,true),{calls:[],exits:[1]});
assert.deepEqual(run([]),{calls:[],exits:[2]});
assert.deepEqual(run([args[0],args[1],'%TEMP%']),{calls:[],exits:[1]});
assert.match(installer,/-Trigger \$atLogon -Principal/);
assert.doesNotMatch(installer,/RepetitionInterval|\$periodic/);
assert.match(installer,/-Execute \$wscript/);
assert.match(installer,/-RestartCount 3 -RestartInterval/);
assert.match(installer,/-MultipleInstances IgnoreNew/);
console.log('PASS: hidden synchronous launcher, argument quoting, error/exit propagation, host preflight, single logon trigger and restart settings.');
