[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BetaRoot,
    [Parameter(Mandatory)][string]$Node,
    [ValidateSet('Update','Recover','Restore')][string]$Action = 'Update'
)
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows beta watchdog updater only.' }
. (Join-Path $PSScriptRoot 'production-watchdog-upgrade.ps1')

$root = [IO.Path]::GetFullPath($BetaRoot)
if ($BetaRoot -cne $root -or (Split-Path -Leaf $root) -cne 'Nitefall-Beta' -or
    (Split-Path -Parent $PSScriptRoot) -ine (Join-Path $root 'Control')) { throw 'Expected the beta Control checkout.' }
$nodeFile = Get-WatchdogUpgradeFile $Node
if ($nodeFile.FullName -ine $Node -or $nodeFile.Name -ine 'node.exe') { throw 'Use an absolute Node executable path.' }
$nodePath = $nodeFile.Directory
while ($nodePath) {
    if ($nodePath.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Use a canonical Node executable path.' }
    $nodePath = $nodePath.Parent
}
$watch = Join-Path $root 'Watchdog'
$runner = Join-Path $watch 'Runner'
$files = @('Launch-NitefallBetaWatchdog.cjs')
$entry = Join-Path $runner $files[0]
$paused = Join-Path $watch 'paused'
$journal = Join-Path $watch 'upgrade.json'
$lock = Join-Path $watch 'supervisor.lock'
$release = Join-Path $PSScriptRoot 'Beta-Release.cjs'
$watchdog = Join-Path $PSScriptRoot 'Beta-Watchdog.cjs'
$identity = @{Node=$Node; Entry=$entry; Sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}
foreach ($dir in @($root,$watch,$runner,(Join-Path $root 'Deployment'))) {
    $item = Get-Item -LiteralPath $dir -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe beta watchdog path.' }
}
function Assert-Offline {
    $null = Get-WatchdogUpgradeFile $paused
    $value = & $Node $release status $root
    if ($LASTEXITCODE -ne 0) { throw 'Beta release identity could not be verified.' }
    $state = ($value | ConvertFrom-Json)
    if ($state.environment -cne 'beta' -or $state.pending -or $state.controller) { throw 'Beta controller or pending release still present.' }
    if (Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(3200,3201) }) { throw 'Beta application listeners are still present.' }
}
$operation = Enter-WatchdogUpgrade $watch
try {
    Assert-Offline
    if ($Action -eq 'Update') {
        if (Test-Path -LiteralPath $journal) { throw 'Use Recover or Restore for the existing upgrade.' }
        & $Node --check (Join-Path $PSScriptRoot $files[0])
        if ($LASTEXITCODE -ne 0) { throw 'Candidate beta launcher is invalid.' }
        $null = New-WatchdogUpgrade $watch $runner $PSScriptRoot $files
    }
    $set = if ($Action -eq 'Restore') { 'backup' } else { 'candidate' }
    $snapshot = Get-WatchdogUpgradeSnapshot $watch $set $files
    & $Node --check (Join-Path $snapshot.Directory $files[0])
    if ($LASTEXITCODE -ne 0) { throw 'Beta launcher snapshot is invalid.' }
    Stop-DetachedWatchdog $lock $identity ${function:Assert-Offline}
    $oldLock = Read-WatchdogSupervisorLock $lock
    if ($oldLock) {
        # The shared stale-lock age guard remains active after a detached stop.
        $seconds = 31 - ([datetimeoffset]::UtcNow - $oldLock.Time).TotalSeconds
        if ($seconds -gt 0) { Start-Sleep -Seconds ([int][Math]::Ceiling($seconds)) }
    }
    & $Node $release recover-upgrade $root
    if ($LASTEXITCODE -ne 0) { throw 'Beta offline lock recovery refused.' }
    Assert-Offline
    Install-WatchdogUpgradeSnapshot $snapshot $runner $files
    $started = [datetimeoffset]::UtcNow
    $helper = Start-Process -FilePath $Node -ArgumentList ('"' + $entry + '"') -WorkingDirectory $runner -WindowStyle Hidden -PassThru
    & $Node $watchdog wait-paused $root
    if ($LASTEXITCODE -ne 0) { throw 'Updated beta launcher did not report paused readiness.' }
    $newLock = Read-WatchdogSupervisorLock $lock
    if (!$newLock -or $newLock.Pid -ne $helper.Id -or $newLock.Time -lt $started -or !(Get-VerifiedWatchdogProcess $newLock $identity)) {
        throw 'Updated beta supervisor identity could not be verified.'
    }
    & $Node $watchdog stop $root
    if ($LASTEXITCODE -ne 0 -or !$helper.WaitForExit(20000) -or $helper.ExitCode -ne 0 -or (Test-Path -LiteralPath $lock)) {
        throw 'Updated beta supervisor failed to shut down cleanly.'
    }
    Assert-Offline
    Remove-Item -LiteralPath $journal -ErrorAction Stop
    Write-Host 'Beta launcher verified. The watchdog remains paused.'
} finally { $operation.Dispose() }
