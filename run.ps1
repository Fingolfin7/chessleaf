param([string]$Book = '', [int]$Page = 1, [int]$Port = 8766, [switch]$Lan, [switch]$Https, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Test-Path -LiteralPath '.venv\Scripts\python.exe')) {
    python -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw 'Python environment could not be created.' }
}
$requirementsHash = (Get-FileHash -LiteralPath 'requirements.txt' -Algorithm SHA256).Hash
$requirementsStamp = '.venv\chessleaf-requirements.sha256'
if (-not (Test-Path -LiteralPath $requirementsStamp) -or (Get-Content -Raw -LiteralPath $requirementsStamp).Trim() -ne $requirementsHash) {
    & '.\.venv\Scripts\python.exe' -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw 'Python dependencies could not be installed.' }
    Set-Content -LiteralPath $requirementsStamp -Value $requirementsHash
}
if (-not (Test-Path -LiteralPath 'node_modules')) {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'JavaScript dependencies could not be installed.' }
}
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Chessleaf could not be built.' }
$readerData = if ($env:CHESSLEAF_DATA_DIR) { $env:CHESSLEAF_DATA_DIR } else { Join-Path $PSScriptRoot '.chessleaf' }
$localConfig = Join-Path $readerData 'launcher.json'
if ($Book) {
    $env:CHESSLEAF_DEMO_BOOK = (Resolve-Path -LiteralPath $Book).Path
    $env:CHESSLEAF_DEMO_PAGE = [string][Math]::Max(0, $Page - 1)
    New-Item -ItemType Directory -Path (Split-Path $localConfig) -Force | Out-Null
    @{book=$env:CHESSLEAF_DEMO_BOOK; page=$env:CHESSLEAF_DEMO_PAGE} | ConvertTo-Json | Set-Content -LiteralPath $localConfig
} elseif (Test-Path -LiteralPath $localConfig) {
    $savedReaderConfig = Get-Content -Raw -LiteralPath $localConfig | ConvertFrom-Json
    $env:CHESSLEAF_DEMO_BOOK = $savedReaderConfig.book
    $env:CHESSLEAF_DEMO_PAGE = [string]$savedReaderConfig.page
}
$bindAddress = if ($Lan) { '0.0.0.0' } else { '127.0.0.1' }
$readerScheme = if ($Https) { 'https' } else { 'http' }
Write-Host "Chessleaf is opening at ${readerScheme}://localhost:$Port"
if ($Lan) { Write-Host 'Phone access is enabled. Open this computer''s Wi-Fi IP and port on the same network.' }
$browserJob = $null
if (-not $NoBrowser) {
    $browserJob = Start-Job -ArgumentList $Port, $readerScheme -ScriptBlock {
        param($readerPort, $readerScheme)
        for ($attempt = 0; $attempt -lt 60; $attempt++) {
            try {
                # TCP readiness also works before the local CA is trusted.
                $connection = New-Object System.Net.Sockets.TcpClient
                try { $connection.Connect('127.0.0.1', $readerPort) }
                finally { $connection.Dispose() }
                Start-Process "${readerScheme}://localhost:$readerPort"
                return
            } catch { Start-Sleep -Milliseconds 250 }
        }
    }
}
try {
    if ($Https) { & '.\.venv\Scripts\python.exe' -m server.tls --host $bindAddress --port $Port }
    else { & '.\.venv\Scripts\python.exe' -m uvicorn server.app:app --host $bindAddress --port $Port }
}
finally { if ($null -ne $browserJob) { Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue } }
