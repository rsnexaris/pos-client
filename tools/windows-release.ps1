# Run from a Windows checkout or extracted Windows build source.
[CmdletBinding()]
param(
    [switch] $Installer,
    [string] $InnoCompiler,
    [string] $RuntimeDirectory
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Invoke-FlutterBuildStep {
    & flutter @args
    if ($LASTEXITCODE -ne 0) { throw "Flutter step failed ($args)" }
}

function Find-InnoCompiler {
    if ($InnoCompiler) { return (Get-Item -LiteralPath $InnoCompiler).FullName }
    $command = Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, "$env:LOCALAPPDATA\Programs")) {
        foreach ($major in 6, 7) {
            $path = "$base\Inno Setup $major\ISCC.exe"
            if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
        }
    }
    throw "Install Inno Setup 6.3+ on this build PC: winget install --id JRSoftware.InnoSetup -e"
}

function Find-ReleaseRuntime([string] $BuildDir, [string] $Architecture) {
    if ($RuntimeDirectory) { return (Get-Item -LiteralPath $RuntimeDirectory).FullName }

    # Use the VS instance selected by Flutter, including custom install paths.
    $instances = @()
    $cache = Join-Path $BuildDir "CMakeCache.txt"
    if (Test-Path -LiteralPath $cache) {
        foreach ($line in Get-Content -LiteralPath $cache) {
            if ($line -match '^CMAKE_GENERATOR_INSTANCE:[^=]+=([^,]+)') { $instances += $Matches[1] }
        }
    }
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path -LiteralPath $vswhere) {
        $instances += @(& $vswhere -products '*' -property installationPath)
    }
    foreach ($instance in $instances) {
        $redist = Join-Path $instance 'VC\Redist\MSVC'
        if (!(Test-Path -LiteralPath $redist)) { continue }
        $versions = Get-ChildItem -LiteralPath $redist -Directory |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+(\.\d+)?$' } |
            Sort-Object { [version]$_.Name } -Descending
        foreach ($version in $versions) {
            $archDir = Join-Path $version.FullName $Architecture
            if (!(Test-Path -LiteralPath $archDir)) { continue }
            $crt = Get-ChildItem -LiteralPath $archDir -Directory |
                Where-Object { $_.Name -match '^Microsoft\.VC14\d\.CRT$' } |
                Select-Object -First 1
            if ($crt) { return $crt.FullName }
        }
    }
    throw "Missing $Architecture release CRT. Install the Visual Studio C++ redistributable files or supply -RuntimeDirectory pointing to Microsoft.VC14x.CRT."
}

function New-PosInstaller([string] $Compiler, [string] $Release, [string] $Architecture, [string] $Destination) {
    $buildDir = (Get-Item -LiteralPath $Release).Parent.Parent.FullName
    $crt = Find-ReleaseRuntime $buildDir $Architecture
    foreach ($dll in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
        if (!(Test-Path -LiteralPath (Join-Path $crt $dll) -PathType Leaf)) {
            throw "Missing $dll in $crt"
        }
    }
    $spec = Get-Content -LiteralPath (Join-Path $root 'app\pubspec.yaml') -Raw
    if ($spec -notmatch '(?m)^version:\s*(\d+\.\d+\.\d+)\+(\d+)\s*$') {
        throw 'Expected app version major.minor.patch+build in pubspec.yaml.'
    }
    $version = $Matches[1]
    $fileVersion = "$version.$($Matches[2])"
    $platform = if ($Architecture -eq 'x64') { 'x64compatible' } else { 'arm64' }
    $name = "Restaurant-POS-$fileVersion-Windows-$Architecture-Setup"
    $work = Join-Path $Destination ([guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        $arguments = @(
            "/O$work", "/DSetupName=$name", "/DPlatform=$platform",
            "/DAppVersion=$version", "/DFileVersion=$fileVersion",
            "/DReleaseDir=$Release", "/DCrtDir=$crt",
            (Join-Path $PSScriptRoot 'windows-installer.iss')
        )
        & $Compiler @arguments
        if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed ($LASTEXITCODE)." }
        $setup = Join-Path $work "$name.exe"
        if ((Get-Item -LiteralPath $setup).Length -lt (Get-Item -LiteralPath "$Release\restaurant_pos.exe").Length) {
            throw "Unexpectedly small installer."
        }
        $output = Join-Path $Destination "$name.exe"
        Move-Item -LiteralPath $setup -Destination $output -Force
        Write-Host "Installer: $output"
        Get-FileHash -Algorithm SHA256 -LiteralPath $output
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}

if ($env:OS -ne 'Windows_NT') { throw 'Build on Windows with Flutter and Visual Studio.' }
if ($Installer) { $compiler = Find-InnoCompiler }
Push-Location -LiteralPath (Join-Path $root 'app')
try {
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
        if (!(Test-Path -LiteralPath (Join-Path $release $item))) { throw "Missing Windows runtime component $item" }
    }
    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null
    if ($Installer) {
        New-PosInstaller $compiler $release $arch $dist
    } else {
        $zip = Join-Path $dist "Restaurant-POS-Windows-$arch.zip"
        Compress-Archive -Path "$release/*" -DestinationPath $zip -Force
        Get-FileHash -Algorithm SHA256 -Path $zip
    }
} finally {
    Pop-Location
}
