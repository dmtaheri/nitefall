param([Parameter(Mandatory=$true)][string]$Node,[ValidateSet('monitor','audit')][string]$Mode)
$ErrorActionPreference = 'Stop'
try {
    $root = Join-Path $env:LOCALAPPDATA 'Nitefall-Production\Alerts'
    $runner = Join-Path $root 'Runner'
    if ($PSScriptRoot -ne $runner) { throw 'Use installed runner.' }
    Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH,Env:NITEFALL_ALERT_WEBHOOK -ErrorAction SilentlyContinue
    if ($Mode -eq 'monitor') {
        $secret = Join-Path $root 'webhook.dpapi'
        if (Test-Path -LiteralPath $secret -PathType Leaf) {
            if ((Get-Item -LiteralPath $secret).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid secret file.' }
            $secure = (Get-Content -LiteralPath $secret -Raw).Trim() | ConvertTo-SecureString
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
            try { $env:NITEFALL_ALERT_WEBHOOK = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
            finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
        }
    }
    & $Node (Join-Path $runner 'Production-Alerts.cjs') $Mode
    exit $LASTEXITCODE
} catch {
    Write-Error 'Production alert task could not run.' -ErrorAction Continue
    exit 1
} finally {
    Remove-Item Env:NITEFALL_ALERT_WEBHOOK -ErrorAction SilentlyContinue
}
