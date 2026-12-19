[CmdletBinding()]
param(
    [string]$StageDir = 'dist\MioWire',
    [string]$OutDir = 'release',
    [string]$AppVersion = '',
    [switch]$ExeOnly,
    [switch]$SkipInstaller,
    [switch]$SkipManifest,
    [switch]$RebuildDaemon,
    [string]$UpdaterKeyFile = '',
    [string]$ReleaseNotesFile = ''
)

$ErrorActionPreference = 'Stop'

function Set-DefaultEnv([string]$Name, [string]$Value) {
    $current = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ([string]::IsNullOrWhiteSpace($current)) {
        [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    }
}

function Resolve-PathFromRoot([string]$RepoRoot, [string]$PathValue) {
    if ([System.IO.Path]::IsPathRooted($PathValue)) {
        return $PathValue
    }
    return Join-Path $RepoRoot $PathValue
}

function Invoke-CargoBuildExe([string[]]$CargoArgs, [string]$ExpectedStem, [string]$FallbackPath) {
    $jsonLines = & cargo @CargoArgs --message-format=json-render-diagnostics
    if ($LASTEXITCODE -ne 0) {
        throw "cargo build failed with exit code $LASTEXITCODE"
    }
    $found = $null
    foreach ($line in $jsonLines) {
        if (-not $line -or $line[0] -ne '{') { continue }
        try {
            $msg = $line | ConvertFrom-Json
            if ($msg.reason -eq 'compiler-artifact' -and $msg.executable) {
                $exeLeaf = [System.IO.Path]::GetFileNameWithoutExtension([string]$msg.executable)
                if ($exeLeaf -eq $ExpectedStem -and (Test-Path -LiteralPath $msg.executable -PathType Leaf)) {
                    $found = [string]$msg.executable
                }
            }
        } catch {
            # Ignore non-JSON diagnostic lines rendered by cargo
        }
    }
    if ($found) { return $found }
    if ($FallbackPath -and (Test-Path -LiteralPath $FallbackPath -PathType Leaf)) {
        return $FallbackPath
    }
    throw "Built executable '$ExpectedStem' not found (fallback: $FallbackPath)"
}

function New-PngIcoFromPng([string]$PngPath, [string]$IcoPath) {
    Add-Type -AssemblyName System.Drawing
    $sizes = @(16, 32, 48, 256)
    $src = [System.Drawing.Image]::FromFile($PngPath)
    try {
        $pngBlobs = New-Object System.Collections.Generic.List[byte[]]
        foreach ($sz in $sizes) {
            $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            try {
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                try {
                    $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
                    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                    $g.DrawImage($src, 0, 0, $sz, $sz)
                } finally {
                    $g.Dispose()
                }
                $ms = New-Object System.IO.MemoryStream
                try {
                    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
                    $pngBlobs.Add($ms.ToArray())
                } finally {
                    $ms.Dispose()
                }
            } finally {
                $bmp.Dispose()
            }
        }

        $icoMs = New-Object System.IO.MemoryStream
        $bw = New-Object System.IO.BinaryWriter($icoMs)
        try {
            $bw.Write([uint16]0)
            $bw.Write([uint16]1)
            $bw.Write([uint16]$sizes.Count)

            $offset = 6 + (16 * $sizes.Count)
            for ($i = 0; $i -lt $sizes.Count; $i++) {
                $sz = $sizes[$i]
                $dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
                $blobLen = [uint32]$pngBlobs[$i].Length
                $bw.Write($dimByte)
                $bw.Write($dimByte)
                $bw.Write([byte]0)
                $bw.Write([byte]0)
                $bw.Write([uint16]1)
                $bw.Write([uint16]32)
                $bw.Write($blobLen)
                $bw.Write([uint32]$offset)
                $offset += [int]$blobLen
            }
            for ($i = 0; $i -lt $sizes.Count; $i++) {
                $bw.Write($pngBlobs[$i])
            }
            $bw.Flush()
            [System.IO.File]::WriteAllBytes($IcoPath, $icoMs.ToArray())
        } finally {
            $bw.Dispose()
            $icoMs.Dispose()
        }
    } finally {
        $src.Dispose()
    }
}

function Set-ExeIconResource([string]$ExePath, [string]$IcoPath) {
    if (-not ('MioWire.Win32Resource' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace MioWire {
    public static class Win32Resource {
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern IntPtr BeginUpdateResourceW(string pFileName, [MarshalAs(UnmanagedType.Bool)] bool bDeleteExistingResources);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EndUpdateResourceW(IntPtr hUpdate, [MarshalAs(UnmanagedType.Bool)] bool fDiscard);
    }
}
'@
    }

    $icoBytes = [System.IO.File]::ReadAllBytes($IcoPath)
    if ($icoBytes.Length -lt 6) {
        throw "Invalid ICO file at $IcoPath"
    }
    $count = [BitConverter]::ToUInt16($icoBytes, 4)
    if ($count -eq 0) {
        throw "ICO file contains zero entries: $IcoPath"
    }

    $grpMs = New-Object System.IO.MemoryStream
    $grpBw = New-Object System.IO.BinaryWriter($grpMs)
    $hUpdate = [MioWire.Win32Resource]::BeginUpdateResourceW($ExePath, $false)
    if ($hUpdate -eq [IntPtr]::Zero) {
        $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
        throw "BeginUpdateResourceW failed for $ExePath (Win32 error $err)"
    }
    $committed = $false
    try {
        $grpBw.Write([uint16]0)
        $grpBw.Write([uint16]1)
        $grpBw.Write([uint16]$count)

        for ($i = 0; $i -lt $count; $i++) {
            $entryOff = 6 + ($i * 16)
            $bytesInRes = [BitConverter]::ToUInt32($icoBytes, $entryOff + 8)
            $imgOffset = [BitConverter]::ToInt32($icoBytes, $entryOff + 12)
            $iconId = [uint16]($i + 1)

            $slice = New-Object byte[] $bytesInRes
            [Array]::Copy($icoBytes, $imgOffset, $slice, 0, [int]$bytesInRes)

            if (-not [MioWire.Win32Resource]::UpdateResourceW($hUpdate, [IntPtr]3, [IntPtr]$iconId, [uint16]1033, $slice, $bytesInRes)) {
                $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
                throw "UpdateResourceW(RT_ICON #$iconId) failed (Win32 error $err)"
            }

            $grpBw.Write($icoBytes, $entryOff, 12)
            $grpBw.Write($iconId)
        }
        $grpBw.Flush()
        $grpBytes = $grpMs.ToArray()
        if (-not [MioWire.Win32Resource]::UpdateResourceW($hUpdate, [IntPtr]14, [IntPtr]1, [uint16]1033, $grpBytes, [uint32]$grpBytes.Length)) {
            $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            throw "UpdateResourceW(RT_GROUP_ICON #1) failed (Win32 error $err)"
        }
        if (-not [MioWire.Win32Resource]::EndUpdateResourceW($hUpdate, $false)) {
            $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            throw "EndUpdateResourceW failed for $ExePath (Win32 error $err)"
        }
        $committed = $true
    } finally {
        if (-not $committed) {
            [void][MioWire.Win32Resource]::EndUpdateResourceW($hUpdate, $true)
        }
        $grpBw.Dispose()
        $grpMs.Dispose()
    }
}

function Resolve-Iscc {
    $cmd = Get-Command iscc -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
        'C:\Program Files\Inno Setup 6\ISCC.exe'
    )
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
    }
    foreach ($item in $candidates) {
        if (Test-Path -LiteralPath $item -PathType Leaf) {
            return $item
        }
    }
    throw 'Could not find Inno Setup compiler (ISCC.exe).'
}

function Resolve-7z {
    $cmd = Get-Command 7z -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidate = 'C:\Program Files\7-Zip\7z.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        return $candidate
    }
    return $null
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
Push-Location $repoRoot
try {
    $meta = Get-Content -Raw -Path (Join-Path $repoRoot 'nsh.json') | ConvertFrom-Json
    $appName = [string]$meta.name
    $effectiveVersion = if ($AppVersion -and $AppVersion.Trim()) {
        $AppVersion.Trim().TrimStart('v', 'V')
    } else {
        [string]$meta.version
    }
    if (-not $appName -or -not $effectiveVersion) {
        throw 'nsh.json is missing required name or version fields'
    }

    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        $rustup = Get-Command rustup -ErrorAction SilentlyContinue
        if ($rustup) {
            $cargoBin = Split-Path (& $rustup.Source which cargo)
            if ($cargoBin) { $env:PATH = "$cargoBin;$env:PATH" }
        }
    }

    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_OPT_LEVEL' 's'
    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_LTO' 'thin'
    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_CODEGEN_UNITS' '4'
    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_PANIC' 'abort'
    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_DEBUG' '0'
    Set-DefaultEnv 'CARGO_PROFILE_RUNNER_STRIP' 'symbols'

    $resolvedStageDir = Resolve-PathFromRoot -RepoRoot $repoRoot -PathValue $StageDir
    $resolvedOutDir = Resolve-PathFromRoot -RepoRoot $repoRoot -PathValue $OutDir
    $nshDir = Join-Path $resolvedStageDir 'nsh'
    $binDir = Join-Path $resolvedStageDir 'bin'
    $exeOutPath = Join-Path $resolvedStageDir "$appName.exe"

    $iscc = if (-not $ExeOnly -and -not $SkipInstaller) { Resolve-Iscc } else { $null }
    $sevenZip = if (-not $ExeOnly) { Resolve-7z } else { $null }

    $daemonSrc = Join-Path $repoRoot 'bin\miowire-daemon.exe'
    if ($RebuildDaemon -or -not (Test-Path -LiteralPath $daemonSrc -PathType Leaf)) {
        Write-Host 'Building elevated WinDivert daemon (release)...'
        $daemonManifest = Join-Path $repoRoot 'crates\miowire-daemon\Cargo.toml'
        $daemonFallback = Join-Path $repoRoot 'crates\miowire-daemon\target\release\miowire-daemon.exe'
        $builtDaemon = Invoke-CargoBuildExe `
            -CargoArgs @('build', '--release', '--manifest-path', $daemonManifest) `
            -ExpectedStem 'miowire-daemon' `
            -FallbackPath $daemonFallback
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $daemonSrc) | Out-Null
        Copy-Item -LiteralPath $builtDaemon -Destination $daemonSrc -Force
    }

    Write-Host "Packaging $appName v$effectiveVersion for Windows x64 (pruned features: js,editor,highlight,updater,net,webp)..."
    New-Item -ItemType Directory -Force -Path $resolvedStageDir | Out-Null
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $nshDir
    Remove-Item -Force -ErrorAction SilentlyContinue `
        $exeOutPath, `
        (Join-Path $resolvedStageDir 'dxcompiler.dll'), `
        (Join-Path $resolvedStageDir 'dxcompiler.LICENSE-*.txt')

    New-Item -ItemType Directory -Force -Path $nshDir | Out-Null
    & nsh build --release -o $nshDir
    if ($LASTEXITCODE -ne 0) {
        throw "nsh build failed with exit code $LASTEXITCODE"
    }
    Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $nshDir 'bundle.js'), (Join-Path $nshDir 'bundle.js.map')

    $nativeCargoText = Get-Content -Raw -Path (Join-Path $repoRoot 'ext\miowire-native\Cargo.toml')
    $nshVer = '0.10.1'
    if ($nativeCargoText -match 'nsh-core\s*=\s*"([^"]+)"') {
        $nshVer = $Matches[1].TrimStart('=')
    }

    $prunedRoot = Join-Path $repoRoot '.nsh\pruned-runner'
    $winRunnerDir = Join-Path $prunedRoot 'windows-app'
    $targetDir = Join-Path $repoRoot '.nsh\rust\target'
    New-Item -ItemType Directory -Force -Path $winRunnerDir | Out-Null

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $repoPathToml = ($repoRoot -replace '\\', '/')
    $rootCargo = @"
[workspace]
resolver = "3"
members = ["windows-app"]

[profile.runner]
inherits = "release"
opt-level = "s"
lto = "thin"
codegen-units = 4
panic = "abort"
debug = 0
strip = "symbols"

[profile.runner.build-override]
strip = "none"
"@
    $winCargo = @"
[package]
name = "miowire-windows-app"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "miowire-windows-app"
path = "main.rs"

[dependencies]
nsh-windows-app = { version = "=$nshVer", default-features = false, features = ["js", "editor", "highlight", "updater", "net", "webp"] }
nsh-core = { version = "=$nshVer" }
nsh-base = { version = "=$nshVer", default-features = false, features = ["editor", "highlight"] }
app_miowire_native = { package = "miowire-native", path = "$repoPathToml/ext/miowire-native" }

[target.'cfg(target_os = "windows")'.dependencies]
nsh-platform-windows = { version = "=$nshVer", default-features = false }
"@
    $winMain = @'
//! The Windows release runner with pruned `nsh/base` parts and `miowire-native`.

#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    #[cfg(target_os = "windows")]
    nsh_platform_windows::set_ui_sets(vec![
        nsh_base::registry_of([
            nsh_base::parts::core,
            nsh_base::parts::menu,
            nsh_base::parts::overlays,
            nsh_base::parts::select,
            nsh_base::parts::tree,
            nsh_base::parts::editor,
            nsh_base::parts::data_table,
            nsh_base::parts::resizable,
        ]),
        set_app_miowire_native(),
    ]);
    #[cfg(target_os = "windows")]
    nsh_platform_windows::set_components(app_components);
    nsh_windows_app::main()
}

#[cfg(target_os = "windows")]
fn set_app_miowire_native() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_miowire_native::*;
    __nsh_native_module()
}

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_module as __nsh_native_module;

#[cfg(target_os = "windows")]
fn app_components(__nsh_components: &nsh_platform_windows::Components) {
    {
        #[allow(unused_imports)]
        use app_miowire_native::*;
        __nsh_native_components_windows(__nsh_components);
    }
}

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_components as __nsh_native_components_windows;
'@
    [System.IO.File]::WriteAllText((Join-Path $prunedRoot 'Cargo.toml'), ($rootCargo -replace "`r`n", "`n"), $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $winRunnerDir 'Cargo.toml'), ($winCargo -replace "`r`n", "`n"), $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $winRunnerDir 'main.rs'), ($winMain -replace "`r`n", "`n"), $utf8NoBom)

    $manifest = Join-Path $winRunnerDir 'Cargo.toml'
    $builtExe = Invoke-CargoBuildExe `
        -CargoArgs @('build', '--manifest-path', $manifest, '--target-dir', $targetDir, '--profile', 'runner') `
        -ExpectedStem 'miowire-windows-app' `
        -FallbackPath (Join-Path $targetDir 'runner\miowire-windows-app.exe')
    Copy-Item -LiteralPath $builtExe -Destination $exeOutPath -Force

    $iconRel = if ($meta.icon) { [string]$meta.icon } else { 'assets/icon.png' }
    $iconPngPath = Join-Path $repoRoot $iconRel
    if (Test-Path -LiteralPath $iconPngPath -PathType Leaf) {
        $icoPath = Join-Path $nshDir 'icon.ico'
        New-PngIcoFromPng -PngPath $iconPngPath -IcoPath $icoPath
        Set-ExeIconResource -ExePath $exeOutPath -IcoPath $icoPath
    }

    $appJsonPath = Join-Path $nshDir 'app.json'
    $appJsonObj = [ordered]@{
        name           = $appName
        id             = [string]$meta.id
        version        = $effectiveVersion
        appearance     = [string]$meta.appearance
        singleInstance = [bool]$meta.singleInstance
    }
    if (Test-Path -LiteralPath $appJsonPath -PathType Leaf) {
        $existing = Get-Content -Raw -Path $appJsonPath | ConvertFrom-Json
        foreach ($prop in $existing.PSObject.Properties) {
            if (-not $appJsonObj.Contains($prop.Name)) {
                $appJsonObj[$prop.Name] = $prop.Value
            }
        }
    }
    $appJsonObj['version'] = $effectiveVersion
    [System.IO.File]::WriteAllText(
        $appJsonPath,
        ($appJsonObj | ConvertTo-Json -Depth 10 -Compress),
        $utf8NoBom
    )

    $assetsDir = Join-Path $nshDir 'assets'
    New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
    $updaterJson = Join-Path $assetsDir 'nsh-updater.json'
    if ($meta.updater) {
        $feedObj = [ordered]@{
            id        = [string]$meta.id
            version   = $effectiveVersion
            name      = $appName
            url       = [string]$meta.updater.url
            source    = [string]$meta.updater.source
            publicKey = [string]$meta.updater.publicKey
            build     = $meta.build
        }
        [System.IO.File]::WriteAllText(
            $updaterJson,
            ($feedObj | ConvertTo-Json -Depth 10 -Compress),
            $utf8NoBom
        )
    }

    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    foreach ($binFile in @('WinDivert.dll', 'WinDivert64.sys', 'miowire-daemon.exe')) {
        $src = Join-Path $repoRoot "bin\$binFile"
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
            throw "Missing required runtime binary: $src"
        }
        Copy-Item -LiteralPath $src -Destination (Join-Path $binDir $binFile) -Force
    }

    if (Test-Path -LiteralPath (Join-Path $resolvedStageDir 'dxcompiler.dll')) {
        throw 'Unexpected dxcompiler.dll present in pruned Windows output directory'
    }
    $rootExes = @(Get-ChildItem -File -Path $resolvedStageDir -Filter '*.exe' | Select-Object -ExpandProperty Name)
    if ($rootExes.Count -ne 1 -or $rootExes[0] -ne "$appName.exe") {
        throw "Expected only $appName.exe at bundle root, found: $($rootExes -join ', ')"
    }
    foreach ($req in @(
        (Join-Path $resolvedStageDir "$appName.exe"),
        (Join-Path $binDir 'miowire-daemon.exe'),
        (Join-Path $binDir 'WinDivert.dll'),
        (Join-Path $binDir 'WinDivert64.sys'),
        (Join-Path $nshDir 'bundle.nshc'),
        (Join-Path $nshDir 'app.json'),
        (Join-Path $nshDir 'capabilities.json'),
        (Join-Path $nshDir 'icon.ico'),
        (Join-Path $nshDir 'assets\nsh-updater.json')
    )) {
        if (-not (Test-Path -LiteralPath $req -PathType Leaf)) {
            throw "Missing required runtime asset: $req"
        }
    }
    $sig = (Get-AuthenticodeSignature (Join-Path $binDir 'WinDivert64.sys')).Status
    if ($sig -ne 'Valid') {
        throw "Unexpected WinDivert64.sys signature status: $sig"
    }

    $exeSize = (Get-Item -LiteralPath $exeOutPath).Length
    $totalSize = (Get-ChildItem -Recurse -File -Path $resolvedStageDir | Measure-Object -Property Length -Sum).Sum
    $stopwatch.Stop()
    Write-Host ("Built pruned {0}.exe in {1:N1}s | EXE: {2:N0} bytes ({3:N2} MB) | Total stage: {4:N0} bytes ({5:N2} MB)" -f `
        $appName, $stopwatch.Elapsed.TotalSeconds, $exeSize, ($exeSize / 1MB), $totalSize, ($totalSize / 1MB))

    if ($ExeOnly) {
        Get-Item -LiteralPath $exeOutPath | Select-Object FullName, Length, LastWriteTime | Format-List
        return
    }

    New-Item -ItemType Directory -Force -Path $resolvedOutDir | Out-Null
    $zipPath = Join-Path $resolvedOutDir "$appName-$effectiveVersion-windows-x86_64.zip"
    $setupExePath = Join-Path $resolvedOutDir "$appName-$effectiveVersion-windows-x64-setup.exe"
    Remove-Item -LiteralPath $zipPath, $setupExePath -Force -ErrorAction SilentlyContinue

    if ($sevenZip) {
        & $sevenZip a -tzip -mx=5 -mmt=on $zipPath $resolvedStageDir | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "7z failed with exit code $LASTEXITCODE"
        }
    } else {
        Compress-Archive -Path $resolvedStageDir -DestinationPath $zipPath -CompressionLevel Optimal -Force
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $entries = $zip.Entries | ForEach-Object { $_.FullName -replace '\\', '/' }
        foreach ($required in @(
            "$appName/$appName.exe",
            "$appName/bin/miowire-daemon.exe",
            "$appName/bin/WinDivert.dll",
            "$appName/bin/WinDivert64.sys",
            "$appName/nsh/bundle.nshc",
            "$appName/nsh/app.json",
            "$appName/nsh/capabilities.json",
            "$appName/nsh/assets/nsh-updater.json"
        )) {
            if ($entries -notcontains $required) {
                throw "Portable archive $zipPath is missing expected entry: $required"
            }
        }
    } finally {
        $zip.Dispose()
    }

    $hashTargets = @(Get-Item -LiteralPath $zipPath)
    if (-not $SkipInstaller) {
        Write-Host 'Building x64 Inno Setup installer...'
        & $iscc '/Qp' "/DAppVersion=$effectiveVersion" "/DSourceDir=$resolvedStageDir" "/DOutputDir=$resolvedOutDir" (Join-Path $repoRoot 'installer\MioWire.iss')
        if ($LASTEXITCODE -ne 0) {
            throw "ISCC.exe failed with exit code $LASTEXITCODE"
        }
        $hashTargets = @(Get-Item -LiteralPath $setupExePath) + $hashTargets
    }

    $hashTargets | ForEach-Object {
        $hash = (Get-FileHash -Algorithm SHA256 -Path $_.FullName).Hash.ToLowerInvariant()
        "$hash  $($_.Name)"
    } | Out-File -FilePath (Join-Path $resolvedOutDir 'SHA256SUMS.txt') -Encoding utf8

    if (-not $SkipManifest) {
        $manifestArgs = @('update-manifest', $zipPath, '--entry', '.', '-o', $resolvedOutDir)
        if ($UpdaterKeyFile) {
            $manifestArgs += @('--key', $UpdaterKeyFile)
        }
        if ($ReleaseNotesFile) {
            $manifestArgs += @('--notes', $ReleaseNotesFile)
        }
        Write-Host 'Generating NSH updater manifest...'
        & nsh @manifestArgs
        if ($LASTEXITCODE -ne 0) {
            throw "nsh update-manifest failed with exit code $LASTEXITCODE"
        }
    }

    Write-Host 'Windows x64 release artifacts created:'
    Get-ChildItem -LiteralPath $resolvedOutDir | Select-Object Name, Length
} finally {
    Pop-Location
}
