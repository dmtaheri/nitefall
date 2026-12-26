[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows Task Scheduler is required.' }
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$prod=Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root=Join-Path $prod 'Watchdog'
$runner=Join-Path $root 'Runner'
$task='Nitefall Production Watchdog'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$wscript=Join-Path $env:WINDIR 'System32\wscript.exe'
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { throw 'Production watchdog task already exists. Use the control script.' }
foreach ($p in @($prod,(Join-Path $prod 'Deployment'),$repo)) {
    $item=Get-Item -LiteralPath $p
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Required path is unsafe.' }
}
$state=Get-Content -LiteralPath (Join-Path $prod 'Deployment\state.json') -Raw | ConvertFrom-Json
if (-not $state.active -or $state.pending) { throw 'A confirmed active release with no pending deployment is required.' }
foreach ($file in @('Deployment\controller.lock','Watchdog\supervisor.lock','DatabaseBackup\operation.lock')) {
    if (Test-Path -LiteralPath (Join-Path $prod $file)) { throw "Production operation still active or interrupted: $file" }
}
foreach ($port in @(3100,3101,55432)) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Production port $port is occupied. Stop production normally first." }
}
$controller=Join-Path $PSScriptRoot 'Production-Release.cjs'
if (-not (Select-String -Path $controller -SimpleMatch 'production-watchdog-test-crash' -Quiet)) { throw 'Apply-ProductionWatchdog.cjs must succeed first.' }
New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe watchdog folder.' }
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,$system)) {
    $rule=[Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
New-Item -ItemType Directory -Path $runner -Force | Out-Null
if ((Get-Item -LiteralPath $runner).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe runner directory.' }
foreach ($name in @('Production-Watchdog.cjs','production-watchdog-core.cjs','production-lock-recovery.cjs','Production-Release.cjs','production-release-core.cjs','Launch-NitefallProductionWatchdog.js')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $runner $name) -Force
}
$config=Join-Path $root 'config.json'
[IO.File]::WriteAllText($config,(@{repo=$repo}|ConvertTo-Json -Compress))
$launch=Join-Path $runner 'Launch-NitefallProductionWatchdog.js'
$entry=Join-Path $runner 'Production-Watchdog.cjs'
foreach ($p in @($node,$launch,$entry)) { if ($p -match '["%\r\n]') { throw 'Unsupported path characters.' } }
& $node --check $entry
if ($LASTEXITCODE -ne 0) { throw 'Invalid watchdog runner.' }
$check=Start-Process -FilePath $wscript -ArgumentList ('//B //NoLogo "'+$launch+'" /check') -Wait -PassThru
if ($check.ExitCode -ne 0) { throw 'Windows Script Host test failed.' }
$action=New-ScheduledTaskAction -Execute $wscript -Argument ('//B //NoLogo "'+$launch+'" "'+$node+'" "'+$entry+'"') -WorkingDirectory $runner
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
New-Item -ItemType File -Path (Join-Path $root 'installed') -Force | Out-Null
try {
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Manages the last confirmed production release only. Runs while this user is logged on.' | Out-Null
} catch { Remove-Item -LiteralPath (Join-Path $root 'installed') -Force; throw }
Start-ScheduledTask -TaskName $task
Write-Host 'Production watchdog installed and started. Allow up to two minutes for production readiness.'
Write-Host 'No development or backup tasks were changed. Use Production-Watchdog-Control.ps1 to pause and resume.'
