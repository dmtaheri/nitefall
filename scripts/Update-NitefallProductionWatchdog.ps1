[CmdletBinding()]
param([ValidateSet('Update','Recover','Restore')][string]$Action = 'Update')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'production-watchdog-upgrade.ps1')

$prod = Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root = Join-Path $prod 'Watchdog'
$runner = Join-Path $root 'Runner'
$task = 'Nitefall Production Watchdog'
$flag = Join-Path $root 'paused'
$status = Join-Path $root 'status.json'
$journal = Join-Path $root 'upgrade.json'
$diagnostic = Join-Path $root 'startup-error.json'
$controllerLock = Join-Path $prod 'Deployment/controller.lock'
$supervisorLock = Join-Path $root 'supervisor.lock'
$stateFile = Join-Path $prod 'Deployment/state.json'
$files = @('Production-Watchdog.cjs','production-watchdog-core.cjs','production-lock-recovery.cjs','Production-Release.cjs','production-release-core.cjs')
foreach ($p in @($prod,$root,$runner,(Join-Path $prod 'Deployment'))) {
    $item = Get-Item -LiteralPath $p -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe production path.' }
}
$operation = Enter-WatchdogUpgrade $root

function Assert-Offline {
    $null = Get-WatchdogUpgradeFile $flag
    if (Test-Path -LiteralPath $controllerLock) { throw 'Controller active or interrupted. Upgrade refused.' }
    if (Test-Path -LiteralPath (Join-Path $prod 'DatabaseBackup/operation.lock')) { throw 'Backup or restore operation lock exists.' }
    $state = (Read-WatchdogUpgradeJson $stateFile 65536 'Invalid deployment state.').Value
    if (-not $state.active -or $state.pending) { throw 'Pending deployment or no approved release. Upgrade refused.' }
    if (Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(3100,3101,55432) }) { throw 'Production listeners still present.' }
}

function Test-PausedHeartbeat([datetimeoffset]$Since) {
    if (-not (Test-Path -LiteralPath $status)) { return $false }
    try {
        $s = (Read-WatchdogUpgradeJson $status 32768 'Invalid watchdog heartbeat.').Value
        $updated = [datetimeoffset]$s.updatedAt
    } catch { return $false }
    return $s.status -eq 'paused' -and $null -eq $s.childPid -and
        $updated -ge $Since -and $updated -le [datetimeoffset]::UtcNow
}

try {
    Assert-Offline
    $scheduled = Get-ScheduledTask -TaskName $task
    $identity = Get-WatchdogTaskIdentity $scheduled $runner
    $null = Get-WatchdogUpgradeFile $identity.Node
    $null = Get-WatchdogUpgradeFile (Join-Path $runner 'Launch-NitefallProductionWatchdog.js')
    $hasJournal = Test-Path -LiteralPath $journal
    if ($Action -eq 'Update') {
        if ($hasJournal) { throw 'Upgrade already in progress. Use -Action Recover or -Action Restore.' }
        if ($scheduled.State -ne 'Running' -or -not (Test-PausedHeartbeat ([datetimeoffset]::UtcNow.AddSeconds(-30)))) {
            throw 'Wait for a fresh paused heartbeat with no managed child before upgrading.'
        }
        foreach ($name in $files) {
            & $identity.Node --check (Join-Path $PSScriptRoot $name)
            if ($LASTEXITCODE -ne 0) { throw "Invalid source: $name" }
        }
        if (-not (Select-String -LiteralPath (Join-Path $PSScriptRoot 'Production-Release.cjs') -SimpleMatch 'releaseRecoveryGate' -Quiet)) {
            throw 'The candidate controller does not have the lock recovery integration.'
        }
        $null = New-WatchdogUpgrade $root $runner $PSScriptRoot $files
    } elseif (-not $hasJournal) {
        throw 'No journaled upgrade to recover. Verify the installed files and Task Scheduler state before trying a new update.'
    }

    $set = if ($Action -eq 'Restore') { 'backup' } else { 'candidate' }
    $snapshot = Get-WatchdogUpgradeSnapshot $root $set $files
    foreach ($name in $files) {
        & $identity.Node --check (Join-Path $snapshot.Directory $name)
        if ($LASTEXITCODE -ne 0) { throw "Invalid snapshot source: $name" }
    }

    Disable-ScheduledTask -TaskName $task | Out-Null
    if ($scheduled.State -eq 'Running') {
        try { Stop-ScheduledTask -TaskName $task } catch {
            if ((Get-ScheduledTask -TaskName $task).State -ne 'Disabled') { throw }
            Write-Warning 'Task Scheduler did not confirm the stop. Checking the disabled task for a detached supervisor.'
        }
    }
    $deadline = [datetimeoffset]::UtcNow.AddSeconds(30)
    while ((Get-ScheduledTask -TaskName $task).State -eq 'Running' -and [datetimeoffset]::UtcNow -lt $deadline) {
        Start-Sleep -Seconds 1
    }
    if ((Get-ScheduledTask -TaskName $task).State -ne 'Disabled') { throw 'Scheduled watchdog is not disabled and stopped.' }
    Assert-Offline
    Stop-DetachedWatchdog $supervisorLock $identity ${function:Assert-Offline}

    # Run the same guarded stale-lock checks in the operator session before starting the task.
    & $identity.Node (Join-Path $PSScriptRoot 'production-lock-recovery.cjs') recover-watchdog-upgrade
    if ($LASTEXITCODE -ne 0) { throw 'Offline lock recovery refused. See the reported stage or condition.' }
    Assert-Offline
    Install-WatchdogUpgradeSnapshot $snapshot $runner $files

    $started = [datetimeoffset]::UtcNow
    Enable-ScheduledTask -TaskName $task | Out-Null
    Start-ScheduledTask -TaskName $task
    $deadline = $started.AddSeconds(60)
    while ([datetimeoffset]::UtcNow -lt $deadline) {
        if ((Get-ScheduledTask -TaskName $task).State -eq 'Running' -and (Test-PausedHeartbeat $started)) {
            $newLock = Read-WatchdogSupervisorLock $supervisorLock
            if ($newLock -and $newLock.Time -ge $started -and (Test-PausedHeartbeat $newLock.Time) -and
                (Get-VerifiedWatchdogProcess $newLock $identity)) {
                Assert-Offline
                Remove-Item -LiteralPath $journal -ErrorAction Stop
                Write-Host 'Watchdog runner verified with a fresh paused heartbeat. Production remains paused.'
                Write-Host "Previous runner copies: $($snapshot.Backup)"
                return
            }
        }
        $failure = Read-WatchdogStartupDiagnostic $diagnostic
        if ($failure -and $failure.Time -ge $started) {
            throw 'Scheduled watchdog reported a startup error. Use Status to see its sanitized diagnostic.'
        }
        Start-Sleep -Seconds 1
    }
    $result = (Get-ScheduledTaskInfo -TaskName $task).LastTaskResult
    throw "Scheduled watchdog did not report a fresh paused heartbeat. Last task result: $result."
} catch {
    if (Test-Path -LiteralPath $journal) {
        Write-Warning 'Upgrade is incomplete. Keep production paused. Run the updater with -Action Recover or -Action Restore.'
    }
    throw
} finally {
    $operation.Dispose()
}
