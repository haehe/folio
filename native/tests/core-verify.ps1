#requires -Version 7.3
param([switch]$Stable31,[switch]$Revision3)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$lane="$PWD/out/pair-core"
$stage=if($Stable31){"$lane/stable31"}elseif($Revision3){"$lane/merged-r3"}else{"$lane/native"}
$result=New-Item -ItemType Directory "$lane/qa/verified-$([guid]::NewGuid().ToString('N').Substring(0,8))"
Write-Output $result.FullName
$base=Import-Csv "$lane/R11.1-baseline.csv"
if($Revision3 -or $Stable31){
    $inputs=@(Import-Csv "$stage-input.csv")
    if(Test-Path "$stage-input-math.csv"){$inputs+=Import-Csv "$stage-input-math.csv"}
    $base=foreach($inputFile in $inputs){
        [pscustomobject]@{Path=[IO.Path]::GetRelativePath($stage,$inputFile.Path);SHA256=$inputFile.Hash}
    }
}
$files=@{}
foreach($pattern in 'core/*','session.*','packages.cpp','gateway.*','services.*','companion.*','ocr/*','tests/core-*','tests/roundtrip.cpp','tests/damage.h','tests/durability.h','tests/author.cpp','tests/editor-cases.ts'){
    foreach($file in Get-ChildItem $pattern -File){
        $relative=[IO.Path]::GetRelativePath($PWD.Path,$file.FullName)
        $files[$relative]=(Get-FileHash -LiteralPath $file.FullName).Hash
        if((Get-FileHash -LiteralPath "$stage/$relative").Hash -ne $files[$relative]){throw "Stage is out of date: $relative"}
    }
}
$diff=foreach($row in $base){
    $path=$row.Path
    if((Get-FileHash -LiteralPath "$stage/$path").Hash -eq $row.SHA256){continue}
    if(!$files.ContainsKey($path) -and $path -notin 'out\editor.js','out\editor-cases.js'){throw "Unrelated change in pair-core: $path"}
    $path
}
@($diff)+@($files.Keys | Where-Object {$_ -notin $base.Path}) | Sort-Object | Set-Content "$result/changes.txt"
"PASS $($base.Count) baseline files, $($diff.Count) permitted differences, $($files.Count) backend files match main tree" | Tee-Object "$result/verified.log"
foreach($pattern in 'out/editor*.js','build*/Folio*.exe','build*/corebundle.exe','build*/roundtrip.exe','build*/corecheck.exe','build*/authorcheck.exe','build*/smoke.exe'){
    foreach($file in Get-ChildItem "$stage/$pattern" -File){
        $files[[IO.Path]::GetRelativePath($stage,$file.FullName)]=(Get-FileHash -LiteralPath $file.FullName).Hash
    }
}
$files.Keys | Sort-Object | ForEach-Object {"$($files[$_])  $_"} | Set-Content "$result/SHA256SUMS.txt"
