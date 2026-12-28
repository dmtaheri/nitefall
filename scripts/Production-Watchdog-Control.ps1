[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Status','Pause','Resume','TestCrash')][string]$Action)
$ErrorActionPreference='Stop'
$prod=Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root=Join-Path $prod 'Watchdog'
$task='Nitefall Production Watchdog'
$flag=Join-Path $root 'paused'
$status=Join-Path $root 'status.json'
$upgrade=Join-Path $root 'upgrade.json'
if (-not (Test-Path -LiteralPath (Join-Path $root 'installed'))) { throw 'Production watchdog is not installed.' }
$t=Get-ScheduledTask -TaskName $task
switch ($Action) {
    'Status' {
        $t | Select-Object TaskName,State
        if (Test-Path -LiteralPath $status) {
            & node (Join-Path $PSScriptRoot 'production-lock-recovery.cjs') status $status ([string]$t.State)
            if ($LASTEXITCODE -ne 0) { throw 'Unable to read watchdog status safely.' }
        } else { Write-Host 'Waiting for initial heartbeat.' }
        Write-Host "Pause requested: $(Test-Path -LiteralPath $flag)"
        Write-Host "Release controller lock: $(Test-Path -LiteralPath (Join-Path $prod 'Deployment\controller.lock'))"
        Write-Host "Watchdog upgrade incomplete: $(Test-Path -LiteralPath $upgrade)"
        try {
            $result=(Get-ScheduledTaskInfo -TaskName $task -ErrorAction Stop).LastTaskResult
            Write-Host "Last Task Scheduler result: $result"
        } catch { Write-Warning 'Last Task Scheduler result is unavailable.' }
        $diagnostic=Join-Path $root 'startup-error.json'
        if (Test-Path -LiteralPath $diagnostic) {
            . (Join-Path $PSScriptRoot 'production-watchdog-upgrade.ps1')
            $failure=Read-WatchdogStartupDiagnostic $diagnostic
            if ($failure) {
                Write-Host ("Last startup error: {0} {1} ({2:u})" -f $failure.Stage,$failure.Code,$failure.Time.UtcDateTime)
            } else { Write-Warning 'Last watchdog startup diagnostic is unavailable.' }
        }
    }
    'Pause' {
        if (Test-Path -LiteralPath (Join-Path $prod 'DatabaseBackup\operation.lock')) { throw 'Backup or restore test active; wait until complete.' }
        New-Item -ItemType File -Path $flag -Force | Out-Null
        Write-Host 'Pause requested. Active calls end; allow up to 150 seconds for app and database shutdown. Check Status for paused and controller lock False before deploying or playing.'
    }
    'Resume' {
        . (Join-Path $PSScriptRoot 'production-watchdog-upgrade.ps1')
        $operation=Enter-WatchdogUpgrade $root
        try {
            if (Test-Path -LiteralPath $upgrade) { throw 'Watchdog upgrade incomplete. Use the updater with -Action Recover or -Action Restore.' }
            if (Test-Path -LiteralPath (Join-Path $prod 'Deployment\controller.lock')) { throw 'Release controller still active or interrupted. Stop manual production normally first.' }
            if (Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(3100,3101,55432) }) {
                throw 'A production port is occupied. Stop manual production normally first.'
            }
            $currentTask=Get-ScheduledTask -TaskName $task
            if ($currentTask.State -eq 'Disabled') { throw 'The watchdog task is disabled. Production remains paused.' }
            if ($currentTask.State -ne 'Running') { Start-ScheduledTask -TaskName $task -ErrorAction Stop }
            if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag -Force -ErrorAction Stop }
            Write-Host 'Resume requested. Check Status after startup. Restart budget still applies.'
        } finally {
            $operation.Dispose()
        }
    }
    'TestCrash' {
        if ($t.State -ne 'Running' -or (Test-Path -LiteralPath $flag)) { throw 'Watchdog must be running and not paused.' }
        $s=Get-Content -LiteralPath $status -Raw | ConvertFrom-Json
        if ($s.status -ne 'healthy' -or ([DateTimeOffset]::UtcNow-[DateTimeOffset]::Parse($s.updatedAt)).TotalSeconds -gt 30 -or ([DateTimeOffset]::UtcNow-[DateTimeOffset]::Parse($s.lastHealthy)).TotalSeconds -gt 30) { throw 'Production watchdog heartbeat must be healthy.' }
        $cutoff=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-900000
        if (@($s.attempts|Where-Object { $_ -gt $cutoff }).Count -ge 3) { throw 'Restart budget exhausted; wait before testing.' }
        if (Test-Path -LiteralPath (Join-Path $prod 'DatabaseBackup\operation.lock')) { throw 'Backup or restore test active; wait until complete.' }
        Write-Host 'This deliberately stops only the managed production Node application and ends active production test calls.'
        if ((Read-Host 'Type TEST to continue') -ne 'TEST') { return }
        New-Item -ItemType File -Path (Join-Path $root 'test-crash') -Force | Out-Null
        Write-Host 'Crash requested. Wait for automatic recovery and check Status.'
    }
}
