# Windows PowerShell 5.1. Only handles Nitefall's timestamped dump/checksum pairs.
function Get-NitefallRetentionPlan {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchiveDirectory,
        [datetime]$NowUtc = [DateTime]::UtcNow
    )
    $directory = Get-Item -LiteralPath $ArchiveDirectory -ErrorAction Stop
    if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Retention archive directory must be a real local folder.'
    }
    $cutoff = $NowUtc.ToUniversalTime().AddDays(-14)
    $valid = @()
    foreach ($file in Get-ChildItem -LiteralPath $directory.FullName -File -Filter 'nitefall-*.dump' -ErrorAction Stop) {
        if ($file.Name -cnotmatch '^nitefall-(\d{8}-\d{9}Z)\.dump$') { continue }
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -le 0) { continue }
        $stamp = $Matches[1]
        $date = [datetime]::MinValue
        $styles = [Globalization.DateTimeStyles]'AssumeUniversal,AdjustToUniversal'
        if (-not [datetime]::TryParseExact($stamp,"yyyyMMdd-HHmmssfff'Z'",[Globalization.CultureInfo]::InvariantCulture,$styles,[ref]$date)) { continue }
        $sidecar = "$($file.FullName).sha256"
        if (-not (Test-Path -LiteralPath $sidecar -PathType Leaf)) { continue }
        $side = Get-Item -LiteralPath $sidecar -ErrorAction Stop
        if (($side.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $side.Length -le 0 -or $side.Length -gt 512) { continue }
        $line = (Get-Content -LiteralPath $sidecar -Raw -ErrorAction Stop).Trim()
        if ($line -notmatch ('^([0-9a-fA-F]{64})  ' + [regex]::Escape($file.Name) + '$')) { continue }
        $expected = $Matches[1]
        $actual = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        if ($actual -ne $expected) { continue }
        $valid += [pscustomobject]@{
            Name = $file.Name
            DumpPath = $file.FullName
            ChecksumPath = $sidecar
            DateUtc = $date
            Expired = ($date -lt $cutoff -and $file.LastWriteTimeUtc -lt $cutoff -and $side.LastWriteTimeUtc -lt $cutoff)
        }
    }
    # Even when all copies are old, retain the two most recent verified pairs.
    $ordered = @($valid | Sort-Object DateUtc -Descending)
    for ($i=0; $i -lt $ordered.Count; $i++) {
        $item = $ordered[$i]
        [pscustomobject]@{
            Name = $item.Name
            DumpPath = $item.DumpPath
            ChecksumPath = $item.ChecksumPath
            DateUtc = $item.DateUtc
            Delete = ($i -ge 2 -and $item.Expired)
        }
    }
}
