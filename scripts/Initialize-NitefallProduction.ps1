[CmdletBinding()]
param([string]$PgBin = '')
. (Join-Path $PSScriptRoot 'Production-Common.ps1')
$PgBin = Get-ProductionPgBin -PgBin $PgBin
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
Assert-ProductionPortFree 55432
if ((Test-Path -LiteralPath $ProductionData) -or (Test-Path -LiteralPath $ProductionSecrets) -or (Test-Path -LiteralPath $ProductionConfig)) {
    throw 'Production preparation already exists or a prior setup is incomplete. Nothing will be overwritten.'
}
New-PrivateDirectory $ProductionRoot
New-PrivateDirectory (Join-Path $ProductionRoot 'PostgreSQL')
New-PrivateDirectory $ProductionSecrets
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$pw = [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
$pwFile = Join-Path $ProductionSecrets 'initial-password.tmp'
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($pwFile,$pw + [Environment]::NewLine,$utf8)
[IO.File]::WriteAllText((Join-Path $ProductionSecrets 'postgres-admin.env'),"PGHOST=127.0.0.1`nPGPORT=55432`nPGDATABASE=postgres`nPGUSER=postgres`nPGPASSWORD=$pw`n",$utf8)
$ctl = Join-Path $PgBin 'pg_ctl.exe'
$started = $false
try {
    & (Join-Path $PgBin 'initdb.exe') -D $ProductionData -U postgres --auth=scram-sha-256 --encoding=UTF8 --locale=C "--pwfile=$pwFile"
    if ($LASTEXITCODE -ne 0) { throw 'initdb failed. Existing development PostgreSQL was not touched.' }
    Add-Content -LiteralPath (Join-Path $ProductionData 'postgresql.conf') -Encoding ASCII -Value @"

# Nitefall isolated production preparation (local only)
listen_addresses = '127.0.0.1'
port = 55432
timezone = 'UTC'
max_connections = 25
shared_buffers = '64MB'
"@
    @{ PgBin = $PgBin } | ConvertTo-Json | Set-Content -LiteralPath $ProductionConfig -Encoding UTF8
    & $ctl -D $ProductionData -l (Join-Path $ProductionRoot 'postgres.log') -w start
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the separate production PostgreSQL cluster.' }
    $started = $true
    Clear-NitefallInheritedConfiguration
    $env:NITEFALL_PROVISION_MODE = 'new-local-cluster'
    $env:NITEFALL_PROVISION_PASSWORD = $pw
    $env:NITEFALL_PROVISION_DIRECTORY = $ProductionSecrets
    & $node (Join-Path $PSScriptRoot 'Provision-NitefallProduction.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Fresh database provisioning failed; keep the files and inspect the error. Do not rerun or delete anything blindly.' }
    Write-Host 'Production database created successfully. Development data and scheduled tasks are unchanged.'
    Write-Host "Separate secrets: $ProductionSecrets"
} finally {
    if (Test-Path -LiteralPath $pwFile) { Remove-Item -LiteralPath $pwFile -Force }
    Remove-Item Env:NITEFALL_PROVISION_PASSWORD,Env:NITEFALL_PROVISION_DIRECTORY,Env:NITEFALL_PROVISION_MODE -ErrorAction SilentlyContinue
    $pw = $null
    if ($started) {
        & $ctl -D $ProductionData -m fast -w stop
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Production PostgreSQL did not stop. Inspect the separate cluster; do not stop development.' }
    }
}
