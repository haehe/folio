#requires -Version 7.3
param([ValidatePattern('^r[0-9]+(\.[0-9]+)*$')][string]$Release='r12',[switch]$WithoutOcr,[switch]$SkipConfigure,[switch]$SkipTests,[switch]$Package,[string]$ProDir='')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$oldTemp=$env:TEMP;$oldTmp=$env:TMP
Push-Location $PSScriptRoot
try {
    . ./env.ps1
    $env:QT_FORCE_STDERR_LOGGING = "1"
    $build = if ($WithoutOcr) { "out/$Release/build-lite" } else { "out/$Release/build" }
    $flag = if ($WithoutOcr) { "OFF" } else { "ON" }
    New-Item -ItemType Directory -Path out/proof11 -Force | Out-Null
    New-Item -ItemType Directory -Path out/test-tmp -Force | Out-Null
    $env:TEMP=$env:TMP="$PWD/out/test-tmp"
    $env:FOLIO_NATIVE_RELEASE=$Release
    ./tools/editor-build.ps1
    node tests/fixture.mjs make
    if (!$SkipConfigure) {
        $cmakeArgs = @('-S', '.', '-B', $build, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', "-DFOLIO_OCR=$flag", '-Wno-deprecated')
        if ($ProDir) { $cmakeArgs += "-DFOLIO_PRO_DIR=$ProDir" }
        cmake @cmakeArgs
    }
    if ($Package -and $SkipTests) {
        # Only link production targets while isolated smoke processes run.
        $targets=@("Folio")
        if(!$WithoutOcr){$targets+="FolioOCR"}
        cmake --build $build --parallel 6 --target @targets
    } else {cmake --build $build --parallel 8}
    function Install-QtFiles([string]$folder) {
        windeployqt --release --no-translations --no-opengl-sw --no-system-d3d-compiler --qmldir qml "$folder/Folio.exe" *> "out/deploy.log"
    }
    if(!$Package -or !$SkipTests){Install-QtFiles $build}
    if (!$SkipTests) {
        & "./$build/authorcheck.exe" 2>&1 | Tee-Object -FilePath out/authorcheck.log
        Copy-Item "$qt/bin/Qt6Test.dll" $build
        foreach ($dir in @('roundtrip','ui-test')) {
            if(Test-Path "out/$dir"){Rename-Item -LiteralPath "out/$dir" -NewName "$dir-$([guid]::NewGuid())"}
        }
        Copy-Item out/seed out/roundtrip -Recurse
        [System.IO.File]::WriteAllBytes("$PWD/out/roundtrip/.chenxi/native-sample", [Text.Encoding]::UTF8.GetBytes("FolioNative-1`n"))
        & "./$build/roundtrip.exe" out/roundtrip
        node tests/fixture.mjs check
        $env:QT_QPA_PLATFORM = "windows"
        $env:QT_QUICK_BACKEND = "software"
        & "./$build/smoke.exe" --copy out/seed out/ui-test 2>&1 | Tee-Object -FilePath out/smoke.log
        if (Select-String -Path out/smoke.log -Pattern 'qrc:/qml/|outside target window|ReferenceError|TypeError|Session error'){throw "UI diagnostic in out/smoke.log"}
        if ($WithoutOcr){node tests/fixture.mjs ui} else {node tests/fixture.mjs ui --ocr}
        node tests/fixture.mjs r4
        node tests/fixture.mjs r5
        node tests/fixture.mjs r51
        python tests/compare.py
    }
    if ($Package) {
        $name=if($WithoutOcr){"Folio-x64-$Release-lite"}else{"Folio-x64-$Release"}
        $dest = "out/$Release/$name"
        if((Test-Path $dest) -or (Test-Path "$dest.zip")){
            throw "Release already exists at $dest. Use a new -Release value."
        }
        $sources="out/$Release/Qt-6.8.3-sources"
        New-Item -ItemType Directory -Force $sources | Out-Null
        $entries=Get-Content licenses/Qt/sources.json -Raw | ConvertFrom-Json -AsHashtable
        foreach($entry in $entries.GetEnumerator()){
            $file=Join-Path $sources $entry.Key
            if(!(Test-Path $file)){
                $temp="$file-$([guid]::NewGuid()).part"
                curl.exe -fsSL --retry 3 $entry.Value.url -o $temp
                if((Get-FileHash $temp).Hash -ne $entry.Value.sha256){throw "Qt source mismatch"}
                Move-Item -LiteralPath $temp -Destination $file
            }
            if((Get-FileHash $file).Hash -ne $entry.Value.sha256){throw "Qt source mismatch"}
        }
        New-Item -ItemType Directory -Path $dest | Out-Null
        Copy-Item "../extensions/folio-chrome-companion","out/seed" $dest -Recurse
        Copy-Item "$build/Folio.exe","$build/pdfium.dll" $dest
        if (!$WithoutOcr) {
            Copy-Item "$build/FolioOCR.exe" $dest
            Copy-Item "$build/ocr" $dest -Recurse
        }
        Install-QtFiles $dest
        $edition=if($WithoutOcr){"lite"}else{"full"}
        python tools/compliance.py $dest $edition out/editor-meta.json
        Get-FileHash "$dest.zip","out/$Release/Qt-6.8.3-sources.zip"
    }
} finally { $env:TEMP=$oldTemp; $env:TMP=$oldTmp; Pop-Location }
