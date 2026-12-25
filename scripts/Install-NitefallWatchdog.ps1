# Windows PowerShell 5.1, same Windows account as the application.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows Task Scheduler is required.' }
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runner = Join-Path $project 'watchdog.js'
$launcher = Join-Path $PSScriptRoot 'Launch-NitefallWatchdog.js'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$envFile = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Nitefall-Secrets\nitefall.env'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
foreach ($file in @($runner, $launcher, $wscript, (Join-Path $project 'server.js'), $envFile)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing: $file" }
}
$taskName = 'Nitefall Server Watchdog'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.State -eq 'Running') { throw 'Watchdog is already running. Pause it and stop the task before reinstalling.' }
# An old watchdog may remain even if Task Scheduler reports Ready.
$oldWatchdogs = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($runner,[StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($oldWatchdogs.Count -gt 0) { throw 'A watchdog process is still active. Stop the old task and confirm the process has exited before reinstalling.' }
# Avoid competing with a manually launched server or another service.
foreach ($port in @(3000,3001)) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "Port $port is in use. Stop the manually launched Nitefall server first."
    }
}
$root = Join-Path $env:LOCALAPPDATA 'Nitefall\Watchdog'
New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Watchdog directory must not be a reparse point.' }
# Use only the current account and SYSTEM. No secrets are written to this folder.
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,$system)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
# Keep a pre-existing pause marker; installing must not silently resume maintenance.
foreach ($value in @($launcher,$node,$runner,$envFile)) {
    if ($value -match '["%\r\n]') { throw 'Paths containing quote, percent or line-break characters are not supported by the hidden launcher.' }
}
# Fail before changing the task if Windows Script Host is disabled.
$check = Start-Process -FilePath $wscript -ArgumentList ('//B //NoLogo "' + $launcher + '" /check') -Wait -PassThru
if ($check.ExitCode -ne 0) { throw 'Windows Script Host could not run the hidden launcher. Existing task was not reconfigured.' }
$arguments = '//B //NoLogo "' + $launcher + '" "' + $node + '" "' + $runner + '" "' + $envFile + '"'
$action = New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $project
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
# Logon only. The watchdog runs continuously; Task Scheduler retries nonzero exits.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $atLogon -Principal $principal -Settings $settings -Description 'Local Nitefall supervisor, restarts only its own Node child. Runs while the installing user is logged in.' -Force | Out-Null
Enable-ScheduledTask -TaskName $taskName | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host 'Hidden watchdog task started. Wait for Nitefall to become available. Do not start server.js manually unless paused.'
Write-Host "Watchdog state: $root\status.json"
