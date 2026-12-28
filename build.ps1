# Build script to sync shared files and generate ZIP packages for both Chrome and Firefox
$manifest = Get-Content -Path "manifest.json" -Raw | ConvertFrom-Json
$version = $manifest.version

$chromeManifest = Get-Content -Path "chrome\manifest.json" -Raw | ConvertFrom-Json
$firefoxManifest = Get-Content -Path "firefox\manifest.json" -Raw | ConvertFrom-Json
if ($chromeManifest.version -ne $version -or $firefoxManifest.version -ne $version) {
    Write-Error "Version mismatch! manifest.json ($version), chrome\manifest.json ($($chromeManifest.version)), firefox\manifest.json ($($firefoxManifest.version))"
    exit 1
}

Write-Host "Building UIU UCAM Evaluation Automator v$version..." -ForegroundColor Cyan
Write-Host "Syncing shared extension files to src/, chrome/, and firefox/..." -ForegroundColor Cyan

$sharedFiles = @("background.js", "content.js", "popup.js", "popup.html", "popup.css", "icon16.png", "icon48.png", "icon128.png")
foreach ($file in $sharedFiles) {
    Copy-Item -Path $file -Destination "chrome\$file" -Force
    Copy-Item -Path $file -Destination "firefox\$file" -Force
}
Copy-Item -Path "background.js", "content.js", "popup.js" -Destination "src\" -Force

Write-Host "Packaging Chrome & Firefox Extension archives (v$version)..." -ForegroundColor Cyan

$chromeZip = "UIU-UCAM-Evaluation-Automator-Chrome-v$version.zip"
$genericZip = "UIU-UCAM-Evaluation-Automator-v$version.zip"
$firefoxZip = "UIU-UCAM-Evaluation-Automator-Firefox-v$version.zip"

# Package Chrome Extension
Compress-Archive -Path "chrome\*" -DestinationPath $chromeZip -Force
Compress-Archive -Path "chrome\*" -DestinationPath $genericZip -Force
Write-Host "[OK] Created Chrome package: $chromeZip" -ForegroundColor Green

# Package Firefox Add-on
Compress-Archive -Path "firefox\*" -DestinationPath $firefoxZip -Force
Write-Host "[OK] Created Firefox package: $firefoxZip" -ForegroundColor Green

# Archive packages into version/ directory
if (-not (Test-Path "version")) {
    New-Item -ItemType Directory -Path "version" | Out-Null
}
Copy-Item -Path $chromeZip, $genericZip, $firefoxZip -Destination "version\" -Force

# Validate Firefox Add-on with addons-linter
Write-Host "Validating Firefox package with addons-linter..." -ForegroundColor Yellow
npx --yes addons-linter $firefoxZip

