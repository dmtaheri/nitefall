$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/production-watchdog-upgrade.ps1')
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Refused([scriptblock]$Operation, [string]$Expected) {
    try { & $Operation } catch {
        if ($_.Exception.Message -like "*$Expected*") { return }
        throw
    }
    throw "Expected refusal: $Expected"
}
function Get-FixtureNodeCommand([string]$Name) {
    $command = Get-Command -Name $Name -CommandType Application -All -ErrorAction Stop | Select-Object -First 1
    if (-not $command -or -not [IO.Path]::IsPathRooted($command.Path)) {
        throw 'The upgrade fixture requires an absolute Node application path.'
    }
    return $command.Path
}

$tmp = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('nitefall-upgrade-test-' + [guid]::NewGuid().ToString('N')))).FullName
$windows = $env:WINDIR
$localAppData = $env:LOCALAPPDATA
$isWindowsHost = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
$nodeName = if ($isWindowsHost) { 'node.exe' } else { 'node' }
try {
    $fixtureNode = & (Get-FixtureNodeCommand $nodeName) -p "require('node:fs').realpathSync(process.execPath)"
    if ($LASTEXITCODE -ne 0 -or $fixtureNode -isnot [string] -or -not [IO.Path]::IsPathRooted($fixtureNode)) {
        throw 'Could not identify the Node executable running the upgrade fixture.'
    }
    $null = Get-WatchdogUpgradeFile $fixtureNode
    $priorPath = $env:PATH
    try {
        $first = (New-Item -ItemType Directory -Path (Join-Path $tmp 'first node')).FullName
        $second = (New-Item -ItemType Directory -Path (Join-Path $tmp 'second node')).FullName
        $firstNode = Join-Path $first $nodeName
        $secondNode = Join-Path $second $nodeName
        foreach ($path in @($firstNode,$secondNode)) {
            # These are discovery fixtures. Neither placeholder is executed.
            [IO.File]::WriteAllText($path, '')
            if (-not $isWindowsHost) {
                & chmod u+x -- $path
                if ($LASTEXITCODE -ne 0) { throw 'Could not make the Node discovery fixture executable.' }
            }
        }
        $env:PATH = @($first,$second,$priorPath) -join [IO.Path]::PathSeparator
        $discovered = @(Get-Command -Name $nodeName -CommandType Application -All -ErrorAction Stop)
        Assert (($firstNode -cin $discovered.Path) -and ($secondNode -cin $discovered.Path)) 'Expected both fixture Node applications on PATH.'
        Assert ((Get-FixtureNodeCommand $nodeName) -ceq $firstNode) 'Expected one Node path from the first PATH entry.'
        $env:PATH = @($second,$first,$priorPath) -join [IO.Path]::PathSeparator
        Assert ((Get-FixtureNodeCommand $nodeName) -ceq $secondNode) 'Node resolution did not follow the reordered PATH.'
    } finally { $env:PATH = $priorPath }

    $runner = (New-Item -ItemType Directory -Path (Join-Path $tmp 'Runner')).FullName
    $source = (New-Item -ItemType Directory -Path (Join-Path $tmp 'Source')).FullName
    $files = @('one.cjs','two.cjs')
    foreach ($name in $files) {
        [IO.File]::WriteAllText((Join-Path $runner $name), "old-$name")
        [IO.File]::WriteAllText((Join-Path $source $name), "new-$name")
    }
    $mutex = Enter-WatchdogUpgrade $tmp
    try {
        $refused = $false
        try { $handle = Enter-WatchdogUpgrade $tmp; $handle.Dispose() }
        catch {
            if ($_.Exception.GetBaseException() -isnot [IO.IOException]) { throw }
            $refused = $true
        }
        Assert $refused 'A second updater acquired the held upgrade lock.'
    }
    finally { $mutex.Dispose() }
    $backup = New-WatchdogUpgrade $tmp $runner $source $files
    Assert ((Get-Content -LiteralPath (Join-Path $runner 'one.cjs') -Raw) -ceq 'old-one.cjs') 'Staging changed the installed runner.'
    [IO.File]::WriteAllText((Join-Path $runner 'one.cjs'), 'interrupted copy')
    [IO.File]::WriteAllText((Join-Path $source 'one.cjs'), 'later checkout')
    $candidate = Get-WatchdogUpgradeSnapshot $tmp 'candidate' $files
    Install-WatchdogUpgradeSnapshot $candidate $runner $files
    Assert ((Get-Content -LiteralPath (Join-Path $runner 'one.cjs') -Raw) -ceq 'new-one.cjs') 'Recovery did not use the saved candidate.'
    [IO.File]::WriteAllText((Join-Path $candidate.Directory 'one.cjs'), 'changed after validation')
    & {
        function Get-FileHash([string]$LiteralPath, $ErrorAction) {
            # Unix already marks the dot-prefixed temporary file hidden.
            if ($isWindowsHost -and [IO.Path]::GetFileName($LiteralPath).StartsWith('.upgrade-')) {
                $attributes = [IO.File]::GetAttributes($LiteralPath)
                [IO.File]::SetAttributes($LiteralPath, ($attributes -bor [IO.FileAttributes]::Hidden))
            }
            Microsoft.PowerShell.Utility\Get-FileHash -LiteralPath $LiteralPath -ErrorAction $ErrorAction
        }
        Assert-Refused { Install-WatchdogUpgradeSnapshot $candidate $runner $files } 'changed before installation'
    }
    Assert (@(Get-ChildItem -LiteralPath $runner -Force -File -Filter '.upgrade-*.tmp').Count -eq 0) 'Rejected installation left a temporary file.'
    Assert ((Get-Content -LiteralPath (Join-Path $runner 'one.cjs') -Raw) -ceq 'new-one.cjs') 'A changed snapshot replaced the verified file.'
    [IO.File]::WriteAllText((Join-Path $candidate.Directory 'one.cjs'), 'new-one.cjs')
    [IO.File]::WriteAllText((Join-Path $candidate.Directory 'two.cjs'), 'corrupt')
    Assert-Refused { Get-WatchdogUpgradeSnapshot $tmp 'candidate' $files } 'checksum mismatch'
    Install-WatchdogUpgradeSnapshot (Get-WatchdogUpgradeSnapshot $tmp 'backup' $files) $runner $files
    Assert ((Get-Content -LiteralPath (Join-Path $runner 'one.cjs') -Raw) -ceq 'old-one.cjs') 'Restore did not restore the backup.'
    Assert (Test-Path -LiteralPath $backup) 'Backup was removed.'
    $journal = Join-Path $tmp 'upgrade.json'
    $original = Get-Content -LiteralPath $journal -Raw
    try {
        [IO.File]::WriteAllText($journal, '{"unexpected":"fixture-private-value"')
        Assert-Refused { Get-WatchdogUpgradeSnapshot $tmp 'candidate' $files } 'Invalid watchdog upgrade journal.'
        Assert-Refused { Get-WatchdogUpgradeSnapshot $tmp 'backup' $files } 'Invalid watchdog upgrade journal.'
    } finally { [IO.File]::WriteAllText($journal, $original) }
    $diagnostic = Join-Path $tmp 'startup-error.json'
    [IO.File]::WriteAllText($diagnostic, '{"stage":"load-runner","code":"OPEN_SECRET","time":"fixture-private-value"}')
    Assert ($null -eq (Read-WatchdogStartupDiagnostic $diagnostic)) 'Untrusted diagnostic fields were accepted.'

    $env:WINDIR = $tmp
    $identity = @{Node=(Join-Path $tmp 'node.exe'); Entry=(Join-Path $runner 'Production-Watchdog.cjs'); Sid='fixture-sid'}
    $created = [datetimeoffset]::UtcNow.AddMinutes(-5)
    $time = $created.AddSeconds(2)
    $script:fixtureProcess = [pscustomobject]@{Name='node.exe'; ExecutablePath=$identity.Node; CreationDate=$created;
        CommandLine=('"'+$identity.Node+'" "'+$identity.Entry+'"')}
    $lock = Join-Path $tmp 'supervisor.lock'
    [IO.File]::WriteAllText($lock, (@{pid=4321; time=$time.ToString('o')} | ConvertTo-Json))
    $script:fixtureChildren = @([pscustomobject]@{Name='conhost.exe'; ExecutablePath=(Join-Path (Join-Path $tmp 'System32') 'conhost.exe')})
    $script:fixtureHandle = [pscustomobject]@{Handle=1; StartTime=$created.UtcDateTime; HasExited=$false; Kills=0}
    $script:fixtureHandle | Add-Member ScriptMethod Kill { $this.Kills++ }
    $script:fixtureHandle | Add-Member ScriptMethod WaitForExit { return $true }
    $script:fixtureHandle | Add-Member ScriptMethod Dispose {}
    $script:reusedProcess = $null
    $script:processLookups = 0
    function Get-CimInstance($Class, $Filter, $ErrorAction) {
        if ($Filter -like 'ParentProcessId*') { return $script:fixtureChildren }
        if ($fixtureScheduler -and $fixtureScheduler.Process) { return $fixtureScheduler.Process }
        if ($script:reusedProcess -and (++$script:processLookups -eq 2)) { return $script:reusedProcess }
        return $script:fixtureProcess
    }
    $script:fixtureOwner = 'fixture-sid'
    function Invoke-CimMethod($InputObject, $MethodName, $ErrorAction) { return @{ReturnValue=0; Sid=$fixtureOwner} }
    function Get-Process($Id, $ErrorAction) { Assert ($Id -eq 4321) 'Unexpected PID'; return $script:fixtureHandle }
    Assert-Refused { Stop-DetachedWatchdog $lock $identity { throw 'production active fixture' } } 'production active fixture'
    $script:fixtureOwner = 'other-user'
    Assert-Refused { Stop-DetachedWatchdog $lock $identity {} } 'does not match'
    $script:fixtureOwner = 'fixture-sid'
    $script:fixtureProcess.ExecutablePath = $secondNode
    Assert-Refused { Stop-DetachedWatchdog $lock $identity {} } 'does not match'
    $script:fixtureProcess.ExecutablePath = $identity.Node
    $script:fixtureProcess.CreationDate = $time.AddSeconds(1)
    Assert-Refused { Stop-DetachedWatchdog $lock $identity {} } 'does not match'
    $script:fixtureProcess.CreationDate = $created
    $script:reusedProcess = $script:fixtureProcess.PSObject.Copy()
    $script:reusedProcess.CreationDate = $created.AddMilliseconds(250)
    Assert-Refused { Stop-DetachedWatchdog $lock $identity {} } 'identity changed'
    $script:reusedProcess = $null
    $script:fixtureChildren[0].ExecutablePath = Join-Path $tmp 'conhost.exe'
    Assert-Refused { Stop-DetachedWatchdog $lock $identity {} } 'non-console child'
    Assert ($script:fixtureHandle.Kills -eq 0) 'A refused process was terminated.'
    $script:fixtureChildren[0].ExecutablePath = Join-Path (Join-Path $tmp 'System32') 'conhost.exe'
    Stop-DetachedWatchdog $lock $identity {}
    Assert ($script:fixtureHandle.Kills -eq 1) 'Verified supervisor was not stopped exactly once.'
    Assert (Test-Path -LiteralPath $lock) 'Process fallback removed the lock without guarded recovery.'

    $env:LOCALAPPDATA = $tmp
    $controlRoot = (New-Item -ItemType Directory -Path (Join-Path $tmp 'Nitefall-Production/Watchdog') -Force).FullName
    $pause = Join-Path $controlRoot 'paused'
    $controlJournal = Join-Path $controlRoot 'upgrade.json'
    [IO.File]::WriteAllText((Join-Path $controlRoot 'installed'), '')
    [IO.File]::WriteAllText($pause, '')
    [IO.File]::WriteAllText($controlJournal, '{}')
    function Get-ScheduledTask($TaskName) { return @{State='Ready'} }
    function Get-NetTCPConnection($State, $ErrorAction) {}
    function Start-ScheduledTask($TaskName, $ErrorAction) { throw 'Mock scheduler start failed.' }
    $control = Join-Path $PSScriptRoot '../scripts/Production-Watchdog-Control.ps1'
    Assert-Refused { & $control -Action Resume } 'Watchdog upgrade incomplete'
    Remove-Item -LiteralPath $controlJournal
    Assert-Refused { & $control -Action Resume } 'Mock scheduler start failed.'
    Assert (Test-Path -LiteralPath $pause) 'A failed scheduler start cleared the pause flag.'

    # Run the updater entry point with temporary runner files and mocked Scheduler/CIM.
    $upgradeSource = (New-Item -ItemType Directory -Path (Join-Path $tmp 'UpgradeSource')).FullName
    $scripts = Join-Path $PSScriptRoot '../scripts'
    Copy-Item -LiteralPath (Join-Path $scripts 'Update-NitefallProductionWatchdog.ps1') -Destination $upgradeSource
    $helper = Get-Content -LiteralPath (Join-Path $scripts 'production-watchdog-upgrade.ps1') -Raw
    [IO.File]::WriteAllText((Join-Path $upgradeSource 'production-watchdog-upgrade.ps1'), $helper + @'

function Get-WatchdogTaskIdentity($Task, [string]$Runner) { return $fixtureScheduler.Identity }
'@)
    $installed = (New-Item -ItemType Directory -Path (Join-Path $controlRoot 'Runner')).FullName
    [IO.File]::WriteAllText((Join-Path $installed 'Launch-NitefallProductionWatchdog.js'), '')
    $deployment = (New-Item -ItemType Directory -Path (Join-Path $controlRoot '../Deployment')).FullName
    [IO.File]::WriteAllText((Join-Path $deployment 'state.json'), '{"active":{"sha":"fixture"},"pending":null}')
    $upgradeFiles = @('Production-Watchdog.cjs','production-watchdog-core.cjs','production-lock-recovery.cjs','Production-Release.cjs','production-release-core.cjs')
    foreach ($name in $upgradeFiles) {
        [IO.File]::WriteAllText((Join-Path $installed $name), '// old runner')
        [IO.File]::WriteAllText((Join-Path $upgradeSource $name), '// candidate runner releaseRecoveryGate')
    }
    $fixtureScheduler = @{State='Running'; FailStart=$true; Identity=@{Node=$fixtureNode; Entry=(Join-Path $installed 'Production-Watchdog.cjs'); Sid='fixture-sid'}}
    $installedLock = Join-Path $controlRoot 'supervisor.lock'
    $heartbeat = Join-Path $controlRoot 'status.json'
    function Get-ScheduledTask($TaskName) { return @{State=$fixtureScheduler.State} }
    function Disable-ScheduledTask($TaskName) { $fixtureScheduler.State = 'Disabled' }
    function Stop-ScheduledTask($TaskName) {
        if (Test-Path -LiteralPath $installedLock) { Remove-Item -LiteralPath $installedLock }
    }
    function Enable-ScheduledTask($TaskName) { $fixtureScheduler.State = 'Ready' }
    function Write-FixtureHeartbeat {
        $time = [datetimeoffset]::UtcNow
        $fixtureScheduler.Process = [pscustomobject]@{Name='node.exe'; ExecutablePath=$fixtureScheduler.Identity.Node;
            CreationDate=$time.AddSeconds(-1); CommandLine=('"'+$fixtureScheduler.Identity.Node+'" "'+$fixtureScheduler.Identity.Entry+'"')}
        [IO.File]::WriteAllText($heartbeat, (@{status='paused'; childPid=$null; updatedAt=$time.ToString('o')} | ConvertTo-Json))
        [IO.File]::WriteAllText($installedLock, (@{pid=4321; time=$time.ToString('o')} | ConvertTo-Json))
    }
    function Start-ScheduledTask($TaskName, $ErrorAction) {
        if ($fixtureScheduler.FailStart) { throw 'Mock scheduler start failed.' }
        $fixtureScheduler.State = 'Running'
        Write-FixtureHeartbeat
    }
    $updater = Join-Path $upgradeSource 'Update-NitefallProductionWatchdog.ps1'
    Write-FixtureHeartbeat
    Assert-Refused { & $updater } 'Mock scheduler start failed.'
    Assert ((Test-Path -LiteralPath $controlJournal) -and (Test-Path -LiteralPath $pause)) 'An interrupted start did not preserve its journal and pause.'
    [IO.File]::WriteAllText((Join-Path $installed 'Production-Watchdog.cjs'), 'mixed files after interruption')
    $fixtureScheduler.FailStart = $false
    & $updater -Action Recover
    Assert ((Get-Content -LiteralPath (Join-Path $installed 'Production-Watchdog.cjs') -Raw) -ceq '// candidate runner releaseRecoveryGate') 'Recover did not reinstall the saved candidate.'
    Assert (-not (Test-Path -LiteralPath $controlJournal)) 'Recovery left a journal after a verified paused start.'

    [IO.File]::WriteAllText((Join-Path $upgradeSource 'Production-Watchdog.cjs'), '// second candidate')
    $fixtureScheduler.FailStart = $true
    Assert-Refused { & $updater } 'Mock scheduler start failed.'
    $brokenCandidate = Get-WatchdogUpgradeSnapshot $controlRoot 'candidate' $upgradeFiles
    [IO.File]::WriteAllText((Join-Path $brokenCandidate.Directory 'Production-Watchdog.cjs'), 'corrupted candidate')
    Assert-Refused { & $updater -Action Recover } 'checksum mismatch'
    $fixtureScheduler.FailStart = $false
    & $updater -Action Restore
    Assert ((Get-Content -LiteralPath (Join-Path $installed 'Production-Watchdog.cjs') -Raw) -ceq '// candidate runner releaseRecoveryGate') 'Restore did not reinstall the prior runner.'
    Assert ((Test-Path -LiteralPath $pause) -and -not (Test-Path -LiteralPath $controlJournal)) 'Restore did not finish paused.'
    Write-Host 'PASS: Node PATH precedence, supervisor identity and PID reuse, console-host handling, corrupted files and journals, fail-closed resume, and updater Recover/Restore after scheduler startup failure.'
} finally {
    $env:WINDIR = $windows
    $env:LOCALAPPDATA = $localAppData
    $target = [IO.Path]::GetFullPath($tmp)
    $parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
    if ([IO.Path]::GetDirectoryName($target) -eq $parent -and [IO.Path]::GetFileName($target) -match '^nitefall-upgrade-test-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}
