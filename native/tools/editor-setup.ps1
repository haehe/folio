#requires -Version 7.3
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot)
try{
    New-Item -ItemType Directory -Force -Path .tools/cache | Out-Null
    $file=".tools/cache/quickjs-ng-0.11.0.tar.gz"
    if(!(Test-Path $file)){
        curl.exe -fsSL --retry 3 "https://codeload.github.com/quickjs-ng/quickjs/tar.gz/refs/tags/v0.11.0" -o $file
    }
    if((Get-FileHash $file).Hash -ne "B456E6AA05522EED9CBF9DEC1E947BA1BA6578FD09386391E581339DDABAA641"){throw "QuickJS digest mismatch"}
    if(!(Test-Path .tools/quickjs-0.11.0/quickjs.c)){tar -xf $file -C .tools}
    $packages=(Get-Content ../package-lock.json -Raw |ConvertFrom-Json -AsHashtable).packages
    foreach($name in @('@esbuild/win32-x64','@cortex-js/compute-engine','complex.js','@arnog/colors','katex','react')){
        $record=$packages["node_modules/$name"]
        $archive=".tools/cache/"+$name.Replace('/','-')+"-"+$record.version+".tgz"
        if(!(Test-Path $archive)){curl.exe -fsSL --retry 3 $record.resolved -o $archive}
        $hash="sha512-"+[Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([IO.File]::ReadAllBytes("$PWD/$archive")))
        if($hash -cne $record.integrity){throw "Archive digest mismatch $name"}
        $dest=".tools/editor/node_modules/$name"
        if(!(Test-Path "$dest/package.json")){
            New-Item -ItemType Directory -Force -Path $dest|Out-Null
            tar -xf $archive -C $dest --strip-components=1
        }
    }
}finally{Pop-Location}
