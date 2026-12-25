'use strict';
const {scan}=require('../dependency-audit');
scan({npmCli:process.argv[2]}).then(ok=>{
    console.log(ok?'Nitefall dependency scan completed.':'Nitefall dependency scan failed; see private Security tab.');
    process.exitCode=ok?0:1;
}).catch(()=>{console.error('Dependency audit status could not be written.');process.exitCode=1});
