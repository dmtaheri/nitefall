'use strict';
// Apply to the existing project; preserve all local frontend and backend updates.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'public','js','app.js');
const original=fs.readFileSync(file,'utf8');
const before=[
 'closeDialog();completeFlow(true);return',
 'if(!approved)openAgePopup();else completeFlow(true)}return;',
 'approved=true;recordLegalAcceptance();completeFlow(true)'
];
const after=before.map(s=>s.replace('completeFlow(true)','completeFlow()'));
if(before.every(s=>!original.includes(s))&&after.every(s=>original.split(s).length===2)){
 console.log('Automatic onboarding continuation already installed.');process.exit(0);
}
if(!before.every(s=>original.split(s).length===2)){
 console.error('Expected onboarding code not found exactly once. No files changed.');process.exit(1);
}
let updated=original;
for(let i=0;i<before.length;i++)updated=updated.replace(before[i],after[i]);
new vm.Script(updated,{filename:file});
fs.writeFileSync(file,updated);
console.log('Updated onboarding: valid age and location confirmation proceeds to the existing consent and device permission flow automatically.');
