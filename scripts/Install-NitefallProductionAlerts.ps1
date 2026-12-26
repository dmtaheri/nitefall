# Windows PowerShell 5.1; no admin rights or external service credentials beyond the webhook.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not $env:LOCALAPPDATA) { throw 'Windows required.' }
$prod = Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root = Join-Path $prod 'Alerts'
$runner = Join-Path $root 'Runner'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$monitorTask = 'Nitefall Production Alerts'
$auditTask = 'Nitefall Production Dependency Audit'
foreach ($task in @($monitorTask,$auditTask)) {
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { throw "Task already installed: $task. Use the control script." }
}
foreach ($folder in @($prod,(Join-Path $prod 'Deployment'))) {
    if (-not (Test-Path -LiteralPath $folder -PathType Container) -or ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Production folder unavailable or redirected.' }
}
if (-not (Test-Path -LiteralPath (Join-Path $prod 'Deployment\state.json') -PathType Leaf)) { throw 'No approved production release.' }
$node = (Get-Command node.exe -CommandType Application).Source
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
foreach ($p in @($node,$ps,$wscript,$runner)) { if ($p -match '["%\r\n]') { throw 'Unsupported path characters.' } }
$secure = ConvertTo-SecureString -String ((Get-Clipboard -Raw).Trim()) -AsPlainText -Force
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($value -cnotmatch '^https://discord\.com/api(?:/v10)?/webhooks/[0-9]{17,22}/[A-Za-z0-9_-]{20,180}$') { throw 'Use the exact Discord webhook URL from the private text channel.' }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    Remove-Variable value -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Alerts folder redirected.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,$system)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
New-Item -ItemType Directory -Path $runner -Force | Out-Null
if ((Get-Item -LiteralPath $runner).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runner folder redirected.' }
$secret = Join-Path $root 'webhook.dpapi'
if ((Test-Path -LiteralPath $secret) -and ((Get-Item -LiteralPath $secret).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Secret file redirected.' }
$tempSecret = Join-Path $root ('webhook-' + [Guid]::NewGuid().ToString('N') + '.tmp')
try {
    $secure | ConvertFrom-SecureString | Set-Content -LiteralPath $tempSecret -Encoding ASCII
    if (Test-Path -LiteralPath $secret) { [IO.File]::Replace($tempSecret,$secret,$null) }
    else { [IO.File]::Move($tempSecret,$secret) }
} finally {
    if (Test-Path -LiteralPath $tempSecret) { Remove-Item -LiteralPath $tempSecret -Force }
}
$secure.Dispose()
foreach ($name in @('Production-Alerts.cjs','Run-NitefallProductionAlerts.ps1','Launch-NitefallProductionAlerts.js')) {
    $destination = Join-Path $runner $name
    if ((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Runner file redirected.' }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $destination -Force
}
$destination = Join-Path $runner 'production-alerts.js'
if ((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Runner file redirected.' }
Copy-Item -LiteralPath (Join-Path $project 'production-alerts.js') -Destination $destination -Force
$launcher = Join-Path $runner 'Launch-NitefallProductionAlerts.js'
$wrapper = Join-Path $runner 'Run-NitefallProductionAlerts.ps1'
function New-AlertAction([string]$mode) {
    $arguments = '//B //Nologo "{0}" "{1}" "{2}" "{3}" "{4}"' -f $launcher,$ps,$wrapper,$node,$mode
    New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $runner
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$monitorSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
$auditSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)
# One-shot processes. Repetition does not terminate/restart the running production watchdog.
$minute = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$auditTriggers = @(0..11 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ([DateTime]::Today.AddHours(2 * $_).AddMinutes(25)) })
$auditTriggers += $logon
$registered = @()
try {
    Register-ScheduledTask -TaskName $monitorTask -Action (New-AlertAction 'monitor') -Trigger @($minute,$logon) -Principal $principal -Settings $monitorSettings -Description 'Independent local production alerts; checks every minute while logged on.' | Out-Null
    $registered += $monitorTask
    Register-ScheduledTask -TaskName $auditTask -Action (New-AlertAction 'audit') -Trigger $auditTriggers -Principal $principal -Settings $auditSettings -Description 'Read-only npm audit of the approved production release; every 2 hours, skips successful same-release scans within 24h.' | Out-Null
    $registered += $auditTask
} catch {
    foreach ($name in $registered) { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
    throw
}
Start-ScheduledTask -TaskName $auditTask
Start-ScheduledTask -TaskName $monitorTask
Write-Host 'Production alert monitor and production dependency scan installed. Webhook encrypted for this Windows account; no popup.'
Write-Host 'Use Production-Alerts-Control.ps1 -Action Test to send a labeled test notification.'
