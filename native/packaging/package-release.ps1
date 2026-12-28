param(
    [string]$Version = '1.0.0',
    [string]$BuildDir = '',
    [string]$EmbedDir = '',
    [string]$OutputDir = '',
    [switch]$SkipInstaller
)
$ErrorActionPreference = 'Stop'

$packagingDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$nativeDir = Split-Path -Parent $packagingDir
$repoRoot = Split-Path -Parent $nativeDir

# Prefer T:\ subst mapping when invoked on Windows with non-ASCII paths.
if (-not $BuildDir) {
    $candidates = @(
        'T:\native\out\r13\build',
        (Join-Path $nativeDir 'out\r13\build'),
        (Join-Path $nativeDir 'out\r12\build')
    )
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c 'Folio.exe')) { $BuildDir = $c; break }
    }
}
if (-not $BuildDir -or -not (Test-Path (Join-Path $BuildDir 'Folio.exe'))) {
    throw "Could not locate built Folio.exe. Pass -BuildDir explicitly."
}
if (-not $OutputDir) {
    $OutputDir = Join-Path $nativeDir "out\release-$Version"
}

New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null

$stageName = "Tessera-$Version-win-x64"
$stageDir = Join-Path $OutputDir $stageName
$zipPath = Join-Path $OutputDir "$stageName.zip"
$zipShaPath = "$zipPath.sha256"
$markerPath = Join-Path $OutputDir "installed.marker"

if (Test-Path $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
if (Test-Path $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

Write-Host "[package] Staging $stageName from $BuildDir ..."
Copy-Item -LiteralPath (Join-Path $BuildDir 'Folio.exe') -Destination (Join-Path $stageDir 'Tessera.exe') -Force
if (Test-Path (Join-Path $BuildDir 'pdfium.dll')) {
    Copy-Item -LiteralPath (Join-Path $BuildDir 'pdfium.dll') -Destination (Join-Path $stageDir 'pdfium.dll') -Force
}

# Deploy Qt runtime libraries dynamically (LGPLv3 requirement).
$tcRoot = Join-Path $env:LOCALAPPDATA 'TesseraToolchain'
$windeployCandidates = @(
    (Join-Path $tcRoot 'qt683\bin\windeployqt.exe'),
    (Join-Path $nativeDir '.tools\qt\6.8.3\mingw_64\bin\windeployqt.exe')
)
$windeploy = $null
foreach ($w in $windeployCandidates) {
    if (Test-Path $w) { $windeploy = $w; break }
}
$qtBin = if ($windeploy) { Split-Path -Parent $windeploy } else { '' }
$mingwBin = $null
foreach ($m in @((Join-Path $tcRoot 'mingw1310_64\bin'), (Join-Path $nativeDir '.tools\qt\Tools\mingw1310_64\bin'))) {
    if (Test-Path $m) { $mingwBin = $m; break }
}
if ($qtBin -and $mingwBin) {
    $env:PATH = "$mingwBin;$qtBin;$env:PATH"
}
if ($windeploy) {
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $windeploy --release --no-translations --no-opengl-sw --no-system-d3d-compiler --qmldir (Join-Path $nativeDir 'qml') (Join-Path $stageDir 'Tessera.exe') *> (Join-Path $OutputDir 'windeployqt.log')
    $wdExit = $LASTEXITCODE
    $ErrorActionPreference = $oldEap
    if ($wdExit -ne 0) { throw "windeployqt failed with exit code $wdExit" }
} else {
    throw "windeployqt.exe not found"
}

# Ensure MinGW runtime DLLs are present if windeployqt missed them.
if ($mingwBin) {
    foreach ($rtDll in @('libgcc_s_seh-1.dll', 'libstdc++-6.dll', 'libwinpthread-1.dll')) {
        $dst = Join-Path $stageDir $rtDll
        $src = Join-Path $mingwBin $rtDll
        if (-not (Test-Path $dst) -and (Test-Path $src)) {
            Copy-Item -LiteralPath $src -Destination $dst -Force
        }
    }
}

# Remove test-only DLL if copied accidentally.
$qtTest = Join-Path $stageDir 'Qt6Test.dll'
if (Test-Path $qtTest) { Remove-Item -LiteralPath $qtTest -Force }

# Ship the built-in interactive tutorial vault as BOTH tutorial/ and seed/ (never the old academic paper).
$tutorialSrc = Join-Path $nativeDir 'tutorial'
if (-not (Test-Path $tutorialSrc)) {
    throw "Built-in tutorial vault missing at $tutorialSrc. Run native/tools/make_tutorial_vault.py first."
}
Copy-Item -LiteralPath $tutorialSrc -Destination (Join-Path $stageDir 'tutorial') -Recurse -Force
Copy-Item -LiteralPath $tutorialSrc -Destination (Join-Path $stageDir 'seed') -Recurse -Force
$extSrc = Join-Path $repoRoot 'extensions\folio-chrome-companion'
if (Test-Path $extSrc) {
    Copy-Item -LiteralPath $extSrc -Destination (Join-Path $stageDir 'folio-chrome-companion') -Recurse -Force
}

# Copy optional offline ONNX embedding runtime + model if provided.
$hasEmbed = $false
if ($EmbedDir -and (Test-Path $EmbedDir)) {
    Copy-Item -LiteralPath $EmbedDir -Destination (Join-Path $stageDir 'embed') -Recurse -Force
    $hasEmbed = $true
}

# Copy root licenses & assemble third-party notices (AGPLv3 + Dual License + Qt LGPLv3).
foreach ($licFile in @('LICENSE', 'COMMERCIAL_LICENSE.md')) {
    $p = Join-Path $repoRoot $licFile
    if (Test-Path $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $stageDir $licFile) -Force }
}

$licDest = Join-Path $stageDir 'licenses'
New-Item -ItemType Directory -Path $licDest -Force | Out-Null
$nativeLic = Join-Path $nativeDir 'licenses'
if (Test-Path $nativeLic) {
    Copy-Item -Path (Join-Path $nativeLic '*') -Destination $licDest -Recurse -Force
}

$extraNotices = @(
    @((Join-Path $repoRoot 'scripts\licenses\Folio-MIT.txt'), 'Folio-MIT.txt'),
    @((Join-Path $repoRoot 'scripts\licenses\KaTeX-Fonts.txt'), 'KaTeX-Fonts.txt'),
    @((Join-Path $nativeDir 'vendor\httplib\LICENSE'), 'cpp-httplib.txt'),
    @((Join-Path $nativeDir 'vendor\mathjax\LICENSE'), 'MathJax.txt'),
    @((Join-Path $nativeDir '.tools\quickjs-0.11.0\LICENSE'), 'QuickJS-NG.txt'),
    @((Join-Path $nativeDir '.tools\editor\node_modules\katex\LICENSE'), 'katex.txt'),
    @((Join-Path $nativeDir '.tools\editor\node_modules\@cortex-js\compute-engine\LICENSE'), 'compute-engine.txt'),
    @((Join-Path $nativeDir '.tools\editor\node_modules\complex.js\LICENSE'), 'complex.js.txt')
)
foreach ($pair in $extraNotices) {
    if (Test-Path $pair[0]) {
        Copy-Item -LiteralPath $pair[0] -Destination (Join-Path $licDest $pair[1]) -Force
    }
}
$pdfiumLic = Join-Path $nativeDir '.tools\env\Lib\site-packages\pypdfium2-5.15.2.dist-info\licenses'
if (Test-Path $pdfiumLic) {
    Copy-Item -LiteralPath $pdfiumLic -Destination (Join-Path $licDest 'pdfium') -Recurse -Force
}
$mingwLicRoot = Join-Path $nativeDir '.tools\qt\Tools\mingw1310_64\licenses'
foreach ($m in @('gcc', 'winpthreads', 'mingw-w64')) {
    $mp = Join-Path $mingwLicRoot $m
    if (Test-Path $mp) {
        $md = Join-Path $licDest "mingw\$m"
        New-Item -ItemType Directory -Path $md -Force | Out-Null
        Copy-Item -Path (Join-Path $mp '*') -Destination $md -Recurse -Force
    }
}
if ($hasEmbed) {
    $ortLic = Join-Path $repoRoot 'scripts\licenses\onnxruntime-1.31.1.txt'
    if (Test-Path $ortLic) { Copy-Item -LiteralPath $ortLic -Destination (Join-Path $licDest 'onnxruntime.txt') -Force }
    $ortNotices = Join-Path $repoRoot 'scripts\licenses\onnxruntime-1.31.1-ThirdPartyNotices.txt'
    if (Test-Path $ortNotices) { Copy-Item -LiteralPath $ortNotices -Destination (Join-Path $licDest 'onnxruntime-ThirdPartyNotices.txt') -Force }
}

# Built-in compliance & privacy leak audit.
Write-Host "[audit] Verifying required files, licenses, and zero personal data leaks..."
$requiredFiles = @(
    'Tessera.exe',
    'Qt6Core.dll',
    'Qt6Quick.dll',
    'LICENSE',
    'licenses\README.txt',
    'licenses\Qt\LGPL-3.0-only.txt',
    'licenses\Qt\SOURCE.txt'
)
foreach ($req in $requiredFiles) {
    if (-not (Test-Path (Join-Path $stageDir $req))) {
        throw "Compliance audit failed: missing required file $req"
    }
}

$forbiddenHits = Get-ChildItem -LiteralPath $stageDir -Recurse -Force | Where-Object {
    $rel = $_.FullName.Substring($stageDir.Length + 1).Replace('\', '/')
    ($rel -match '(^|/)(profile|Sample)(/|$)') -or
    ($rel -match '\.(ini|log)$') -or
    ($_.Name -match '^(Qt6Test|Qt6HttpServer|Qt6WebEngine|electron)')
}
if ($forbiddenHits) {
    $list = ($forbiddenHits | ForEach-Object { $_.FullName }) -join "`n"
    throw "Compliance audit failed: forbidden files present:`n$list"
}

$pyExe = Join-Path $nativeDir '.tools\env\Scripts\python.exe'
if (Test-Path $pyExe) {
    $peCheck = @"
import sys, pefile
exe = sys.argv[1]
with pefile.PE(exe, fast_load=True) as pe:
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_IMPORT'], pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT']])
    dlls = set()
    for field in ('DIRECTORY_ENTRY_IMPORT', 'DIRECTORY_ENTRY_DELAY_IMPORT'):
        for ent in getattr(pe, field, []):
            dlls.add(ent.dll.decode('ascii', errors='ignore').lower())
assert 'qt6core.dll' in dlls and 'qt6quick.dll' in dlls, f'Qt dynamic imports missing: {sorted(dlls)}'
blocked = [d for d in dlls if any(b in d for b in ('httpserver', 'webengine', 'electron', 'microtex'))]
assert not blocked, f'Blocked imports found: {blocked}'
print('PE_AUDIT_OK imports=' + str(len(dlls)))
"@
    $peCheck | & $pyExe - (Join-Path $stageDir 'Tessera.exe')
    if ($LASTEXITCODE -ne 0) { throw "PE import compliance check failed" }
}

# Create portable zip archive (using Python zipfile for fast, reliable UTF-8 archive creation).
Write-Host "[package] Creating portable zip: $zipPath ..."
if (Test-Path $pyExe) {
    $zipScript = @"
import os, sys, zipfile, hashlib
stage, out_zip, root_name = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for dirpath, _, filenames in os.walk(stage):
        for fn in sorted(filenames):
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, stage).replace(os.sep, '/')
            z.write(full, f'{root_name}/{rel}')
with zipfile.ZipFile(out_zip, 'r') as z:
    names = z.namelist()
    bad = [n for n in names if '/profile/' in n or '/Sample/' in n or n.lower().endswith(('.ini', '.log'))]
    assert not bad, f'Leak in zip: {bad[:5]}'
    assert z.testzip() is None, 'Zip CRC failed'
h = hashlib.sha256()
with open(out_zip, 'rb') as f:
    for chunk in iter(lambda: f.read(1024*1024), b''):
        h.update(chunk)
print(f'ZIP_AUDIT_OK files={len(names)} size={os.path.getsize(out_zip)} sha256={h.hexdigest()}')
"@
    $zipScript | & $pyExe - $stageDir $zipPath $stageName
    if ($LASTEXITCODE -ne 0) { throw "Portable zip creation/audit failed" }
} else {
    Compress-Archive -LiteralPath $stageDir -DestinationPath $zipPath -CompressionLevel Optimal -Force
}

$zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLower()
[System.IO.File]::WriteAllText($zipShaPath, "$zipHash  $stageName.zip`n", [System.Text.UTF8Encoding]::new($false))
Write-Host "[done] Portable ZIP: $zipPath ($zipHash)"

# Build Windows Installer via Inno Setup 6.
if (-not $SkipInstaller) {
    $iscc = $null
    $cmd = Get-Command iscc -ErrorAction SilentlyContinue
    if ($cmd) { $iscc = $cmd.Source }
    if (-not $iscc) {
        $isccCandidates = @(
            'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
            'C:\Program Files\Inno Setup 6\ISCC.exe',
            (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
        )
        foreach ($c in $isccCandidates) {
            if (Test-Path $c) { $iscc = $c; break }
        }
    }
    if (-not $iscc) {
        throw "Inno Setup 6 (ISCC.exe) not found. Install JRSoftware.InnoSetup or pass -SkipInstaller."
    }

    [System.IO.File]::WriteAllText($markerPath, "mode=installed`nversion=$Version`n", [System.Text.UTF8Encoding]::new($false))
    $issPath = Join-Path $packagingDir 'tessera.iss'
    Write-Host "[installer] Building Inno Setup installer with $iscc ..."
    & $iscc "/DMyAppVersion=$Version" "/DSourceDir=$stageDir" "/DOutputDir=$OutputDir" "/DMarkerFile=$markerPath" $issPath
    if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE" }

    $setupName = "Tessera-Setup-$Version-win-x64.exe"
    $setupPath = Join-Path $OutputDir $setupName
    $setupShaPath = "$setupPath.sha256"
    if (-not (Test-Path $setupPath)) { throw "Expected installer not produced: $setupPath" }
    $setupHash = (Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToLower()
    [System.IO.File]::WriteAllText($setupShaPath, "$setupHash  $setupName`n", [System.Text.UTF8Encoding]::new($false))
    Write-Host "[done] Installer EXE: $setupPath ($setupHash)"
}
