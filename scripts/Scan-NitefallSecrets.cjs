'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const S=require('../secret-scan');
const cwd=path.resolve(__dirname,'..');
function summary(r){
 return ['## Nitefall committed secrets scan','',r.status.toUpperCase()+' · '+r.scope+' · '+r.sha.slice(0,12),'',
 'Trees checked: '+r.commits+' · Unique blobs: '+r.objects+' · Findings: '+r.total,
 '', '| Rule | Matches |','| --- | ---: |',...S.NAMES.map(k=>'| '+k+' | '+r.counts[k]+' |'),'',
 'No secret values, file paths or snippets are included. This is a pattern-based scan, not proof that no credential exists.'].join('\n');
}
function main(){
 const args=process.argv.slice(2),history=args[0]==='--history',mode=(args[0]==='--ci'||history)?'ci':args[0]==='--staged'?'staged':args[0]==='--head'?'head':null;
 const record=args.length===2&&args[1]==='--record'&&mode==='head';
 if(!mode||args.length!==1&&!record)throw Error('Usage: --head [--record] | --staged | --history | --ci');
 if(mode==='ci'&&!history&&(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'))throw Error('CI mode requires a GitHub-hosted runner');
 const event=process.env.GITHUB_EVENT_NAME;
 const base=history||mode==='ci'&&event==='workflow_dispatch'?'0'.repeat(40):mode==='ci'?(process.env.NITEFALL_SCAN_BASE||''):'';
 if(mode==='ci'&&!history&&(!['push','pull_request','workflow_dispatch'].includes(event)||!base))throw Error('CI range unavailable; refusing incomplete scan');
 const shaResult=spawnSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','ignore']});
 const sha=shaResult.status===0&&/^[a-f0-9]{40}$/.test(shaResult.stdout.trim())?shaResult.stdout.trim():null;
 let result;
 try{result=S.scanGit({cwd,mode,base,locations:mode!=='ci'||history})}
 catch(e){if(!sha)throw Error('Scan could not resolve Git HEAD');result=S.failedReport(sha,mode,e)}
 if(record)S.saveReport(result);
 const report=summary(result);console.log(report);
 if(mode==='ci'&&!history&&process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,report+'\n');
 if(result.error)console.error('Scan incomplete: '+result.error);
 if(result.locations?.length){
  console.log('Local finding locations (Git blob ID and line; 0 = path):');
  for(const l of result.locations)console.log(l.rule+' '+l.object+' line '+l.line);
  console.log('Inspect the corresponding source locally; do not paste credentials into chat or logs.');
 }
 if(result.status!=='clear')process.exitCode=1;
}
try{main()}catch{console.error('Secret scan failed; no success was recorded.');process.exitCode=1}
