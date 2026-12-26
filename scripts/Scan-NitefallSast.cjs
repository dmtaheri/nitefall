'use strict';
const fs=require('node:fs'),path=require('node:path'),S=require('../sast-scan');
const cwd=path.resolve(__dirname,'..');
function summary(r){
 const rows=Object.entries(S.RULES).map(([id,v])=>'| '+v.label+' | '+v.cwe+' | '+v.level+' | '+r.counts[id]+' |');
 return ['## Nitefall static application security scan','',r.status.toUpperCase()+' · '+r.scope+' · '+r.sha.slice(0,12),'','Files checked: '+r.checked+' · Blocking findings: '+r.block+' · Review findings: '+r.review,'','| Rule | CWE | Policy | Findings |','| --- | --- | --- | ---: |',...rows,'','Review findings require inspection; they are not confirmed vulnerabilities. No source snippets or file paths in CI reports.'].join('\n');
}
function main(){
 const args=process.argv.slice(2),mode=args[0]==='--head'?'head':args[0]==='--staged'?'staged':args[0]==='--ci'?'ci':null;
 const record=args.length===2&&mode==='head'&&args[1]==='--record';
 if(!mode||args.length!==1&&!record)throw Error('Usage: --head [--record] | --staged | --ci');
 if(mode==='ci'&&(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'))throw Error('CI mode requires a GitHub-hosted runner');
 const sha=S.head(cwd);let r;
 try{r=S.scanGit({cwd,mode,locations:mode!=='ci'})}catch(e){r=S.failedReport(sha,mode,e)}
 if(record)S.saveReport(r);
 const report=summary(r);console.log(report);
 if(mode==='ci'&&process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,report+'\n');
 if(r.error)console.error('Scan incomplete: '+r.error);
 if(r.locations?.length){console.log('Local review locations (blob ID, line, column):');for(const f of r.locations)console.log(f.rule+' '+f.object+' '+f.line+':'+f.column)}
 if(!['clear','review'].includes(r.status))process.exitCode=1;
}
try{main()}catch(e){console.error('Static security scan failed; no success recorded.');process.exitCode=1}
