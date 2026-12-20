#requires -Version 7.3
param([ValidatePattern('^r[0-9]+(\.[0-9]+)*$')][string]$Release='r11.1',[switch]$WithoutOcr,[string[]]$Cases=@('audit','export','damage','formula','study','writer','bundle','chrome','repeat'),[int]$Cycles=15)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$edition=if($WithoutOcr){"lite"}else{"full"}
Push-Location (Split-Path $PSScriptRoot)
$previousRelease=$env:FOLIO_NATIVE_RELEASE
$env:FOLIO_NATIVE_RELEASE=$Release
$proof=if($Release -eq 'r11'){'out/proof11'}else{"out/proof-$Release"}
try{
    New-Item -ItemType Directory -Path $proof -Force | Out-Null
    $results="$proof/$edition-results.txt"
    $failed=@()
    foreach($case in $Cases){
        $flags=@{Release=$Release;WithoutOcr=$WithoutOcr}
        if($case -eq 'repeat'){$flags.ReloadCycles=$Cycles}
        elseif($case -eq 'audit'){$flags.Audit=$true}
        else{$flags[$case+'Audit']=$true}
        $log="out/$edition-$case-$Release.log"
        try{
            & ./tests/portable.ps1 @flags 2>&1 | Tee-Object -FilePath $log
            if($case -eq 'audit'){node tests/fixture.mjs portable $edition}
            if($case -eq 'export'){node tests/fixture.mjs exported $edition}
            if($case -eq 'formula'){node tests/fixture.mjs r52 $edition}
            if($case -in @('writer','bundle','chrome','study')){node tests/fixture.mjs $case $edition}
            "$(Get-Date -Format o) PASS $case" | Add-Content $results
        }catch{
            "$(Get-Date -Format o) FAILED $case $_" | Add-Content $results
            $failed+=$case
            Write-Warning "$case $_"
        }
    }
    & ./tests/verify-pack.ps1 -Release $Release -WithoutOcr:$WithoutOcr
    if($failed.Count){throw "Failed tests $failed"}
}finally{$env:FOLIO_NATIVE_RELEASE=$previousRelease;Pop-Location}
