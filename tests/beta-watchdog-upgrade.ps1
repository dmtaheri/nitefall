$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/production-watchdog-upgrade.ps1')

function Assert($Condition, [string]$Message) { if (!$Condition) { throw $Message } }
$temp = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('nitefall-beta-upgrade-' + [guid]::NewGuid().ToString('N')))).FullName
try {
    $watch = (New-Item -ItemType Directory -Path (Join-Path $temp 'Watchdog')).FullName
    $runner = (New-Item -ItemType Directory -Path (Join-Path $watch 'Runner')).FullName
    $files = @('Launch-NitefallBetaWatchdog.cjs')
    $entry = Join-Path $runner $files[0]
    $previous = "'use strict'; // fixture previous runner"
    [IO.File]::WriteAllText($entry, $previous)
    $source = Join-Path $PSScriptRoot '../scripts'
    $operation = Enter-WatchdogUpgrade $watch
    try {
        $null = New-WatchdogUpgrade $watch $runner $source $files
        $snapshot = Get-WatchdogUpgradeSnapshot $watch candidate $files
        Install-WatchdogUpgradeSnapshot $snapshot $runner $files
        Assert ((Get-FileHash -LiteralPath $entry).Hash -eq (Get-FileHash -LiteralPath (Join-Path $source $files[0])).Hash) 'Candidate launcher differs.'
        [IO.File]::AppendAllText((Join-Path $snapshot.Directory $files[0]), '// corrupted fixture')
        $refused = $false
        try { $null = Get-WatchdogUpgradeSnapshot $watch candidate $files }
        catch { $refused = $_.Exception.Message -like '*checksum*' }
        Assert $refused 'Corrupted candidate was accepted.'
        Install-WatchdogUpgradeSnapshot (Get-WatchdogUpgradeSnapshot $watch backup $files) $runner $files
        Assert ([IO.File]::ReadAllText($entry) -ceq $previous) 'Beta runner recovery did not restore the backup.'
        Assert (Test-Path -LiteralPath (Join-Path $watch 'upgrade.json')) 'Only verified operation can clear journal.'
    } finally { $operation.Dispose() }
    Write-Host 'PASS: beta launcher snapshot, checksum refusal, and restoration with shared watchdog upgrade helpers.'
} finally {
    if ((Resolve-Path -LiteralPath $temp).Path -ne $temp) { throw 'Temporary fixture changed.' }
    Remove-Item -LiteralPath $temp -Recurse -Force
}
