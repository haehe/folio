#requires -Version 7.3
# Out-of-tree portable release candidate. Only include inventoried runtime
# dependencies, the two freshly built application files and the artificial seed.
param([Parameter(Mandatory)][ValidatePattern('^rc-[0-9a-f]{8}$')][string]$Id,[switch]$Retest)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$lane="$PWD/out/pair-core"
$stage="$lane/stable31"
$base=if($Retest){(Get-Item -LiteralPath "$lane/$Id").FullName}else{(New-Item -ItemType Directory "$lane/$Id").FullName}
$run=if($Retest){"$Id-$([guid]::NewGuid().ToString('N').Substring(0,8))"}else{$Id}
$qa=(New-Item -ItemType Directory "$lane/qa/$run").FullName
Write-Output $qa
$env:TEMP=$env:TMP=(New-Item -ItemType Directory "$qa/tmp").FullName
$env:QT_FORCE_STDERR_LOGGING='1'
$env:FOLIO_TEST_LIFECYCLE='1'
$env:QT_QUICK_BACKEND=$env:QT_QPA_PLATFORM=$env:QT_QPA_GENERIC_PLUGINS=$env:FOLIO_INJECT=$null
$source=Get-Content -Encoding utf8 -Raw "$lane/native/tests/portable.ps1"
if(!('FolioTestWindow' -as [type])){
    $helper=$source.Substring($source.IndexOf('using System;'))
    Add-Type -TypeDefinition $helper.Substring(0,$helper.IndexOf("'@"))
}
foreach($flavor in 'lite','OCR'){
    $name="Folio-R11.1-r3.1-core4-$flavor"
    if($Retest){
        $files=Import-Csv -LiteralPath "$lane/qa/$Id/files-$flavor.csv"
        $zip="$base/$name.zip"
        $ref=Get-Content -LiteralPath "$lane/qa/$Id/$flavor.log" -First 1
        if(!$ref.EndsWith((Get-FileHash -LiteralPath $zip).Hash)){throw 'Wrong ZIP'}
        foreach($f in $files){
            if((Get-FileHash -LiteralPath "$base/$name/$($f.File)").Hash -ne $f.Sha256){throw 'Changed runtime'}
        }
    }else{
    $dir=(New-Item -ItemType Directory "$base/$name").FullName
    $pkg=if($flavor -eq 'lite'){'1219-174007-501'}else{'1219-173955-008'}
    $build=if($flavor -eq 'lite'){'build'}else{'build-ocr'}
    $src=[IO.Path]::GetFullPath("$PWD/out/pair-ui/Folio-R11.1-UI-r3.1-$flavor")
    $manifest=Import-Csv -LiteralPath "$PWD/out/pair-ui/qa/package-$pkg/files.csv"
    $files=foreach($item in $manifest){
        $file=$item.File
        if($file -match '(?i)^(?:profile|Sample|out|tests)\\|(^|\\)(?:libobserver|Qt6Test)\.dll|(^|\\)\.\.(\\|$)' -or [IO.Path]::IsPathRooted($file)){throw "Not runtime $file"}
        $original=[IO.Path]::GetFullPath("$src/$file")
        if(!$original.StartsWith($src+'\') -or (Get-FileHash -LiteralPath $original).Hash -ne $item.Sha256){throw "Unexpected reference $file"}
        $inputFile=if($file -in 'Folio.exe','FolioOCR.exe'){"$stage/$build/$file"}else{$original}
        $dest="$dir/$file"
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $dest))
        [IO.File]::Copy($inputFile,$dest,$false)
        $hash=(Get-FileHash -LiteralPath $dest).Hash
        if($hash -ne (Get-FileHash -LiteralPath $inputFile).Hash){throw "Copy failed $file"}
        [pscustomobject]@{File=$file;Bytes=(Get-Item -LiteralPath $dest).Length;Sha256=$hash}
    }
    if($files.Count -lt 100 -or ('Folio.exe' -notin $files.File) -or (($flavor -eq 'OCR') -ne ('FolioOCR.exe' -in $files.File))){throw 'Bad manifest'}
    $files | Export-Csv "$qa/files-$flavor.csv" -NoTypeInformation
    $zip="$base/$name.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory($dir,$zip,[IO.Compression.CompressionLevel]::Fastest,$true)
    }
    $unpack=(New-Item -ItemType Directory "$qa/unpack-$flavor").FullName
    [IO.Compression.ZipFile]::ExtractToDirectory($zip,$unpack)
    $trial="$unpack/$name"
    if(@(Get-ChildItem -LiteralPath $trial -Force -File -Recurse).Count -ne $files.Count){throw 'Unexpected ZIP contents'}
    foreach($file in $files){
        if((Get-FileHash -LiteralPath "$trial/$($file.File)").Hash -ne $file.Sha256){throw "Unpack failed $($file.File)"}
    }
    $exe=[IO.Path]::GetFullPath("$trial/Folio.exe")
    $log="$qa/$flavor.log"
    $err="$qa/$flavor-stderr.log"
    "verified files $($files.Count) EXE $((Get-FileHash $exe).Hash) ZIP $((Get-FileHash $zip).Hash)" | Tee-Object $log
    foreach($round in 1..2){
        $flags=if($round -eq 1){'--copy','seed','trial-vault'}else{'--vault','trial-vault'}
        $err="$qa/$flavor-$round-stderr.log"
        $p=Start-Process -FilePath $exe -WorkingDirectory $trial -ArgumentList $flags -WindowStyle Hidden -PassThru -RedirectStandardError $err
        try{
            $caption=''
            $path=$null
            for($attempt=0;$attempt -lt 100 -and !$p.HasExited;$attempt++){
                $p.Refresh()
                $path=$p.Path
                if($path){break}
                Start-Sleep -Milliseconds 30
            }
            "pid=$($p.Id) attempt=$attempt exited=$($p.HasExited) path=$path" | Tee-Object $log -Append
            if($p.HasExited -or $path -ne $exe){throw 'Target unavailable or unexpected image'}
            for($i=0;$i -lt 150 -and !$p.HasExited;$i++){
                Start-Sleep -Milliseconds 100
                $caption=[FolioTestWindow]::Find($p,$false)
                if($caption -like '*Transformer*'){break}
            }
            if($p.HasExited -or $caption -notlike '*Transformer*'){throw 'Unexpected test window'}
            [FolioTestWindow]::LayoutOffscreen($p)
            if(!(Test-Path "$trial/trial-vault/.chenxi/native-sample")){throw 'No isolated vault'}
            [void][FolioTestWindow]::Find($p,$true)
            if(!$p.WaitForExit(15000) -or $p.ExitCode -ne 0){throw 'Unexpected app exit'}
        }finally{
            if(!$p.HasExited){"driver terminated pid=$($p.Id)" | Add-Content -LiteralPath $log;$p.Kill();$p.WaitForExit()}
            "observed exit=$($p.ExitCode)" | Add-Content -LiteralPath $log
        }
        if(!(Select-String -LiteralPath $err -SimpleMatch 'Event loop stopping') -or
           !(Select-String -LiteralPath $err -SimpleMatch 'Close requested') -or
           (Select-String -LiteralPath $err -Pattern 'qrc:/qml/|ReferenceError|TypeError|Session error|Scene graph failed')){throw "Unexpected diagnostics in $err"}
        foreach($file in $files | Where-Object {$_.File.StartsWith('seed\')}){
            if((Get-FileHash -LiteralPath "$trial/trial-vault/$($file.File.Substring(5))").Hash -ne $file.Sha256){throw 'Seed copy differs'}
        }
        "PASS $flavor actual ZIP round=$round pid=$($p.Id) exit=$($p.ExitCode) seed preserved" | Tee-Object $log -Append
    }
}
