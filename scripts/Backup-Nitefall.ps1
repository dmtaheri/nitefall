# Windows PowerShell 5.1. Optional 14-day retention after a successful backup.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This backup requires Windows.' }
$root = Join-Path $env:LOCALAPPDATA 'Nitefall\DatabaseBackup'
$archives = Join-Path $root 'Archives'
$log = Join-Path $root 'backup.log'
$lock = $null
$partial = $null
$hashPartial = $null
$exitCode = 1

function Write-BackupLog([string]$message) {
    Add-Content -LiteralPath $log -Value ("{0} {1}" -f [DateTime]::UtcNow.ToString('o'), $message) -Encoding UTF8
}
function Invoke-PgTool([string]$exe, [string[]]$arguments) {
    # pg tools report diagnostics on stderr; exit status determines failure.
    $ErrorActionPreference = 'Continue'
    & $exe @arguments 2>> $log
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $exe) failed (exit $LASTEXITCODE)." }
}
try {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw 'Run Install-NitefallBackup.ps1 first.' }
    $lock = [IO.File]::Open((Join-Path $root 'backup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    New-Item -ItemType Directory -Path $archives -Force | Out-Null
    $config = Get-Content -LiteralPath (Join-Path $root 'config.json') -Raw | ConvertFrom-Json
    if ([int]$config.Port -ne 5432) { throw 'Existing backup task is development only (port 5432).' }
    $credential = Import-Clixml -LiteralPath (Join-Path $root 'credential.xml')
    if ($credential.UserName -cne 'nitefall_backup') { throw 'Unexpected backup database user.' }
    $dump = Join-Path $config.PgBin 'pg_dump.exe'
    $restore = Join-Path $config.PgBin 'pg_restore.exe'
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmssfffZ')
    $final = Join-Path $archives ("nitefall-$stamp.dump")
    $partial = "$final.partial"
    $hashPartial = "$final.sha256.partial"
    Write-BackupLog 'START nitefall backup'
    # Remove inherited libpq service/options overrides for this child process.
    # The plaintext password exists only in process memory/environment during pg_dump.
    $oldVars = @{}
    $names = @('PGPASSWORD','PGSERVICE','PGSERVICEFILE','PGOPTIONS','PGHOSTADDR','PGPASSFILE','PGSSLCERT','PGSSLKEY','PGSSLROOTCERT','PGSSLMODE','PGCONNECT_TIMEOUT')
    foreach ($name in $names) {
        $oldVars[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
        [Environment]::SetEnvironmentVariable($name,$null,'Process')
    }
    try {
        $env:PGPASSWORD = $credential.GetNetworkCredential().Password
        $env:PGCONNECT_TIMEOUT = '10'
        Invoke-PgTool $dump @('--host=127.0.0.1', "--port=$($config.Port)", '--username=nitefall_backup', '--dbname=nitefall', '--no-password', '--format=custom', '--lock-wait-timeout=10000', "--file=$partial")
    } finally {
        foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$oldVars[$name],'Process') }
        Remove-Variable credential -ErrorAction SilentlyContinue
    }
    if ((Get-Item -LiteralPath $partial).Length -le 0) { throw 'Empty archive.' }
    $toc = Invoke-PgTool $restore @('--list', $partial)
    foreach ($table in @('sessions','reports','blocks','bans','moderation_actions','analytics_daily','analytics_presence','analytics_regions')) {
        if (-not ($toc -match ('\bTABLE DATA nitefall ' + [regex]::Escape($table) + '\s'))) { throw "Missing expected table data entry: $table" }
    }
    # Read the archive contents without connecting to PostgreSQL or executing SQL.
    Invoke-PgTool $restore @('--file=NUL', $partial)
    $hash = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash
    "$hash  $([IO.Path]::GetFileName($final))" | Set-Content -LiteralPath $hashPartial -Encoding ASCII
    # Publish checksum first; only expose a completed archive once checks passed.
    Move-Item -LiteralPath $hashPartial -Destination "$final.sha256"
    $hashPartial = $null
    Move-Item -LiteralPath $partial -Destination $final
    $partial = $null
    Write-BackupLog "SUCCESS $([IO.Path]::GetFileName($final)) bytes=$((Get-Item -LiteralPath $final).Length)"
    Write-Host "Backup verified: $final"
    # Retention is opt-in, separate from credentials and Git. Without the marker
    # this is a dry run. The current backup passed archive checks and publication.
    . (Join-Path $PSScriptRoot 'Backup-Retention.ps1')
    $retentionEnabled = Test-Path -LiteralPath (Join-Path $root 'retention-14-days.enabled') -PathType Leaf
    $plan = @(Get-NitefallRetentionPlan -ArchiveDirectory $archives)
    if ($plan.Count -lt 2) {
        Write-BackupLog 'RETENTION SKIPPED: fewer than two checksum-verified backup pairs.'
    } else {
        $candidates = @($plan | Where-Object Delete)
        $removed = 0
        foreach ($entry in $candidates) {
            if ($retentionEnabled) {
                Remove-Item -LiteralPath $entry.DumpPath -ErrorAction Stop
                Remove-Item -LiteralPath $entry.ChecksumPath -ErrorAction Stop
                $removed++
                Write-BackupLog "RETENTION DELETED $($entry.Name)"
            } else {
                Write-BackupLog "RETENTION PREVIEW would delete $($entry.Name)"
            }
        }
        if ($retentionEnabled) {
            Write-BackupLog "RETENTION enabled: removed=$removed; verified retained=$($plan.Count - $removed); policy=14 days, minimum 2"
        } else {
            Write-BackupLog "RETENTION preview: eligible=$($candidates.Count); no files deleted"
        }
    }
    $exitCode = 0
} catch {
    $message = $_.Exception.Message
    if ($lock) { try { Write-BackupLog "FAIL $message" } catch {} }
    [Console]::Error.WriteLine("Backup failed: $message")
} finally {
    # Only remove this run's unfinished files here; retention is handled above.
    foreach ($path in @($partial,$hashPartial)) {
        if ($path -and (Test-Path -LiteralPath $path)) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
    }
    if ($lock) { $lock.Dispose() }
}
exit $exitCode
