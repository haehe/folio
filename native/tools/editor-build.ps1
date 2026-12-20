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
    # Keep the pure release selection rules, exclude Electron installation and filesystem calls.
    $updater=Get-Content -Raw -Encoding utf8 ../electron/updater.cjs
    $first=$updater.IndexOf('function parseSemver(')
    $last=$updater.IndexOf('function applyMirrorBaseUrl(')
    if ($first -lt 0 -or $last -lt $first){throw "Unknown updater source"}
    "const GITHUB_RELEASES_URL='https://github.com/haehe/folio/releases'`n"+$updater.Substring($first,$last-$first)+"`nexport {pickLatestRelease,compareSemver}" | Set-Content out/releases.js -Encoding utf8
    & $esbuild core/editor.ts @flags --outfile=out/editor.js --metafile=out/editor-meta.json
    & $esbuild tests/editor-cases.ts @flags --tsconfig=tools/tsconfig.json "--alias:node:test=./tests/editor-assert.ts" "--alias:node:assert/strict=./tests/editor-assert.ts" --outfile=out/editor-cases.js
}finally{$env:NODE_PATH=$prev;Pop-Location}
