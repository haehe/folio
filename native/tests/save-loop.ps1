#requires -Version 7.3
param([int]$Count=3,[switch]$WithoutOcr,[switch]$Marquee)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$origTemp=$env:TEMP;$origTmp=$env:TMP
Push-Location (Split-Path $PSScriptRoot)
try {
    . ./env.ps1
    $exe=if($WithoutOcr){"$PWD/build-lite/smoke.exe"}else{"$PWD/build/smoke.exe"}
    $parent=$PWD.Path
    if($Marquee){$env:FOLIO_R5_ONLY='1'; $env:FOLIO_EXTRAS='1'}else{$env:FOLIO_R3_ONLY='1'}
    $env:QT_FORCE_STDERR_LOGGING='1'
    $env:QT_QUICK_BACKEND='software'
    for($i=1;$i -le $Count;$i++){
        $trial="$parent/out/save-loop-$([guid]::NewGuid())"
        New-Item -ItemType Directory "$trial/out" | Out-Null
        Copy-Item "$parent/out/seed" "$trial/out/seed" -Recurse
        Push-Location $trial
        try{
            if($Marquee){"Marquee loop $i $trial"}else{"Save loop $i $trial"}
            $env:TEMP=$env:TMP=$trial
            & $exe --copy out/seed out/working 2>&1|Tee-Object trial.log
            if(Select-String trial.log -Pattern 'qrc:/qml/|Session error|TypeError|ReferenceError'){throw "Diagnostic while writing"}
        }finally{Pop-Location}
    }
}finally{Pop-Location;$env:TEMP=$origTemp;$env:TMP=$origTmp;$env:FOLIO_R3_ONLY=$null;$env:FOLIO_R5_ONLY=$null;$env:FOLIO_EXTRAS=$null}
