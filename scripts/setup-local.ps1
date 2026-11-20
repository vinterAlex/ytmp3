# Local development setup (Windows).
# Downloads yt-dlp and copies the ffmpeg/ffprobe binaries into bin/.

param([switch]$Update)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$ProgressPreference = 'SilentlyContinue'

if (-not (Test-Path 'node_modules')) {
    Write-Host 'Installing npm dependencies...'
    npm install --no-audit --no-fund
}

New-Item -ItemType Directory -Force -Path bin | Out-Null

if (-not (Test-Path 'bin/yt-dlp.exe') -or $Update) {
    Write-Host 'Downloading yt-dlp...'
    Invoke-WebRequest -Uri 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile 'bin/yt-dlp.exe'
}

$ffmpeg = (node -p "require('ffmpeg-static')").Trim()
$ffprobe = (node -p "require('ffprobe-static').path").Trim()
Copy-Item $ffmpeg 'bin/ffmpeg.exe' -Force
Copy-Item $ffprobe 'bin/ffprobe.exe' -Force

Write-Host ''
Write-Host 'Ready:'
& .\bin\yt-dlp.exe --version
& .\bin\ffmpeg.exe -version 2>&1 | Select-Object -First 1
Write-Host ''
Write-Host 'Start the converter with:  npm start'
