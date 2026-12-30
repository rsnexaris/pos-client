# Run from a Windows checkout or a Windows VM with Flutter and Visual Studio.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $root "app")

function Invoke-FlutterBuildStep {
    & flutter @args
    if ($LASTEXITCODE -ne 0) { throw "Flutter step failed ($args)" }
}

Invoke-FlutterBuildStep config --enable-windows-desktop
Invoke-FlutterBuildStep pub get --enforce-lockfile
Invoke-FlutterBuildStep test --no-pub
Invoke-FlutterBuildStep build windows --release --no-pub --dart-define=KIOSK=false

$outputs = @(Get-ChildItem -Path "build/windows/*/runner/Release/restaurant_pos.exe" -File)
if ($outputs.Count -ne 1) { throw "Expected one Windows build. Run flutter clean and try again." }
$release = $outputs[0].Directory.FullName
$arch = $outputs[0].Directory.Parent.Parent.Name
if ($arch -notin @("x64", "arm64")) { throw "Unknown Windows architecture $arch" }
foreach ($item in @("restaurant_pos.exe", "flutter_windows.dll", "data/icudtl.dat", "data/app.so", "data/flutter_assets")) {
    if (!(Test-Path (Join-Path $release $item))) { throw "Missing Windows runtime component $item" }
}
$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$zip = Join-Path $dist "Restaurant-POS-Windows-$arch.zip"
Compress-Archive -Path "$release/*" -DestinationPath $zip -Force
Get-FileHash -Algorithm SHA256 -Path $zip
