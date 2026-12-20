#requires -Version 7.3
param([ValidatePattern('^r[0-9]+(\.[0-9]+)*$')][string]$Release='r11.1',[switch]$WithoutOcr)
$ErrorActionPreference="Stop"
$edition=if($WithoutOcr){"lite"}else{"full"}
$pkg=if($WithoutOcr){"Folio-x64-$Release-lite"}else{"Folio-x64-$Release"}
Push-Location (Split-Path $PSScriptRoot)
try {
    . ./env.ps1
    $binary="out/$pkg/Folio.exe"
    & {
        $pe=objdump -p $binary |Select-String "file format|Subsystem|DLL Name"
        if(!($pe -match "pei-x86-64") -or !($pe -match "Windows GUI") -or ($pe -match "Electron|WebEngine|node.dll|onnxruntime|python.*dll")){throw "Unexpected dependencies"}
        $pe | ForEach-Object {$_.Line}
        $zip=[IO.Compression.ZipFile]::OpenRead("$PWD/out/$pkg.zip")
        try {
            $count=0
            $listed=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach($item in $zip.Entries){
                if(!$item.Name){continue}
                $path=$item.FullName.Replace('\','/')
                if(!$path.StartsWith("$pkg/") -or $path -match '/\.\.?/|/Sample/|/native-sample$|:' -or !$listed.Add($path)){throw "Unexpected ZIP entry $path"}
                $stream=$item.Open()
                try{$sha=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))}finally{$stream.Dispose()}
                if((Get-FileHash -LiteralPath ("out/"+$path)).Hash -ne $sha){throw "Digest mismatch $path"}
                $count++
            }
            if(!$listed.Contains("$pkg/Folio.exe") -or !$listed.Contains("$pkg/seed/.chenxi/index.json")){throw "Missing app or seed"}
            if($listed.Contains("$pkg/FolioOCR.exe") -eq [bool]$WithoutOcr){throw "Incorrect OCR edition"}
            foreach($part in @("ocr/onnxruntime.dll","ocr/dml/DirectML.dll","ocr/dml/onnxruntime.dll","ocr/encoder_model.onnx","ocr/decoder_model.onnx","ocr/tokenizer.json")){
                if($listed.Contains("$pkg/$part") -eq [bool]$WithoutOcr){throw "Incorrect edition $part"}
            }
            if(!$listed.Contains("$pkg/folio-chrome-companion/manifest.json") -or ($listed | Where-Object {$_ -match '/profile/'})){throw "Extension missing or local profile shipped"}
            $originalRoot=(Resolve-Path "../extensions/folio-chrome-companion").Path
            $matching=0
            foreach($source in Get-ChildItem -LiteralPath $originalRoot -File -Recurse){
                $relative=[IO.Path]::GetRelativePath($originalRoot,$source.FullName).Replace('\','/')
                $key="$pkg/folio-chrome-companion/$relative"
                if(!$listed.Contains($key) -or (Get-FileHash -LiteralPath $source.FullName).Hash -ne (Get-FileHash -LiteralPath "out/$key").Hash){throw "Extension mismatch $relative"}
                $matching++
            }
            if($matching -ne @($listed|Where-Object {$_ -like "$pkg/folio-chrome-companion/*"}).Count){throw "Unexpected extra extension file"}
            "PASS all $matching extension files byte-identical to original sources"
            "PASS $count ZIP entries match local files by SHA-256; extension present; no Sample or profile"
        }finally{$zip.Dispose()}
        foreach($f in @($binary,"out/$pkg.zip")){"$f $((Get-Item $f).Length) bytes $((Get-FileHash $f).Hash)"}
    } | Tee-Object -FilePath "out/$edition-verify-$Release.log"
}finally{Pop-Location}
