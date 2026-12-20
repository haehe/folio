param([string]$Stage="r6",[switch]$Full)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
try {
    New-Item -ItemType Directory -Path out/proof11 -Force | Out-Null
    . ./env.ps1
    $dir=if($Full){"build"}else{"build-lite"}
    $env:FOLIO_STAGE=$Stage
    $env:QT_QUICK_BACKEND="software"
    $env:QT_FORCE_STDERR_LOGGING="1"
    ./tools/editor-build.ps1
    cmake --build $dir --parallel 8
    & "./$dir/authorcheck.exe" 2>&1
    & "./$dir/smoke.exe" --copy out/seed "out/$Stage-$([guid]::NewGuid())" 2>&1 | Tee-Object "out/proof11/$Stage-ui.log"
    if(Select-String "out/proof11/$Stage-ui.log" -Pattern 'qrc:/qml/|Session error|TypeError|ReferenceError'){throw "UI diagnostic"}
} finally { $env:FOLIO_STAGE=$null; Pop-Location }
