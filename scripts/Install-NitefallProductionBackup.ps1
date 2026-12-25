# Run in ordinary Windows PowerShell 5.1 as the same user who owns production.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows is required.' }
$prod = Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root = Join-Path $prod 'DatabaseBackup'
$runnerDir = Join-Path $root 'Runner'
$backupTask = 'Nitefall Production PostgreSQL Backup'
$restoreTask = 'Nitefall Production PostgreSQL Restore Test'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
if (-not (Test-Path -LiteralPath $wscript -PathType Leaf)) { throw 'Windows Script Host missing.' }
if (-not (Test-Path -LiteralPath (Join-Path $prod 'cluster.json') -PathType Leaf)) { throw 'Production PostgreSQL is not initialized.' }
foreach ($name in @($backupTask,$restoreTask)) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        throw "Task already exists: $name. Inspect existing task instead of overwriting it."
    }
}
if (Test-Path -LiteralPath (Join-Path $root 'operation.lock')) { throw 'Backup operation lock exists; inspect before installing.' }
function Assert-LocalFolder([string]$p) {
    $item = Get-Item -LiteralPath $p
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe or redirected folder.' }
}
Assert-LocalFolder $prod
New-Item -ItemType Directory -Path $root -Force | Out-Null
Assert-LocalFolder $root
# Restrict archives, manifests and temporary restored data to this user and SYSTEM.
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($identity in @($sid,$system)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
foreach ($dir in @($runnerDir,(Join-Path $root 'Archives'),(Join-Path $root 'RestoreTests'))) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Assert-LocalFolder $dir
}
# Copy reviewed scripts outside Git. Subsequent edits to development do not
# silently change the production scheduled task's implementation.
foreach ($name in @('Production-Backup.cjs','production-backup-core.cjs','Launch-NitefallProductionBackup.js')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $runnerDir $name) -Force
}
$runner = Join-Path $runnerDir 'Production-Backup.cjs'
$launcher = Join-Path $runnerDir 'Launch-NitefallProductionBackup.js'
$hostName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
# Run real initial backup and restore, before scheduling and before retention.
Write-Host 'Creating a verified production backup (production database must be online)...'
& $node $runner backup
if ($LASTEXITCODE -ne 0) { throw 'Initial production backup failed. Tasks were not installed. Check backup.log.' }
Write-Host 'Testing a real restore on isolated port 55434...'
& $node $runner restore-test
if ($LASTEXITCODE -ne 0) { throw 'Initial restore verification failed. Tasks were not installed. Retention remains disabled.' }
New-Item -ItemType File -Path (Join-Path $root 'retention-14-days.enabled') -Force | Out-Null
function TaskAction([string]$command) {
    $arg = ('//B //Nologo "{0}" "{1}" "{2}" "{3}"' -f $launcher,$node,$runner,$command)
    New-ScheduledTaskAction -Execute $wscript -Argument $arg -WorkingDirectory $runnerDir
}
$principal = New-ScheduledTaskPrincipal -UserId $hostName -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
# Attempt every two hours while logged on, but create at most one scheduled
# backup per 24h. Offline production is never started by the backup job.
$triggers = @(0..11 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ([DateTime]::Today.AddHours(2 * $_).AddMinutes(5)) })
$triggers += New-ScheduledTaskTrigger -AtLogOn -User $hostName
$weekly = New-ScheduledTaskTrigger -Weekly -WeeksInterval 1 -DaysOfWeek Sunday -At '12:35 PM'
$registered = @()
try {
    Register-ScheduledTask -TaskName $backupTask -Action (TaskAction 'scheduled-backup') -Trigger $triggers -Principal $principal -Settings $settings -Description 'Read-only logical backup of production Nitefall on 55432; checks every two hours, 24-hour backup cadence.' | Out-Null
    $registered += $backupTask
    Register-ScheduledTask -TaskName $restoreTask -Action (TaskAction 'restore-test') -Trigger $weekly -Principal $principal -Settings $settings -Description 'Weekly actual restore in disposable PostgreSQL cluster on 55434.' | Out-Null
    $registered += $restoreTask
} catch {
    foreach ($name in $registered) { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
    throw
}
Write-Host 'Production backup and restore test tasks installed.'
Write-Host "Private archive location: $root\Archives"
Write-Host 'Retention: 14 days, newest two plus last successfully restored archive always protected.'
Write-Host 'Development backups/tasks unchanged. Tasks run while this Windows user is logged on.'
