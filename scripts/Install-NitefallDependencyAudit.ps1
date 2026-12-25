# Windows PowerShell 5.1, current interactive Windows account.
[CmdletBinding()]
param(
    [datetime]$DailyTime = '10:00',
    [string]$NpmCli = ''
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows Task Scheduler is required.' }
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runner = Join-Path $PSScriptRoot 'Scan-NitefallDependencies.cjs'
$launcher = Join-Path $PSScriptRoot 'Launch-NitefallWatchdog.js'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
if (-not $NpmCli) { $NpmCli = Join-Path (Split-Path -Parent $node) 'node_modules\npm\bin\npm-cli.js' }
foreach ($file in @($runner,$launcher,$wscript,$NpmCli,(Join-Path $project 'package.json'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing: $file" }
}
$NpmCli = (Resolve-Path -LiteralPath $NpmCli).Path
if (-not ((Test-Path -LiteralPath (Join-Path $project 'package-lock.json') -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $project 'npm-shrinkwrap.json') -PathType Leaf))) { throw 'npm audit requires a dependency lockfile.' }
$taskName = 'Nitefall Dependency Audit'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.State -eq 'Running') { throw 'The dependency audit is already running. Wait for it to finish before reinstalling.' }
foreach ($value in @($launcher,$node,$runner,$NpmCli)) {
    if ($value -match '["%\r\n]') { throw 'Unsupported path characters in hidden launcher.' }
}
# Reuse the existing hidden JScript launcher without changing the watchdog task.
$check = Start-Process -FilePath $wscript -ArgumentList ('//B //NoLogo "' + $launcher + '" /check') -Wait -PassThru
if ($check.ExitCode -ne 0) { throw 'Windows Script Host could not run the hidden launcher. Task not registered.' }
$root = Join-Path $env:LOCALAPPDATA 'Nitefall\DependencyAudit'
New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Audit directory must not be a reparse point.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,$system)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
$arguments = '//B //NoLogo "' + $launcher + '" "' + $node + '" "' + $runner + '" "' + $NpmCli + '"'
$action = New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $project
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -Daily -At $DailyTime
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Daily read-only npm audit of Nitefall lockfile. Does not update or install any package.' -Force | Out-Null
Enable-ScheduledTask -TaskName $taskName | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Dependency audit scheduled for $($DailyTime.ToString('HH:mm')) local time; initial scan started."
Write-Host "Private scan status: $root\status.json"
