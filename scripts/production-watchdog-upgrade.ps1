function Get-WatchdogUpgradeFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unsafe watchdog upgrade file.'
    }
    return $item
}

function Read-WatchdogUpgradeJson([string]$Path, [int]$Limit, [string]$Failure) {
    try {
        $file = Get-WatchdogUpgradeFile $Path
        if ($file.Length -lt 1 -or $file.Length -gt $Limit) { throw 'Invalid file size.' }
        $raw = Get-Content -LiteralPath $file.FullName -Raw -ErrorAction Stop
        return @{Raw=$raw; Value=($raw | ConvertFrom-Json -ErrorAction Stop)}
    } catch { throw $Failure }
}

function Read-WatchdogStartupDiagnostic([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $value = (Read-WatchdogUpgradeJson $Path 4096 'Invalid watchdog startup diagnostic.').Value
        if ($value.stage -is [string] -and $value.code -is [string] -and $value.time -and
            $value.stage -cmatch '^(runner-path|load-runner|watchdog-config|windows-boot-identity|recovery-gate|stale-lock-recovery|supervisor-lock|supervisor-state|supervision)$' -and
            $value.code -cmatch '^(failed|EACCES|EPERM|ENOENT|EEXIST|EBUSY|ENOSPC|MODULE_NOT_FOUND|backup-operation|lock-too-recent|lock-owner-uncertain|production-listeners|production-database|production-processes|lock-changed)$') {
            return @{Stage=$value.stage; Code=$value.code; Time=[datetimeoffset]$value.time}
        }
    } catch { return $null }
}

function Enter-WatchdogUpgrade([string]$Root) {
    $folder = Get-Item -LiteralPath $Root -Force -ErrorAction Stop
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unsafe watchdog upgrade directory.'
    }
    $path = Join-Path $Root 'upgrade-operation.lock'
    if (Test-Path -LiteralPath $path) { $null = Get-WatchdogUpgradeFile $path }
    return [IO.File]::Open($path, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
}

function Get-WatchdogTaskIdentity($Task, [string]$Runner) {
    $actions = @($Task.Actions)
    $launcher = Join-Path $Runner 'Launch-NitefallProductionWatchdog.js'
    $entry = Join-Path $Runner 'Production-Watchdog.cjs'
    $wscript = Join-Path $env:WINDIR 'System32/wscript.exe'
    if ($actions.Count -ne 1 -or $actions[0].Execute -ine $wscript.Replace('/','\') -or
        $actions[0].WorkingDirectory -ine $Runner -or
        $actions[0].Arguments -notmatch '^//B //NoLogo "([^"]+)" "([^"]+)" "([^"]+)"$' -or
        $Matches[1] -ine $launcher -or $Matches[3] -ine $entry -or
        -not [IO.Path]::IsPathRooted($Matches[2]) -or [IO.Path]::GetFullPath($Matches[2]) -ine $Matches[2] -or
        [IO.Path]::GetFileName($Matches[2]) -ine 'node.exe') {
        throw 'Scheduled watchdog action does not match the installed launcher.'
    }
    $node = $Matches[2]
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $user = $Task.Principal.UserId
    if ($user -ne $sid) {
        $user = ([Security.Principal.NTAccount]$user).Translate([Security.Principal.SecurityIdentifier]).Value
        if ($user -ne $sid) { throw 'Run the upgrade as the installed task account.' }
    }
    return @{Node=$node; Entry=$entry; Sid=$sid}
}

function Test-WatchdogProcessIdentity($Process, $Identity, [datetimeoffset]$LockTime, [string]$OwnerSid) {
    if ($Process.Name -ine 'node.exe' -or $Process.ExecutablePath -ine $Identity.Node -or
        $OwnerSid -ne $Identity.Sid -or -not $Process.CreationDate) { return $false }
    $created = [datetimeoffset]$Process.CreationDate
    if ($created -gt $LockTime -or ($LockTime - $created).TotalSeconds -gt 120) { return $false }
    $node = [regex]::Escape($Identity.Node)
    $command = '^(?:"' + $node + '"|' + $node + ')\s+"' + [regex]::Escape($Identity.Entry) + '"\s*$'
    return $Process.CommandLine -match $command
}

function Test-WatchdogChildIsConsoleHost($Child, [string]$WindowsDirectory) {
    $console = Join-Path (Join-Path $WindowsDirectory 'System32') 'conhost.exe'
    return $Child.Name -ieq 'conhost.exe' -and $Child.ExecutablePath -ieq $console
}

function Read-WatchdogSupervisorLock([string]$LockPath) {
    if (-not (Test-Path -LiteralPath $LockPath)) { return $null }
    $record = Read-WatchdogUpgradeJson $LockPath 4096 'Invalid supervisor lock.'
    $lock = $record.Value
    if (($lock.pid -isnot [int] -and $lock.pid -isnot [long]) -or $lock.pid -lt 1 -or $lock.pid -gt [int]::MaxValue -or
        ($lock.time -isnot [string] -and $lock.time -isnot [datetime])) { throw 'Invalid supervisor lock.' }
    try { $time = [datetimeoffset]$lock.time } catch { throw 'Invalid supervisor lock.' }
    if ($time -gt [datetimeoffset]::UtcNow) { throw 'Invalid supervisor lock.' }
    return @{Pid=$lock.pid; Time=$time; Raw=$record.Raw}
}

function Get-VerifiedWatchdogProcess($Lock, $Identity) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($Lock.Pid)" -ErrorAction Stop
    if (-not $process) { return $null }
    $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
    if ($owner.ReturnValue -ne 0 -or -not (Test-WatchdogProcessIdentity $process $Identity $Lock.Time $owner.Sid)) {
        throw 'Locked PID is active but does not match the installed watchdog identity.'
    }
    return $process
}

function Stop-DetachedWatchdog([string]$LockPath, $Identity, [scriptblock]$AssertOffline) {
    $lock = Read-WatchdogSupervisorLock $LockPath
    if (-not $lock) { return }
    $process = Get-VerifiedWatchdogProcess $lock $Identity
    if (-not $process) { return }
    $handle = Get-Process -Id $lock.Pid -ErrorAction Stop
    try {
        # Retain a process handle across validation and termination to pin the PID.
        $null = $handle.Handle
        if ($handle.HasExited) { return }
        & $AssertOffline
        $pinned = Get-VerifiedWatchdogProcess $lock $Identity
        if (-not $pinned -or $pinned.CreationDate -ne $process.CreationDate -or
            [Math]::Abs(($handle.StartTime.ToUniversalTime() - ([datetimeoffset]$pinned.CreationDate).UtcDateTime).TotalSeconds) -gt 1) {
            throw 'Supervisor process identity changed.'
        }
        $unexpected = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($lock.Pid)" -ErrorAction Stop |
            Where-Object { -not (Test-WatchdogChildIsConsoleHost $_ $env:WINDIR) })
        if ($unexpected.Count) { throw 'Verified supervisor still has a non-console child. Stop refused.' }
        if ((Read-WatchdogSupervisorLock $LockPath).Raw -cne $lock.Raw) { throw 'Supervisor lock changed before stop.' }
        if (-not $handle.HasExited) {
            $handle.Kill()
            if (-not $handle.WaitForExit(10000)) { throw 'Verified supervisor did not exit.' }
            Write-Host 'Stopped the verified detached watchdog supervisor.'
        }
    } finally { $handle.Dispose() }
}

function New-WatchdogUpgrade([string]$Root, [string]$Runner, [string]$Source, [string[]]$Files) {
    $id = [guid]::NewGuid().ToString('N')
    $backup = New-Item -ItemType Directory -Path (Join-Path $Root "RunnerBackup-$id")
    $candidate = New-Item -ItemType Directory -Path (Join-Path $backup.FullName 'Candidate')
    $manifest = @{version=1; id=$id; backup=@{}; candidate=@{}}
    foreach ($name in $Files) {
        foreach ($set in @(@{Key='backup'; Source=$Runner; Destination=$backup.FullName}, @{Key='candidate'; Source=$Source; Destination=$candidate.FullName})) {
            $from = Get-WatchdogUpgradeFile (Join-Path $set.Source $name)
            $to = Join-Path $set.Destination $name
            Copy-Item -LiteralPath $from.FullName -Destination $to -ErrorAction Stop
            $hash = (Get-FileHash -LiteralPath $to -ErrorAction Stop).Hash
            if ($hash -ne (Get-FileHash -LiteralPath $from.FullName -ErrorAction Stop).Hash) { throw 'Upgrade snapshot changed while copying.' }
            $manifest[$set.Key][$name] = $hash
        }
    }
    $temp = Join-Path $Root "upgrade-$id.tmp"
    [IO.File]::WriteAllText($temp, ($manifest | ConvertTo-Json -Depth 4))
    [IO.File]::Move($temp, (Join-Path $Root 'upgrade.json'))
    return $backup.FullName
}

function Get-WatchdogUpgradeSnapshot([string]$Root, [string]$Set, [string[]]$Files) {
    $manifest = (Read-WatchdogUpgradeJson (Join-Path $Root 'upgrade.json') 65536 'Invalid watchdog upgrade journal.').Value
    if ($manifest.version -ne 1 -or $manifest.id -isnot [string] -or $manifest.id -cnotmatch '^[a-f0-9]{32}$') {
        throw 'Invalid watchdog upgrade journal.'
    }
    $backup = Join-Path $Root ('RunnerBackup-' + $manifest.id)
    $directory = $backup
    if ($Set -eq 'candidate') { $directory = Join-Path $backup 'Candidate' }
    foreach ($p in @($backup,$directory)) {
        $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe upgrade snapshot directory.' }
    }
    $hashes = $manifest.$Set
    foreach ($name in $Files) {
        $item = Get-WatchdogUpgradeFile (Join-Path $directory $name)
        $expected = $hashes.PSObject.Properties[$name].Value
        if ($expected -notmatch '^[a-fA-F0-9]{64}$' -or
            (Get-FileHash -LiteralPath $item.FullName -ErrorAction Stop).Hash -ne $expected) { throw 'Upgrade snapshot checksum mismatch.' }
    }
    return @{Directory=$directory; Backup=$backup; Hashes=$hashes}
}

function Install-WatchdogUpgradeSnapshot($Snapshot, [string]$Runner, [string[]]$Files) {
    foreach ($name in $Files) {
        $destination = Join-Path $Runner $name
        $source = Get-WatchdogUpgradeFile (Join-Path $Snapshot.Directory $name)
        $expected = $Snapshot.Hashes.PSObject.Properties[$name].Value
        $temp = Join-Path $Runner ('.upgrade-' + [guid]::NewGuid().ToString('N') + '.tmp')
        try {
            [IO.File]::Copy($source.FullName, $temp, $false)
            if ((Get-FileHash -LiteralPath $temp -ErrorAction Stop).Hash -ne $expected) { throw 'Upgrade snapshot changed before installation.' }
            if (Test-Path -LiteralPath $destination) {
                $null = Get-WatchdogUpgradeFile $destination
                [IO.File]::Replace($temp, $destination, [NullString]::Value)
            } else {
                [IO.File]::Move($temp, $destination)
            }
        } finally {
            if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -ErrorAction Stop }
        }
    }
    foreach ($name in $Files) {
        $expected = $Snapshot.Hashes.PSObject.Properties[$name].Value
        if ((Get-FileHash -LiteralPath (Join-Path $Runner $name) -ErrorAction Stop).Hash -ne $expected) {
            throw 'Installed runner checksum mismatch.'
        }
    }
}
