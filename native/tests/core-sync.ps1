#requires -Version 7.3
param([switch]$Ocr,[switch]$Rules,[switch]$Combined,[switch]$Stable31,[switch]$Revision3)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Set-Location (Split-Path $PSScriptRoot)
. ./env.ps1
$lane="$PWD/out/pair-core"
$stage=if($Stable31){"$lane/stable31"}elseif($Revision3){"$lane/merged-r3"}elseif($Combined){"$lane/merged"}else{"$lane/native"}
if(($Stable31 -or $Combined -or $Revision3) -and !(Test-Path $stage)){
    # Freeze UI once. Subsequent syncs intentionally update only backend files.
    New-Item -ItemType Directory $stage,"$stage/core","$stage/ocr","$stage/tests"|Out-Null
    Copy-Item "$lane/native/out" $stage -Recurse
    Copy-Item -LiteralPath qml -Destination $stage -Recurse
    Copy-Item main.cpp,windowplacement.h,render.h,render.cpp,CMakeLists.txt,folio.rc $stage
    if(Test-Path mathlayout.h){Copy-Item mathlayout.h $stage}
    Get-ChildItem tests -File | Copy-Item -Destination "$stage/tests"
    Get-ChildItem $stage -File -Recurse | Get-FileHash | Select-Object Hash,Path | Export-Csv "$stage-input.csv" -NoTypeInformation
}
$env:TEMP=$env:TMP="$lane/tmp"
if(!(Test-Path "$lane/R11.1-baseline.csv")){throw 'Missing pair-core baseline'}
foreach($pattern in 'core/*','session.*','packages.cpp','gateway.*','services.*','companion.*','ocr/*','tests/core-*','tests/roundtrip.cpp','tests/damage.h','tests/durability.h','tests/author.cpp','tests/editor-cases.ts'){
    foreach($file in Get-ChildItem $pattern -File){
        $dest=Join-Path $stage (Resolve-Path $file -Relative)
        if(!(Test-Path $dest) -or (Get-FileHash $dest).Hash -ne (Get-FileHash $file).Hash){Copy-Item -LiteralPath $file.FullName -Destination $dest}
    }
}
if($Rules){
    $env:NODE_PATH="$PWD/.tools/editor/node_modules"
    $esbuild="$env:NODE_PATH/@esbuild/win32-x64/esbuild.exe"
    $flags=@('--bundle','--target=es2021','--format=iife','--platform=browser','--charset=utf8','--minify','--legal-comments=eof','--log-level=warning')
    & $esbuild core/editor.ts @flags "--outfile=$stage/out/editor.js"
    & $esbuild tests/editor-cases.ts @flags --tsconfig=tools/tsconfig.json "--alias:node:test=./tests/editor-assert.ts" "--alias:node:assert/strict=./tests/editor-assert.ts" "--outfile=$stage/out/editor-cases.js"
}
$build=if($Ocr){"$stage/build-ocr"}else{"$stage/build"}
$targets=@('Folio','smoke','roundtrip','authorcheck')
if(Test-Path "$stage/tests/core-session.cpp"){
    cmake -S $stage -B $build -G Ninja -DCMAKE_BUILD_TYPE=Release "-DDEPS=$PWD/.tools" "-DFOLIO_OCR=$(if($Ocr){'ON'}else{'OFF'})" "-DCMAKE_PROJECT_INCLUDE=$stage/tests/core-tests.cmake"
    $targets+='corecheck','corebundle','corefault'
}
if($Ocr){$targets+='FolioOCR'}
cmake --build $build --parallel 4 --target @targets
