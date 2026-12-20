param([string]$Suite='core',[string]$Bin='build')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
try {
$src=$pwd.Path
$python=(Get-Command python.exe).Source
. ./env.ps1
$env:FOLIO_NATIVE_RELEASE='r12'
$case="$PWD/out/proof-r12/$Suite-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$env:FOLIO_PROOF_CASE=$case
New-Item -Type Directory "$case/out","$case/tmp"|Out-Null
$env:TEMP=$env:TMP="$case/tmp"
$b="$src/out/r12/$Bin"
$env:QT_FORCE_STDERR_LOGGING="1"
$env:QT_QUICK_BACKEND="software"
$env:FOLIO_TEST_LIFECYCLE="1"
Write-Output $case
Copy-Item "$src/out/r12/out/seed","$src/out/r12/out/editor-cases.js" "$case/out" -Recurse
Set-Location $case
if($Suite -eq 'core'){
    $env:QT_QPA_PLATFORM='offscreen'
    & "$b/authorcheck.exe" *> author.log
    Copy-Item out/seed out/roundtrip -Recurse
    [IO.File]::WriteAllBytes("$case/out/roundtrip/.chenxi/native-sample",[Text.Encoding]::UTF8.GetBytes("FolioNative-1`n"))
    & "$b/roundtrip.exe" out/roundtrip *> roundtrip.log
    node --disable-warning=ExperimentalWarning "$src/tests/fixture.mjs" check *>> roundtrip.log
    & "$b/corecheck.exe" *> core.log
    node --disable-warning=ExperimentalWarning "$src/tests/core-readback.mjs" *>> core.log
    Get-Content core.log -Tail 6
    return
}
$env:FOLIO_LICENSE_ONLY=$null
if($Suite -notin 'full','lite') {Set-Item "env:FOLIO_$($Suite.ToUpper())_ONLY" "1"}
$env:QT_QPA_PLATFORM='windows'
& $python "$src/tests/ui-private.py" "$b/smoke.exe" --copy out/seed out/ui-test
Get-Content result.log -Tail 9
if(Select-String -Path result.log -Pattern 'qrc:/qml/|outside target window|ReferenceError|TypeError|Session error|^FAILED '){throw "UI diagnostic in $case"}
if($Suite -in 'full','lite'){
    foreach($mode in 'ui','r4','r5','r51'){
        $flags=if($mode -eq 'ui' -and $Suite -eq 'full'){'--ocr'}else{@()}
        node --disable-warning=ExperimentalWarning "$src/tests/fixture.mjs" $mode @flags *>> readback.log
    }
    Get-Content readback.log -Tail 4
}
} finally { Pop-Location }
