# Helpers for the explicit, manually managed production-preparation environment.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This helper requires Windows.' }
$ProductionRoot = Join-Path $env:LOCALAPPDATA 'Nitefall-Production'
$ProductionData = Join-Path $ProductionRoot 'PostgreSQL\data'
$ProductionSecrets = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Nitefall-Secrets\production'
$ProductionConfig = Join-Path $ProductionRoot 'cluster.json'
$ProductionProject = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
function Get-ProductionPgBin([string]$PgBin = '') {
    if (-not $PgBin) {
        $pgRoot = Join-Path $env:ProgramFiles 'PostgreSQL'
        if (Test-Path -LiteralPath $pgRoot) {
            $candidate = Get-ChildItem -LiteralPath $pgRoot -Directory |
                Where-Object { $_.Name -match '^(16|17|18|19)(\.\d+)*$' -and (Test-Path (Join-Path $_.FullName 'bin\initdb.exe')) -and (Test-Path (Join-Path $_.FullName 'bin\pg_ctl.exe')) } |
                Sort-Object { [version]($_.Name + $(if ($_.Name -notmatch '\.') { '.0' })) } -Descending | Select-Object -First 1
            if ($candidate) { $PgBin = Join-Path $candidate.FullName 'bin' }
        }
    }
    if (-not $PgBin) { throw 'PostgreSQL 16-19 tools not found; supply -PgBin with the installed bin folder.' }
    $resolved = (Resolve-Path -LiteralPath $PgBin).Path
    foreach ($name in @('initdb.exe','pg_ctl.exe','postgres.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $resolved $name) -PathType Leaf)) { throw "Missing PostgreSQL tool: $name" }
    }
    return $resolved
}
function New-PrivateDirectory([string]$Directory) {
    New-Item -ItemType Directory -Path $Directory -Force | Out-Null
    if ((Get-Item -LiteralPath $Directory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Private directory must not be redirected.' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($identity in @($sid,$system)) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]'FullControl',[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Directory -AclObject $acl
}
function Assert-ProductionPortFree([int]$Port) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "Port $Port is already in use. No process was stopped." }
}
function Read-ProductionCluster {
    if (-not (Test-Path -LiteralPath $ProductionConfig -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $ProductionData 'PG_VERSION') -PathType Leaf)) { throw 'Production preparation cluster is not initialized.' }
    $cfg = Get-Content -LiteralPath $ProductionConfig -Raw | ConvertFrom-Json
    return Get-ProductionPgBin -PgBin $cfg.PgBin
}
function Clear-NitefallInheritedConfiguration {
    # Called in a new powershell.exe process, not the user's interactive shell.
    Get-ChildItem Env: | Where-Object { $_.Name -match '^(PG|NITEFALL_|NODE_ENV$|NODE_OPTIONS$|DATABASE_URL$)' } |
        ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) -ErrorAction SilentlyContinue }
}
