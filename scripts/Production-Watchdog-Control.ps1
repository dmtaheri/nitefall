[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Status','Pause','Resume','TestCrash')][string]$Action)
$ErrorActionPreference='Stop'
$prod=Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$root=Join-Path $prod 'Watchdog'
$task='Nitefall Production Watchdog'
$flag=Join-Path $root 'paused'
$status=Join-Path $root 'status.json'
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
    }
    'Pause' {
        if (Test-Path -LiteralPath (Join-Path $prod 'DatabaseBackup\operation.lock')) { throw 'Backup or restore test active; wait until complete.' }
        New-Item -ItemType File -Path $flag -Force | Out-Null
        Write-Host 'Pause requested. Active calls end; allow up to 150 seconds for app and database shutdown. Check Status for paused and controller lock False before deploying or playing.'
    }
    'Resume' {
        if (Test-Path -LiteralPath (Join-Path $prod 'Deployment\controller.lock')) { throw 'Release controller still active or interrupted. Stop manual production normally first.' }
        foreach ($port in @(3100,3101,55432)) {
            if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Port $port occupied. Stop manual production normally first." }
        }
        Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue
        if ($t.State -ne 'Running') { Start-ScheduledTask -TaskName $task }
        Write-Host 'Resume requested. Check Status after startup. Restart budget still applies.'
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
