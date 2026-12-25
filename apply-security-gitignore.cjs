'use strict';
const fs=require('node:fs');
const path=require('node:path');
const target=path.join(__dirname,'.gitignore');
const marker='# Nitefall private local data (security hardening)';
const previous=fs.existsSync(target)?fs.readFileSync(target,'utf8'):'';
if(!previous.includes(marker)){
    const addition=[marker,'node_modules/','.env','.env.*','*.env','*.dump','*.dump.partial','*.dump.sha256','*.dump.sha256.partial','credential.xml','Nitefall-Secrets/','Nitefall-Backups/','*.pem','*.key','*.log',''].join('\n');
    fs.writeFileSync(target,previous+(previous&&!previous.endsWith('\n')?'\n':'')+'\n'+addition);
    console.log('Added private local data ignore rules.');
}else console.log('Security ignore rules already present.');
console.log('Ignore rules do not untrack existing files. Review git status before committing.');
