# Windows PowerShell 5.1. Run as the same Windows user who will run the task.
[CmdletBinding()]
param(
    [ValidateRange(1,65535)][int]$Port = 5432,
    [string]$PgBin = '',
    [datetime]$DailyTime = '23:00'
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This setup requires Windows.' }
if ($Port -ne 5432) { throw 'Existing backup installer is development only (port 5432).' }
$root = Join-Path $env:LOCALAPPDATA 'Nitefall\DatabaseBackup'
$runner = Join-Path $PSScriptRoot 'Backup-Nitefall.ps1'
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'Missing backup script.' }
if (-not $PgBin) {
    $pgRoot = Join-Path $env:ProgramFiles 'PostgreSQL'
    if (Test-Path -LiteralPath $pgRoot) {
        $candidate = Get-ChildItem -LiteralPath $pgRoot -Directory |
            Where-Object { $_.Name -match '^\d+(\.\d+)*$' -and (Test-Path (Join-Path $_.FullName 'bin\pg_dump.exe')) -and (Test-Path (Join-Path $_.FullName 'bin\pg_restore.exe')) } |
            Sort-Object { [version]($_.Name + $(if ($_.Name -notmatch '\.') { '.0' })) } -Descending |
            Select-Object -First 1
        if ($candidate) { $PgBin = Join-Path $candidate.FullName 'bin' }
    }
}
if (-not $PgBin) { throw 'PostgreSQL tools not found. Run again with -PgBin "C:\actual\PostgreSQL\bin".' }
$PgBin = (Resolve-Path -LiteralPath $PgBin).Path
foreach ($name in @('pg_dump.exe','pg_restore.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PgBin $name) -PathType Leaf)) { throw "Missing $name in $PgBin" }
}
New-Item -ItemType Directory -Path $root -Force | Out-Null
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Backup root must not be a redirected directory.' }
# Restrict inheritance to the Windows user and SYSTEM before creating secrets.
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
foreach ($sid in @($userSid,$systemSid)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $root -AclObject $acl
$credential = Get-Credential -UserName 'nitefall_backup' -Message 'Enter the PostgreSQL backup role password (not your Windows or admin dashboard password).'
if (-not $credential -or $credential.UserName -cne 'nitefall_backup' -or $credential.Password.Length -eq 0) { throw 'The nitefall_backup credential is required.' }
$credential | Export-Clixml -LiteralPath (Join-Path $root 'credential.xml')
@{ PgBin = $PgBin; Port = $Port } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'config.json') -Encoding UTF8
Remove-Variable credential
Write-Host 'Testing a real backup before registering the task...'
$ps = Join-Path $PSHOME 'powershell.exe'
& $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $runner
if ($LASTEXITCODE -ne 0) { throw 'Initial backup failed; task was not registered or updated. See the log.' }
$action = New-ScheduledTaskAction -Execute $ps -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $runner + '"') -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $DailyTime
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName 'Nitefall PostgreSQL Backup' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Daily verified logical backup of the local nitefall database. Runs under the installing Windows user.' -Force | Out-Null
Write-Host "Task registered for $($DailyTime.ToString('HH:mm')) local time."
Write-Host "Backup folder: $root\Archives"
Write-Host 'Automatic deletion is disabled. Verify a test restore before adding retention.'
