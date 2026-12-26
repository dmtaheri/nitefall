'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function git(args){return spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','ignore']})}
function main(){
 const cfg=git(['config','--get','core.hooksPath']);
 if(cfg.status===0)throw Error('A custom Git hooks path is configured. Integrate the staged scan into that hook manually; nothing overwritten.');
 if(cfg.status!==1)throw Error('Unable to inspect Git hooks configuration');
 const target=git(['rev-parse','--git-path','hooks/pre-commit']);if(target.status!==0)throw Error('Git hooks path unavailable');
 const file=path.resolve(root,target.stdout.trim()),dir=path.dirname(file);
 const source=fs.readFileSync(path.join(root,'.githooks','pre-commit'),'utf8').replace(/\r\n/g,'\n');
 fs.mkdirSync(dir,{recursive:true});if(fs.lstatSync(dir).isSymbolicLink())throw Error('Git hooks directory is redirected');
 if(fs.existsSync(file)){
  const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')!==source)throw Error('A different pre-commit hook already exists. Nothing overwritten.');
 }else fs.writeFileSync(file,source,{flag:'wx',mode:0o755});
 fs.chmodSync(file,0o755);
 console.log('Nitefall staged secret scan pre-commit hook installed. CI is still required.');
}
try{main()}catch(e){console.error(e.message);process.exitCode=1}
