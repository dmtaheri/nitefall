[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'Production-Common.ps1')
foreach ($port in @(3100,3101)) { Assert-ProductionPortFree $port }
$PgBin = Read-ProductionCluster
$ctl = Join-Path $PgBin 'pg_ctl.exe'
& $ctl -D $ProductionData status
if ($LASTEXITCODE -eq 0) {
    & $ctl -D $ProductionData -m fast -w stop
    if ($LASTEXITCODE -ne 0) { throw 'Separate production PostgreSQL cluster did not stop.' }
} else { Write-Host 'Production PostgreSQL is not running.' }
