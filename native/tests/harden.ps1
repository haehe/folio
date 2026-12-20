#requires -Version 7.3
param([switch]$WithoutOcr,[ValidateSet("focused","stage","full","narrow")][string]$Suite="focused",[switch]$Compile)
$ErrorActionPreference="Stop"
$PSNativeCommandUseErrorActionPreference=$true
$before=@{}
foreach($k in 'TMP','TEMP','QT_QUICK_BACKEND','QT_FORCE_STDERR_LOGGING','FOLIO_TEST_LIFECYCLE','FOLIO_DRAFT_STEP','FOLIO_V070_ONLY','FOLIO_STAGE','FOLIO_NARROW_ONLY','FOLIO_PROOF_CASE','FOLIO_NATIVE_RELEASE'){
    $before[$k]=[Environment]::GetEnvironmentVariable($k)
}
Push-Location (Split-Path $PSScriptRoot)
try {
    . ./env.ps1
    $edition=if($WithoutOcr){"lite"}else{"full"}
    $build=if($WithoutOcr){"build-lite"}else{"build"}
    $bin="$PWD/$build"
    $proof="$PWD/out/proof-r11.1"
    $case="$proof/$edition-$Suite-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path "$case/out","$case/temp" | Out-Null
    Write-Output $case
    $env:TEMP=$env:TMP="$case/temp"
    if($Compile){
        cmake --build $build --parallel 7 --target smoke authorcheck roundtrip *> "$case/build.log"
        Copy-Item "$qt/bin/Qt6Test.dll" $build
    }
    Copy-Item out/editor-cases.js "$case/out/"
    Copy-Item out/seed "$case/out/seed" -Recurse
    $env:QT_QUICK_BACKEND="software"
    $env:QT_FORCE_STDERR_LOGGING="1"
    $env:FOLIO_TEST_LIFECYCLE="1"
    $env:FOLIO_V070_ONLY=$env:FOLIO_STAGE=$env:FOLIO_NARROW_ONLY=$null
    switch($Suite){
        focused {$env:FOLIO_V070_ONLY="1"}
        stage {$env:FOLIO_STAGE="1"}
        narrow {$env:FOLIO_NARROW_ONLY="1"}
    }
    $fixture="$PWD/tests/fixture.mjs"
    $env:FOLIO_PROOF_CASE=$case
    $env:FOLIO_NATIVE_RELEASE="r11.1"
    Set-Location $case
    if($Suite -eq 'full'){
        Copy-Item out/seed out/roundtrip -Recurse
        [IO.File]::WriteAllBytes("$case/out/roundtrip/.chenxi/native-sample",[Text.Encoding]::UTF8.GetBytes("FolioNative-1`n"))
        & "$bin/roundtrip.exe" out/roundtrip 2>&1 | Tee-Object roundtrip.log
        node --disable-warning=ExperimentalWarning $fixture check | Tee-Object roundtrip.log -Append
    }
    & "$bin/authorcheck.exe" 2>&1 | Tee-Object author.log | Select-Object -Last 1
    $steps=if($Suite -eq 'focused'){1..5}else{@(1)}
    foreach($step in $steps){
        $env:FOLIO_DRAFT_STEP="$step"
        $flags=if($step -eq 1){'--copy','out/seed','out/ui-test'}else{'--vault','out/ui-test'}
        & "$bin/smoke.exe" @flags 2>&1 | Tee-Object -FilePath smoke.log -Append
    }
    if(Select-String smoke.log -Pattern 'qrc:/qml/|outside target window|ReferenceError|TypeError|Session error|^FAILED '){throw "UI diagnostics in $case/smoke.log"}
    if($Suite -eq 'full'){
        foreach($mode in 'ui','r4','r5','r51'){
            $options=if(!$WithoutOcr -and $mode -eq 'ui'){'--ocr'}else{@()}
            node --disable-warning=ExperimentalWarning $fixture $mode @options | Tee-Object readback.log -Append
        }
    }
    if($Suite -eq 'focused'){node --disable-warning=ExperimentalWarning $fixture restored | Tee-Object readback.log}
    Set-Content "$proof/$edition-$Suite.txt" $case
}finally{
    foreach($k in $before.Keys){[Environment]::SetEnvironmentVariable($k,$before[$k])}
    Pop-Location
}
