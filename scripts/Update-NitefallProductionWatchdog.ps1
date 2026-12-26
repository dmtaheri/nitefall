[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$prod=Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root=Join-Path $prod 'Watchdog'
$runner=Join-Path $root 'Runner'
$task='Nitefall Production Watchdog'
$flag=Join-Path $root 'paused'
$controllerLock=Join-Path $prod 'Deployment\controller.lock'
$supervisorLock=Join-Path $root 'supervisor.lock'
$stateFile=Join-Path $prod 'Deployment\state.json'
foreach ($p in @($prod,$root,$runner,(Join-Path $prod 'Deployment'))) {
    $item=Get-Item -LiteralPath $p
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe production path.' }
}
if (-not (Test-Path -LiteralPath $flag)) { throw 'Pause production and wait for the controller to stop first.' }
if ((Get-ScheduledTask -TaskName $task).State -ne 'Running') { throw 'Existing watchdog must be running in paused mode before upgrading.' }
$s=Get-Content -LiteralPath (Join-Path $root 'status.json') -Raw | ConvertFrom-Json
if ($s.status -ne 'paused' -or $null -ne $s.childPid -or ([DateTimeOffset]::UtcNow-[DateTimeOffset]::Parse($s.updatedAt)).TotalSeconds -gt 30) { throw 'Wait for a fresh paused heartbeat and no managed child.' }
function Assert-Offline {
    if (Test-Path -LiteralPath $controllerLock) { throw 'Controller active or interrupted; update refused.' }
    if (Test-Path -LiteralPath (Join-Path $prod 'DatabaseBackup\operation.lock')) { throw 'Backup/restore operation lock exists.' }
    $state=Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    if (-not $state.active -or $state.pending) { throw 'Pending deployment or no approved release; update refused.' }
    if (Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(3100,3101,55432) }) { throw 'Production listeners still present.' }
}
Assert-Offline
$files=@('Production-Watchdog.cjs','production-watchdog-core.cjs','production-lock-recovery.cjs','Production-Release.cjs','production-release-core.cjs')
foreach ($name in $files) {
    & node --check (Join-Path $PSScriptRoot $name)
    if ($LASTEXITCODE -ne 0) { throw "Invalid source: $name" }
}
if (-not (Select-String -LiteralPath (Join-Path $PSScriptRoot 'Production-Release.cjs') -SimpleMatch 'releaseRecoveryGate' -Quiet)) { throw 'Apply the new integration first.' }
# Only stop the supervisor after confirming its child is gone. Disable temporarily
# so the old task cannot restart while its installed files are being replaced.
Disable-ScheduledTask -TaskName $task | Out-Null
try {
    Stop-ScheduledTask -TaskName $task
    for ($i=0; $i -lt 30; $i++) {
        if ((Get-ScheduledTask -TaskName $task).State -ne 'Running') { break }
        Start-Sleep -Seconds 1
    }
    if ((Get-ScheduledTask -TaskName $task).State -eq 'Running') { throw 'Old scheduled task did not stop.' }
    Assert-Offline
    if (Test-Path -LiteralPath $supervisorLock) {
        $old=Get-Content -LiteralPath $supervisorLock -Raw | ConvertFrom-Json
        if (-not ($old.pid -is [int] -or $old.pid -is [long]) -or $old.pid -lt 1) { throw 'Invalid old supervisor lock.' }
        if (Get-CimInstance Win32_Process -Filter "ProcessId = $($old.pid)" -ErrorAction Stop) { throw 'Old supervisor PID still exists. Do not overwrite its runner.' }
    }
    # Preserve the old stable runner scripts for operator rollback.
    $save=Join-Path $root ('RunnerBackup-'+[guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $save | Out-Null
    foreach ($name in $files) {
        $dest=Join-Path $runner $name
        if (Test-Path -LiteralPath $dest) { Copy-Item -LiteralPath $dest -Destination (Join-Path $save $name) }
    }
    foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $runner $name) -Force }
    Enable-ScheduledTask -TaskName $task | Out-Null
    Start-ScheduledTask -TaskName $task
    Write-Host 'Production watchdog runner updated. Pause remains enabled. Wait for a fresh paused heartbeat; then Resume.'
    Write-Host 'If the old supervisor left a stale lock, the new runner will verify and archive it automatically.'
    Write-Host "Previous runner copies: $save"
} catch {
    Write-Warning 'Upgrade interrupted. Production remains paused; inspect task status and runner files before resuming.'
    throw
}
