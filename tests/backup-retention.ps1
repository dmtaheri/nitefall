# Safe isolated fixtures -- never touches real Nitefall backup storage.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\scripts\Backup-Retention.ps1')
$dir = Join-Path ([IO.Path]::GetTempPath()) ("nitefall-retention-test-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$now = [datetime]::SpecifyKind([datetime]'2026-12-25T12:00:00',[DateTimeKind]::Utc)
function Make-Pair([int]$age,[string]$tag = 'valid',[switch]$Fresh) {
    $date = $now.AddDays(-$age)
    $name = 'nitefall-' + $date.ToString('yyyyMMdd-HHmmssfffZ') + '.dump'
    $path = Join-Path $dir $name
    Set-Content -LiteralPath $path -Value "fixture $age" -Encoding ASCII
    $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    if ($tag -eq 'bad') { $hash = '0' * 64 }
    if ($tag -ne 'unpaired') {
        "$hash  $name" | Set-Content -LiteralPath "$path.sha256" -Encoding ASCII
        (Get-Item -LiteralPath "$path.sha256").LastWriteTimeUtc = $(if ($Fresh) { $now } else { $date })
    }
    (Get-Item -LiteralPath $path).LastWriteTimeUtc = $(if ($Fresh) { $now } else { $date })
    return $name
}
function Assert([bool]$ok,[string]$message) { if (-not $ok) { throw $message } }
try {
    $old1 = Make-Pair 23
    $old2 = Make-Pair 22
    $plan = @(Get-NitefallRetentionPlan -ArchiveDirectory $dir -NowUtc $now)
    Assert ($plan.Count -eq 2 -and @($plan | Where-Object Delete).Count -eq 0) 'Must retain two even if both expired.'
    $recent = Make-Pair 1
    $boundary = Make-Pair 14
    $bad = Make-Pair 40 'bad'
    $unpaired = Make-Pair 50 'unpaired'
    $fresh = Make-Pair 30 -Fresh
    Set-Content -LiteralPath (Join-Path $dir 'unrelated.dump') -Value 'unrelated'
    $plan = @(Get-NitefallRetentionPlan -ArchiveDirectory $dir -NowUtc $now)
    $deletions = @($plan | Where-Object Delete)
    Assert ($deletions.Count -eq 2) 'Expected exactly two expired candidates.'
    Assert ($old1 -in $deletions.Name -and $old2 -in $deletions.Name) 'Wrong candidates.'
    Assert ($recent -notin $deletions.Name -and $boundary -notin $deletions.Name -and $fresh -notin $deletions.Name) 'Recent/boundary/fresh file selected.'
    Assert ($bad -notin $plan.Name -and $unpaired -notin $plan.Name) 'Invalid pairs must not count.'
    Assert ((Test-Path (Join-Path $dir $old1)) -and (Test-Path (Join-Path $dir $old2))) 'Planning must never delete files.'
    Write-Host 'PASS: minimum two, expiry boundary, verified pairs only, fresh files and unrelated files protected, dry-run planning.'
} finally {
    Remove-Item -LiteralPath $dir -Recurse -Force
}
