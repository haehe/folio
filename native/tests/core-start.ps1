#requires -Version 7.3
param([switch]$Stable31)
# Launch the real executable on two generated drafts. The offscreen platform
# and the private copy of the executable avoid sharing a profile or clipboard.
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
. ./env.ps1
$lane="$PWD/out/pair-core"
$stage=if($Stable31){"$lane/stable31"}else{"$lane/native"}
$run=New-Item -ItemType Directory "$lane/qa/start-$([guid]::NewGuid().ToString('N').Substring(0,8))"
Write-Output $run.FullName
$env:TEMP=$env:TMP=(New-Item -ItemType Directory "$run/tmp").FullName
$env:QT_FORCE_STDERR_LOGGING="1"
$env:FOLIO_TEST_LIFECYCLE="1"
$env:QT_QUICK_BACKEND="software"
$env:QT_QPA_PLATFORM="offscreen"
$env:QT_QPA_FONTDIR="$env:WINDIR/Fonts"
$env:QT_QPA_PLATFORM_PLUGIN_PATH="$qt/plugins/platforms"
foreach($build in 'build','build-ocr'){
    $case=(New-Item -ItemType Directory "$run/$build").FullName
    $exe="$case/Folio.exe"
    Copy-Item "$stage/$build/Folio.exe" $exe
    Copy-Item "$stage/$build/*.dll" $case
    foreach($part in 'platforms','qml','imageformats','iconengines'){
        Copy-Item "$stage/$build/$part" $case -Recurse
    }
    Copy-Item "$qt/plugins/platforms/qoffscreen.dll" "$case/platforms"
    if(Test-Path "$stage/$build/FolioOCR.exe"){
        Copy-Item "$stage/$build/FolioOCR.exe" $case
    }
    $hash=(Get-FileHash $exe).Hash
    if($hash -ne (Get-FileHash "$stage/$build/Folio.exe").Hash){throw 'Executable mismatch'}
    Copy-Item "$stage/out/seed" "$case/seed" -Recurse
    $names=@('native-draft.json',"native-draft-$([guid]::NewGuid()).json")
    $expected=@{}
    foreach($name in $names){
        $inputFile="$case/seed/.chenxi/$name"
        @{mode='card';doc='position-reading';title='恢复练习';body="待核对 $name";marks=@()} | ConvertTo-Json -Compress | Set-Content -Encoding utf8 $inputFile
        $expected[$name]=(Get-FileHash $inputFile).Hash
    }
    foreach($round in 1..2){
        $children=@()
        try{
            foreach($writer in 1..2){
                $flags=if($round -eq 1 -and $writer -eq 1){'--copy','seed','copy'}else{'--vault','copy'}
                $err="$case/log-$round-$writer.txt"
                $child=Start-Process -FilePath $exe -ArgumentList $flags -WorkingDirectory $case -WindowStyle Hidden -RedirectStandardError $err -PassThru
                $children+=$child
                $found=$false
                for($i=0;$i -lt 160 -and !$found;$i++){
                    Start-Sleep -Milliseconds 100
                    if($child.HasExited){throw "Early exit $($child.ExitCode) in $err"}
                    foreach($name in $names){
                        $lease="$case/copy/.chenxi/$name.owner"
                        if((Test-Path $lease) -and (Get-Content $lease -TotalCount 1 -ErrorAction SilentlyContinue) -eq "$($child.Id)"){$found=$true;break}
                    }
                }
                if(!$found){throw "No lease claimed by $($child.Id), see $err"}
            }
            Start-Sleep -Milliseconds 850
            foreach($child in $children){if($child.HasExited){throw 'App exited while recovering'}}
            $claims=foreach($name in $names){Get-Content "$case/copy/.chenxi/$name.owner" -TotalCount 1}
            if(Compare-Object ($children.Id | ForEach-Object ToString) $claims){throw 'Owners do not match the two processes'}
        }finally{
            foreach($child in $children){
                if(!$child.HasExited){$child.Kill();$child.WaitForExit()}
                $child.Dispose()
            }
        }
        $files=Get-ChildItem -LiteralPath "$case/seed" -Force -File -Recurse
        foreach($file in $files){
            $name=[IO.Path]::GetRelativePath("$case/seed",$file.FullName)
            $digest=(Get-FileHash -LiteralPath $file.FullName).Hash
            if((Get-FileHash -LiteralPath "$case/copy/$name").Hash -ne $digest){throw "Changed $name"}
        }
        foreach($name in $names){
            if((Get-FileHash "$case/copy/.chenxi/$name").Hash -ne $expected[$name]){throw "Changed $name"}
        }
        if(Select-String -Path "$case/log-*.txt" -Pattern 'qrc:/qml/|ReferenceError|TypeError|Session error|^FAILED '){throw "Qt error, see $case"}
        "PASS $build round $round, two distinct recovery owners $claims, forced stop, both drafts and all $($files.Count) source files unchanged, EXE $hash" | Tee-Object -FilePath "$run/starts.log" -Append
    }
}
