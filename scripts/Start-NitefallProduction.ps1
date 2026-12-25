[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'Production-Common.ps1')
# Use a clean detached release checkout, never the active development branch.
& git -C $ProductionProject symbolic-ref -q HEAD 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) { throw 'Production must run from a separate detached release worktree, not a development branch.' }
& git -C $ProductionProject rev-parse --verify HEAD 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Production checkout is not a valid Git release.' }
if (@(& git -C $ProductionProject status --porcelain --untracked-files=normal).Count -ne 0) { throw 'Production release contains uncommitted files. Refusing to start.' }
$envFile = Join-Path $ProductionSecrets 'nitefall.env'
if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { throw 'Production secrets not found. Initialize the isolated cluster first.' }
foreach ($port in @(3100,3101,55432)) { Assert-ProductionPortFree $port }
$PgBin = Read-ProductionCluster
$ctl = Join-Path $PgBin 'pg_ctl.exe'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
if (-not (Test-Path -LiteralPath (Join-Path $ProductionProject 'node_modules\pg'))) { throw 'Run npm.cmd ci --omit=dev in the release checkout.' }
Clear-NitefallInheritedConfiguration
$env:NITEFALL_ENV = 'production'
$env:NODE_ENV = 'production'
& $ctl -D $ProductionData -l (Join-Path $ProductionRoot 'postgres.log') -w start
if ($LASTEXITCODE -ne 0) { throw 'Separate production PostgreSQL cluster could not start.' }
try {
    Write-Host 'Production preparation: http://localhost:3100 | Admin: http://127.0.0.1:3101'
    Write-Host 'Keep this window open. Press Ctrl+C to end the production test.'
    Push-Location $ProductionProject
    try {
        & $node "--env-file=$envFile" (Join-Path $ProductionProject 'server.js')
        if ($LASTEXITCODE -ne 0) { throw 'Production application exited with an error.' }
    } finally { Pop-Location }
} finally {
    & $ctl -D $ProductionData -m fast -w stop
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Production PostgreSQL did not stop. Use Stop-NitefallProductionDatabase.ps1 after the app exits.' }
}
