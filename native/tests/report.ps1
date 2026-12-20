#requires -Version 7.3
# Run after both ZIP acceptances. All output stays under native/out.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
$priorRelease=$env:FOLIO_NATIVE_RELEASE
try {
    . ./env.ps1
    $env:FOLIO_NATIVE_RELEASE='r11'
    $proof="$PWD/out/proof11"
    & {
        foreach($edition in 'full','lite'){
            $pkg=if($edition -eq 'full'){'Folio-x64-r11'}else{'Folio-x64-r11-lite'}
            $current=(Get-FileHash "out/$pkg/Folio.exe").Hash
            foreach($mode in 'audit','export','damage','formula','study','writer','bundle','chrome','repeat'){
                $case=Get-Content "$proof/$edition-results.txt" | Where-Object {$_ -match " (FAILED|PASS) $mode( |$)"}|Select-Object -Last 1
                if($case -notmatch " PASS $mode$"){throw "No successful final result for $edition $mode"}
                $log=Get-Content "out/$edition-$mode-r11.log" -Raw
                if(!$log.Contains("Folio.exe SHA256 $current") -or $log -match 'needed forced cleanup'){throw "Process validation $edition $mode"}
            }
            $count=if($edition -eq 'full'){15}else{30}
            $cycles=Get-Content "out/$edition-repeat-r11.log" | Where-Object {$_ -match "^PASS consecutive reload, immediate editor and cancel [0-9]+$"}
            if($cycles.Count -lt $count){throw "Insufficient reload cycles $edition"}
            foreach($mode in 'clock','pairing','prefs'){
                $log=Get-Content "$proof/$edition-$mode.log" -Raw
                if(!$log.Contains("Folio.exe SHA256 $current") -or !$log.Contains("Test output ") -or $log -match 'needed forced cleanup'){throw "Additional trial not verified $edition $mode"}
            }
            foreach($mode in 'portable','exported','r52','writer','bundle','chrome','study'){
                node --disable-warning=ExperimentalWarning tests/fixture.mjs $mode $edition
            }
        }
    } | Tee-Object "$proof/original-readback.log"
    & {
        foreach($version in 'r11','r52'){
            foreach($edition in 'full','lite'){
                $paths=Get-Content "out/$edition-verify-$version.log"|Select-Object -Last 2
                foreach($row in $paths){
                    if($row -notmatch '^out/([a-zA-Z0-9./-]+) (\d+) bytes ([A-F0-9]{64})$'){throw "Digest log error $edition $version"}
                    $path=$Matches[1];$sha=$Matches[3]
                    if($sha -ne (Get-FileHash "out/$path").Hash){throw "File changed $path"}
                    "$sha  $path"
                }
            }
        }
    } | Tee-Object "$proof/SHA256SUMS.txt"
    ./tests/showcase.ps1 -WithPortable
    $py=Join-Path (Split-Path (Get-Command playwright.exe).Source) "python.exe"
    & $py -X utf8 tests/gallery.py |Tee-Object "$proof/gallery.log"
}finally{$env:FOLIO_NATIVE_RELEASE=$priorRelease;Pop-Location}
