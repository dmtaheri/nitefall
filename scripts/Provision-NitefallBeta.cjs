'use strict';
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {layout,operate,readPlan,baseline}=require('./hosted-beta-db.cjs');
const project=path.resolve(__dirname,'..');
const usage='Usage: node scripts/Provision-NitefallBeta.cjs status <absolute Nitefall-Beta root> | provision|migrate <absolute Nitefall-Beta root> <absolute PostgreSQL bin> <checkout SHA> --approve-beta';

async function main(args){
 const [action,root,bin,releaseSha,approval]=args;
 let plan;
 if(action!=='status'||args.length!==2){
  if(!['provision','migrate'].includes(action)||args.length!==5||approval!=='--approve-beta'||!/^[a-f0-9]{40}$/.test(releaseSha))throw Error(usage);
  const git=(...options)=>execFileSync('git',options,{cwd:project,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:10000}).trim();
  const sources=[...baseline,'db-migrations','database-migrations.js','scripts/hosted-beta-db.cjs','scripts/Provision-NitefallBeta.cjs'];
  if(git('rev-parse','HEAD')!==releaseSha||git('status','--porcelain','--untracked-files=all','--',...sources)) {
   throw Object.assign(Error('beta-checkout-not-verified'),{betaCode:'beta-checkout-not-verified'});
  }
  plan=readPlan(project);
 }
 let interrupted=false;
 const interrupt=()=>{interrupted=true;};
 process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
 try{
  const result=await operate({action,p:layout(root),bin,releaseSha,plan,cancelled:()=>interrupted});
  console.log('Hosted beta database: '+result);
 }finally{process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);}
}
main(process.argv.slice(2)).catch(err=>{
 const code=err.betaCode||err.migrationCode||(/^[0-9A-Z]{5}$/.test(err.code||'')?'sqlstate-'+err.code:'beta-operation-failed');
 console.error(err.message===usage?usage:'Hosted beta database operation refused or failed: '+code);
 process.exitCode=1;
});
