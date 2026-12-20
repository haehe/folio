#requires -Version 7.3
param([ValidateSet('backend','full','focused','stage','quick','interaction','race')][string]$Suite='backend',[switch]$Ocr,[switch]$Combined,[switch]$Stable31,[switch]$Revision3,[switch]$Trace,
    [ValidatePattern('^incident-[0-9a-f]{8}$')][string]$ObserverRoot='incident-f13ac622')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Set-Location (Split-Path $PSScriptRoot)
. ./env.ps1
$lane="$PWD/out/pair-core"
$stage=if($Stable31){"$lane/stable31"}elseif($Revision3){"$lane/merged-r3"}elseif($Combined){"$lane/merged"}else{"$lane/native"}
$bin=if($Ocr){"$stage/build-ocr"}else{"$stage/build"}
$case="$lane/qa/$Suite-$([guid]::NewGuid().ToString('N').Substring(0,8))"
New-Item -ItemType Directory -Path "$case/out","$case/tmp" | Out-Null
Write-Output $case
$env:TEMP=$env:TMP="$case/tmp"
$env:QT_FORCE_STDERR_LOGGING="1"
$env:FOLIO_TEST_LIFECYCLE="1"
$env:QT_QUICK_BACKEND="software"
$env:FOLIO_V070_ONLY=$env:FOLIO_STAGE=$env:FOLIO_NARROW_ONLY=$env:FOLIO_R3_ONLY=$env:FOLIO_RACE_ONLY=$null
$env:FOLIO_PROOF_CASE=$case
$env:FOLIO_NATIVE_RELEASE="r11.1"
if(!(Test-Path "$bin/Qt6Test.dll")){
    windeployqt --release --no-translations --no-opengl-sw --no-system-d3d-compiler --qmldir "$stage/qml" "$bin/Folio.exe" *> "$case/deploy.log"
    Copy-Item "$qt/bin/Qt6Test.dll" $bin
}
$env:FOLIO_FRAME_TRACE=$env:FOLIO_AUDIT=$env:FOLIO_CASE=$env:FOLIO_INJECT=$env:QT_QPA_GENERIC_PLUGINS=$null
if($Trace){
    if($Suite -ne "interaction"){throw "Trace only allowed in isolated interaction checks"}
    Copy-Item "$lane/$ObserverRoot/observer/build/libobserver.dll" "$bin/generic/"
    $env:FOLIO_AUDIT=$env:FOLIO_FRAME_TRACE="1"
    $env:QT_QPA_GENERIC_PLUGINS="folioaudit"
}
Copy-Item "$stage/out/editor-cases.js" "$case/out/"
Copy-Item "$stage/out/seed" "$case/out/seed" -Recurse
# Adjust only the allowed evidence root. Resolve the unchanged original codecs from the main tree.
$fixture=if($Ocr){"$stage/tests/core-local-ocr.mjs"}else{"$stage/tests/core-local.mjs"}
(Get-Content -Raw tests/fixture.mjs).Replace("'./legacy-vault/","'../../../tests/legacy-vault/").Replace("'../../src/","'../../../../../src/").Replace("path.resolve(nativeRoot,'out','proof-'+release)","path.resolve(nativeRoot,'..','qa')") | Set-Content -Encoding utf8 $fixture
Push-Location -LiteralPath $case
try {
    if($Suite -in 'backend','quick'){
        & "$bin/corecheck.exe" 2>&1 | Tee-Object core.log
        node --disable-warning=ExperimentalWarning "$PSScriptRoot/core-readback.mjs" | Tee-Object core.log -Append
        if($Suite -eq 'quick'){return}
        Copy-Item out/seed out/roundtrip -Recurse
        [IO.File]::WriteAllBytes("$case/out/roundtrip/.chenxi/native-sample",[Text.Encoding]::UTF8.GetBytes("FolioNative-1`n"))
        & "$bin/roundtrip.exe" out/roundtrip 2>&1 | Tee-Object roundtrip.log
        node --disable-warning=ExperimentalWarning $fixture check | Tee-Object roundtrip.log -Append
        & "$bin/authorcheck.exe" 2>&1 | Tee-Object author.log | Select-Object -Last 3
        return
    }
    if($Suite -eq 'focused'){$env:FOLIO_V070_ONLY="1"}
    if($Suite -eq 'race'){$env:FOLIO_RACE_ONLY="1"}
    if($Suite -eq 'interaction'){$env:FOLIO_R3_ONLY="1"}
    if($Suite -eq 'stage'){$env:FOLIO_STAGE="1"}
    $steps=if($Suite -eq 'focused'){1..5}else{@(1)}
    foreach($step in $steps){
        $env:FOLIO_DRAFT_STEP="$step"
        $flags=if($step -eq 1){'--copy','out/seed','out/ui-test'}else{'--vault','out/ui-test'}
        & "$bin/smoke.exe" @flags 2>&1 | Tee-Object -FilePath smoke.log -Append
    }
    if(Select-String smoke.log -Pattern 'qrc:/qml/|outside target window|ReferenceError|TypeError|Session error|^FAILED '){throw "Diagnostics in $case/smoke.log"}
    if($Suite -eq 'full'){
        foreach($mode in 'ui','r4','r5','r51'){
            $options=if($Ocr -and $mode -eq 'ui'){'--ocr'}else{@()}
            node --disable-warning=ExperimentalWarning $fixture $mode @options | Tee-Object readback.log -Append
        }
    }
    if($Suite -eq 'focused'){node --disable-warning=ExperimentalWarning $fixture restored | Tee-Object readback.log}
} finally { Pop-Location }
