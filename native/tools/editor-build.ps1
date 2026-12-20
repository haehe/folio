#requires -Version 7.3
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
$prev=$env:NODE_PATH
try{
    if(!(Test-Path ".tools/editor/node_modules/@esbuild/win32-x64/esbuild.exe")){./tools/editor-setup.ps1}
    $env:NODE_PATH="$PWD/.tools/editor/node_modules"
    $esbuild="$env:NODE_PATH/@esbuild/win32-x64/esbuild.exe"
    $flags=@('--bundle','--target=es2021','--format=iife','--platform=browser','--charset=utf8','--minify','--legal-comments=eof','--log-level=warning')
    & $esbuild core/editor.ts @flags --outfile=out/editor.js --metafile=out/editor-meta.json
    & $esbuild tests/editor-cases.ts @flags --tsconfig=tools/tsconfig.json "--alias:node:test=./tests/editor-assert.ts" "--alias:node:assert/strict=./tests/editor-assert.ts" --outfile=out/editor-cases.js
}finally{$env:NODE_PATH=$prev;Pop-Location}
