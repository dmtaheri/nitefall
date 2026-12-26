param([ValidateSet('Status','Test','Configure','Scan')][string]$Action='Status')
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Nitefall-Production\Alerts'
$task = 'Nitefall Production Alerts'
$audit = 'Nitefall Production Dependency Audit'
if (-not (Test-Path -LiteralPath $root -PathType Container) -or ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Alerts folder not installed or redirected.' }
if ($Action -eq 'Status') {
    Get-ScheduledTask -TaskName $task,$audit | Select-Object TaskName,State
    foreach ($name in @($task,$audit)) {
        Write-Host $name
        Get-ScheduledTaskInfo -TaskName $name | Select-Object LastRunTime,LastTaskResult,NextRunTime | Format-List
    }
    $file = Join-Path $root 'status.json'
    if (Test-Path -LiteralPath $file -PathType Leaf) {
        $s = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
        Write-Host "Monitor last sample (UTC): $([DateTimeOffset]::FromUnixTimeMilliseconds($s.updatedAt).ToString('u'))"
        Write-Host "Webhook configured: $($s.configured)"
        $s.history | Select-Object -Last 8 | Select-Object time,key,level,delivery,attempts,error | Format-Table -AutoSize
    } else { Write-Host 'No samples recorded yet.' }
} elseif ($Action -eq 'Test') {
    $flag = Join-Path $root 'test-request'
    if ((Test-Path -LiteralPath $flag) -and ((Get-Item -LiteralPath $flag).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Test flag redirected.' }
    New-Item -ItemType File -Path $flag -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    Write-Host 'Test requested. Allow up to two minutes; check Discord and Status. Test does not stop production.'
} elseif ($Action -eq 'Scan') {
    Start-ScheduledTask -TaskName $audit
    Write-Host 'Production audit requested. A recent successful scan of the same release is skipped.'
} elseif ($Action -eq 'Configure') {
    $secure = Read-Host 'Paste new private Discord webhook URL (hidden)' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        if ($value -cnotmatch '^https://discord\.com/api(?:/v10)?/webhooks/[0-9]{17,22}/[A-Za-z0-9_-]{20,180}$') { throw 'Invalid Discord webhook URL.' }
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
        Remove-Variable value -ErrorAction SilentlyContinue
    }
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
    Start-ScheduledTask -TaskName $task
    Write-Host 'Webhook updated. Pending alerts will retry on their schedule.'
}
