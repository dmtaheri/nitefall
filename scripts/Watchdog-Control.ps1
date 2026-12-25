[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Status','Pause','Resume','TestCrash')][string]$Action)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Nitefall\Watchdog'
$task = Get-ScheduledTask -TaskName 'Nitefall Server Watchdog' -ErrorAction Stop
if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw 'Watchdog is not installed.' }
$flag = Join-Path $root 'paused'
$statusFile = Join-Path $root 'status.json'
switch ($Action) {
    'Status' {
        $task | Select-Object TaskName,State
        if (Test-Path -LiteralPath $statusFile) { Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json | ConvertTo-Json -Depth 5 }
        if (Test-Path -LiteralPath $flag) { Write-Host 'Maintenance pause is requested.' }
    }
    'Pause' {
        New-Item -ItemType File -Path $flag -Force | Out-Null
        Write-Host 'Pause requested. The watchdog will stop its managed Node process (active calls end). Wait up to 45 seconds and check Status before maintenance.'
    }
    'Resume' {
        Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue
        if ($task.State -eq 'Disabled') { Enable-ScheduledTask -TaskName $task.TaskName | Out-Null }
        if ($task.State -ne 'Running') { Start-ScheduledTask -TaskName $task.TaskName }
        Write-Host 'Resume requested. Existing restart cooldown and occupied-port checks still apply.'
    }
    'TestCrash' {
        if ($task.State -ne 'Running' -or (Test-Path -LiteralPath $flag)) { throw 'Watchdog must be running and not paused.' }
        $state = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
        if ($state.status -ne 'healthy' -or ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($state.updatedAt)).TotalSeconds -gt 30) { throw 'Wait for a healthy watchdog heartbeat.' }
        if (@($state.attempts).Count -ge 3) { throw 'Restart budget is exhausted. Wait for cooldown before testing.' }
        Write-Host 'This ends all active test calls and simulates your Node application crashing.'
        if ((Read-Host 'Type TEST to continue') -cne 'TEST') { Write-Host 'Cancelled.'; return }
        New-Item -ItemType File -Path (Join-Path $root 'test-crash') -Force | Out-Null
        Write-Host 'Crash test requested. The watchdog should detect the exit and launch a new server within roughly 30 seconds, plus startup time.'
    }
}
