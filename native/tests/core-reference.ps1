#requires -Version 7.3
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Set-Location (Split-Path $PSScriptRoot)
. ./env.ps1
$lane="$PWD/out/pair-core"
$env:TEMP=$env:TMP="$lane/tmp"
$run=New-Item -ItemType Directory "$lane/qa/reference-$([guid]::NewGuid().ToString('N').Substring(0,8))"
Write-Output $run.FullName
# Only redirect temp and retain the source module's URL for its relative imports.
$uri=([uri](Resolve-Path tests/reference.mjs).Path).AbsoluteUri
$prefix=([uri]($run.FullName+"/tmp-")).AbsoluteUri
$root=([uri]((Resolve-Path ../tests).Path+"/")).AbsoluteUri
(Get-Content tests/reference.mjs -Raw).Replace("import('../../tests/","import('$root").Replace("'../out/legacy-'","'$prefix'").Replace("import.meta.url","'$uri'") | Set-Content -Encoding utf8 "$run/reference.mjs"
node --disable-warning=ExperimentalWarning "$run/reference.mjs" --extended 2>&1 | Tee-Object "$run/reference.log" | Select-Object -Last 9
