'use strict';
// Install only in <beta root>/Watchdog/Runner. Started with no arguments.
const path=require('node:path'),fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
if(process.argv.length!==2||path.basename(root)!=='Nitefall-Beta'||path.basename(__dirname)!=='Runner'||
 path.basename(path.dirname(__dirname))!=='Watchdog')throw Error('Use the installed beta watchdog launcher');
const control=path.join(root,'Control'),scripts=path.join(control,'scripts'),entry=path.join(scripts,'Beta-Watchdog.cjs');
const normalize=file=>process.platform==='win32'?file.toLowerCase():file;
const locations=[root,path.dirname(__dirname),__dirname,__filename,control,scripts,entry];
for(const file of locations){
 const info=fs.lstatSync(file);
 const moduleFile=file===entry||file===__filename;
 if(info.isSymbolicLink()||(moduleFile?(!info.isFile()||info.nlink!==1):!info.isDirectory())||
  normalize(fs.realpathSync.native(file))!==normalize(file))throw Error('Invalid beta watchdog launcher path');
 if(process.platform!=='win32'&&(info.uid!==process.getuid()||(info.mode&(file===root?0o077:0o022))))
  throw Error('Beta watchdog launcher path permissions refused');
}
if(process.platform==='win32'){
 const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=`$ErrorActionPreference='Stop'
 $me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $owners=@($me,'S-1-5-18','S-1-5-32-544')
 $first=$true
 foreach($p in (ConvertFrom-Json $env:NITEFALL_LAUNCHER_PATHS)){
  $item=Get-Item -LiteralPath $p -Force
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){exit 2}
  $acl=Get-Acl -LiteralPath $p
  $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if(($first -and !$acl.AreAccessRulesProtected) -or ($owners -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) -or
    !$rules.Count -or @($rules | Where-Object {$_.AccessControlType -eq 'Allow' -and $owners -notcontains $_.IdentityReference.Value}).Count){exit 2}
  $first=$false
 }`;
 const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
  env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,NITEFALL_LAUNCHER_PATHS:JSON.stringify(locations)},
  windowsHide:true,stdio:'ignore',timeout:15000
 });
 if(result.error||result.status!==0)throw Error('Beta watchdog launcher path permissions refused');
}
const watchdog=require(entry);
watchdog.main(['run',root]).catch(watchdog.report);
