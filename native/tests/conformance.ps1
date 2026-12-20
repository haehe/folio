#requires -Version 7.3
# Verify only this release's captures, isolated process traces and native copies.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
$releaseBefore=$env:FOLIO_NATIVE_RELEASE
$caseBefore=$env:FOLIO_PROOF_CASE
try {
    . ./env.ps1
    $version='r11.1'
    $env:FOLIO_NATIVE_RELEASE=$version
    $env:FOLIO_PROOF_CASE=$null
    $proof="$PWD\out\proof-$version"
    $hashes=@()
    $summary=@()
    foreach($edition in 'full','lite'){
        $lite=$edition -eq 'lite'
        $name=if($lite){"Folio-x64-$version-lite"}else{"Folio-x64-$version"}
        $current=(Get-FileHash "out/$name/Folio.exe").Hash
        $results=Get-Content "$proof/$edition-results.txt"
        foreach($mode in 'audit','export','damage','formula','study','writer','bundle','chrome','repeat'){
            $result=$results | Where-Object {$_ -match " (FAILED|PASS) $mode( |$)"} |Select-Object -Last 1
            if($result -notmatch " PASS $mode$"){throw "Missing acceptance $edition $mode"}
            $log=Get-Content "out/$edition-$mode-$version.log" -Raw
            $binaries=[regex]::Matches($log,"Folio.exe SHA256 ([A-F0-9]{64})")
            if(!$binaries.Count -or $binaries.Count -ne [regex]::Matches($log,'(?m)^Trial ').Count -or $log -match 'needed forced cleanup|Already exited|Missing control'){throw "Window lifecycle $edition $mode"}
            foreach($bin in $binaries){if($bin.Groups[1].Value -ne $current){throw "Different EXE $edition $mode"}}
            if($mode -eq 'repeat'){
                $minimum=if($lite){30}else{15}
                $n=[regex]::Matches($log,'(?m)^PASS consecutive reload, immediate editor and cancel \d+').Count
                if($n -lt $minimum){throw "Reload $edition $n"}
                $summary+="$edition $n reloads"
            }
            if($mode -eq 'study' -and $log -notmatch 'PASS registered sample document.open via CLI'){throw 'Missing document wakeup'}
            $summary+="$edition $mode $($binaries.Count) matching EXE launches"
        }
        foreach($suite in 'full','focused','narrow'){
            $base=[IO.Path]::GetFullPath((Get-Content "$proof/$edition-$suite.txt" -Raw).Trim())
            if((Split-Path $base) -ne $proof -or !(Split-Path $base -Leaf).StartsWith("$edition-$suite-")){throw "Bad test folder $base"}
            $smoke=Get-Content "$base/smoke.log" -Raw
            if($smoke -match 'FAILED |Session error|qrc:/qml/|ReferenceError|TypeError' -or $smoke -notmatch 'Event loop stopping'){throw "UI error $base"}
            if(!(Select-String "$base/author.log" -Pattern '"passed": 167')){throw "Editor cases $base"}
            if($suite -eq 'focused' -and ($smoke -notmatch 'PASS four process restarts' -or [regex]::Matches($smoke,'Event loop stopping').Count -ne 5)){throw "Restart coverage $base"}
            if($suite -eq 'full' -and ($smoke -notmatch 'PASS changed draft protected' -or $smoke -notmatch 'including import as new' -or $smoke -notmatch '120 zoom transitions')){throw "Regression coverage $base"}
            $summary+="$edition $suite $([IO.Path]::GetFileName($base)) PASS"
        }
        ./tests/verify-pack.ps1 -WithoutOcr:$lite -Release $version | Select-Object -Last 4
        foreach($tag in $version,'r11','r52'){
            $lines=Get-Content "out/$edition-verify-$tag.log" | Select-Object -Last 2
            foreach($line in $lines){
                if($line -notmatch '^out/([a-zA-Z0-9./-]+) (\d+) bytes ([A-F0-9]{64})$'){throw "Unexpected digest line $line"}
                $path=$Matches[1];$sha=$Matches[3]
                if($sha -ne (Get-FileHash "out/$path").Hash){throw "Retained file changed $path"}
                $hashes+="$sha  $path"
            }
        }
    }
    & {
        foreach($edition in 'full','lite'){
            foreach($mode in 'portable','exported','r52','writer','bundle','chrome','study'){
                node --disable-warning=ExperimentalWarning tests/fixture.mjs $mode $edition
            }
            $env:FOLIO_PROOF_CASE=(Get-Content "$proof/$edition-focused.txt" -Raw).Trim()
            node --disable-warning=ExperimentalWarning tests/fixture.mjs restored
            $env:FOLIO_PROOF_CASE=$null
        }
    } | Tee-Object "$proof/original-readback.log"
    $hashes | Set-Content "$proof/SHA256SUMS.txt"
    $summary | Set-Content "$proof/verification.txt"
    ./tests/showcase.ps1 -WithPortable -Hardened
    $py=Join-Path (Split-Path (Get-Command playwright.exe).Source) "python.exe"
    & $py -X utf8 tests/gallery.py --hardened | Tee-Object "$proof/gallery.log" | Select-Object -Last 1
}finally{
    $env:FOLIO_NATIVE_RELEASE=$releaseBefore
    $env:FOLIO_PROOF_CASE=$caseBefore
    Pop-Location
}
