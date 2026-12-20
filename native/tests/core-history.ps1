#requires -Version 7.3
param([Parameter(Mandatory)][ValidatePattern('^incident-[0-9a-f]{8}$')][string]$Root,
      [ValidateSet('r5-lite','r11','new-lite','new-ocr')][string]$Version='r5-lite',
      [ValidateRange(1,90)][int]$Cycles=1,[string]$Scenario='normal',[switch]$Fast,[switch]$Setup,[switch]$DefaultRenderer,
      [ValidateSet('combined','shipped','stable31')][string]$Build='combined',[ValidateRange(5,7200)][int]$Seconds=600)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$lane="$PWD/out/pair-core"
$d="$lane/$Root"
$env:TEMP=$env:TMP="$lane/tmp"
$base="$d/Folio-x64-$Version"
$exe="$base/Folio.exe"
if($Setup){
    . ./env.ps1
    $src="$d/observer"
    if(!(Test-Path $src)){New-Item -ItemType Directory $src | Out-Null}
    Copy-Item tests/core-observer.cpp,tests/core-replay.h,tests/core-soak.h $src
    Copy-Item tests/core-observer.cmake "$src/CMakeLists.txt"
    '{"Keys":["folioaudit"]}' | Set-Content "$src/plugin.json"
    $original=Get-Content -Encoding utf8 "$lane/native/tests/interaction.h" -Raw
    $original.Substring(0,$original.IndexOf('const auto a=parts()[0]')).Replace('QTemporaryDir dir(QDir("out").absoluteFilePath("interaction-XXXXXX"));','QTemporaryDir dir(QDir("out").absoluteFilePath("interaction-XXXXXX"));dir.setAutoRemove(false);').Replace('click("newCard");type("终点")','inject();click("newCard");type("终点")').Replace('click("save");QTest::qWait(280);','aroundSave();QTest::qWait(280);').Replace('if(parts().size()!=2){dir.setAutoRemove(false);shot("second-write-failure");}','if(scenario.startsWith("unwind-")){prepareUnwind(dir);}else if(parts().size()!=2){dir.setAutoRemove(false);shot("second-write-failure");}') | Set-Content -Encoding utf8 "$src/operations.h"
    $PSNativeCommandUseErrorActionPreference=$true
    cmake -S $src -B "$src/build" -G Ninja -DCMAKE_BUILD_TYPE=Release
    cmake --build "$src/build"
    if(!(Test-Path $base)){
        if($Version -like 'new-*'){
            $bin=if($Version -eq 'new-ocr'){"$lane/merged/build-ocr"}else{"$lane/merged/build"}
            if($Build -eq 'shipped'){
                $flavor=if($Version -eq 'new-ocr'){'OCR'}else{'lite'}
                $bin="$PWD/out/pair-ui/Folio-R11.1-UI-r3.1-$flavor"
            }elseif($Build -eq 'stable31'){$bin=$bin.Replace('/merged/','/stable31/')}
            New-Item -ItemType Directory $base|Out-Null
            Copy-Item "$bin/Folio.exe","$bin/*.dll" $base
            foreach($part in 'seed','res','platforms','qml','imageformats','iconengines','generic'){
                Copy-Item -LiteralPath "$bin/$part" -Destination $base -Recurse
            }
            if($Version -eq 'new-ocr'){
                Copy-Item "$bin/FolioOCR.exe" $base
                Copy-Item "$bin/ocr" $base -Recurse
            }
        }else{
            [IO.Compression.ZipFile]::ExtractToDirectory("$PWD/out/Folio-x64-$Version.zip",$d)
        }
    }
    Copy-Item "$src/build/libobserver.dll" "$base/generic/"
    Copy-Item "$qt/bin/Qt6Test.dll" $base
    Copy-Item "$qt/plugins/platforms/qoffscreen.dll" "$base/platforms/"
    return
}
if(!(Test-Path "$base/generic/libobserver.dll")){throw 'Missing observer'}
$trial=(New-Item -ItemType Directory "$d/$Version-$([guid]::NewGuid().ToString('N').Substring(0,8))").FullName
$trial
New-Item -ItemType Directory "$trial/out","$trial/tmp"|Out-Null
$env:QT_QPA_GENERIC_PLUGINS='folioaudit'
$env:FOLIO_AUDIT='1'
$env:TEMP=$env:TMP="$trial/tmp"
$env:FOLIO_TEST_LIFECYCLE='1'
$env:QT_FORCE_STDERR_LOGGING='1'
$env:QT_QUICK_BACKEND=if($DefaultRenderer){$null}else{'software'}
$env:QSG_INFO='1'
$env:FOLIO_CASE=$env:FOLIO_FRAME_TRACE=$env:QT_QPA_PLATFORM=$env:QT_SCALE_FACTOR=$null
$env:FOLIO_INJECT=$Scenario
$env:FOLIO_SOAK_SECONDS=[string]$Seconds
$copy="$trial/out/working"
Copy-Item -LiteralPath "$base/seed" -Destination "$trial/out/seed" -Recurse
$old=$Version -eq 'r5-lite'
$reload=$old -or $Scenario.StartsWith('reload')
if(!$reload){
    $env:FOLIO_CASE=$Scenario
    $env:QT_QPA_PLATFORM='offscreen'
    $env:QT_QPA_FONTDIR="$env:WINDIR/Fonts"
    $env:QT_SCALE_FACTOR='1.5'
}
$source=Get-Content -Encoding utf8 -Raw "$lane/native/tests/portable.ps1"
if(!('FolioTestWindow' -as [type])){
    $helper=$source.Substring($source.IndexOf('using System;'))
    Add-Type -TypeDefinition $helper.Substring(0,$helper.IndexOf("'@"))
}
function Write-TrialStep([string]$Value){
    "$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $Value" | Add-Content -LiteralPath "$trial/driver.log"
}
function Find-TrialControl([string]$Name){
    $cond=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$Name)
    for($attempt=0;$attempt -lt 42;$attempt++){
        if($p.HasExited){throw "Process exited while waiting for $Name"}
        $f=$el.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)
        if($f){return $f}
        Start-Sleep -Milliseconds 85
    }
    throw "Control missing $Name"
}
function Invoke-TrialControl([string]$Name,[int]$Pause=0){
    $control=Find-TrialControl $Name
    Write-TrialStep "invoke $Name"
    $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Write-TrialStep "returned $Name exited=$($p.HasExited)"
    if($Pause){Start-Sleep -Milliseconds $Pause}
}
$hash=(Get-FileHash -LiteralPath $exe).Hash
if($old -and $hash -ne 'D250AC816D09EF4D28532D5285393F6350C064D3A5E86B127777C57CDAE2E278'){throw 'Wrong R5'}
if($Version -eq 'r11' -and $hash -ne '1457D21773E8CD5938225B67DA6AFF3484F489E47FAEB7D27BEB51B280ED4E73'){throw 'Wrong R11'}
$p=Start-Process -FilePath $exe -WorkingDirectory $trial -ArgumentList '--copy','out/seed','out/working' -WindowStyle Hidden -PassThru -RedirectStandardError "$trial/stderr.log"
Write-TrialStep "started pid=$($p.Id) version=$Version scenario=$Scenario SHA256=$hash"
try{
    for($i=0;$i -lt 140 -and !$p.HasExited;$i++){
        Start-Sleep -Milliseconds 80
        if(Test-Path "$trial/events.log"){break}
    }
    if(!(Test-Path "$trial/events.log") -or $p.Path -ne [IO.Path]::GetFullPath($exe)){throw 'Startup failure or observer missing'}
    if(!$reload){
        if(!$p.WaitForExit($(if($Scenario -eq 'soak'){1000*($Seconds+90)}else{130000}))){throw 'Replay timeout'}
        if($p.ExitCode -ne 0){throw "Replay returned $($p.ExitCode)"}
        Write-TrialStep "PASS replay $Scenario";return
    }
    for($i=0;$i -lt 80 -and !$p.HasExited;$i++){
        Start-Sleep -Milliseconds 100
        $caption=[FolioTestWindow]::Find($p,$false)
        if($caption -like '拾序 Folio*'){break}
    }
    if($caption -notlike '*Transformer*'){throw 'No test window'}
    Start-Sleep -Milliseconds 560
    [FolioTestWindow]::LayoutOffscreen($p)
    $w,$h=[FolioTestWindow]::Size()
    Write-TrialStep "window $w x $h"
    Add-Type -AssemblyName UIAutomationClient
    $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
    if($old){
        $dy=if($h -le 870){-6}else{0}
        $rail=[math]::Round([math]::Min(262,[math]::Max(218,$w*.148)))
        [FolioTestWindow]::Click($p,105,($dy+544))
        [FolioTestWindow]::Click($p,108,($dy+636))
        $controls=$el.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        if(@($controls | Where-Object {$_.Current.Name -eq '引用到《灵感收集箱》'}).Count -ne 5){throw 'No cite buttons'}
        [FolioTestWindow]::Click($p,($rail-31),($dy+346))
        if([IO.File]::ReadAllText("$copy/documents/inbox.md") -notmatch 'chenxi:reference position-quote '){throw 'No reference'}
        Write-TrialStep 'tag and cite committed'
    }
    foreach($i in 1..$Cycles){
        $name="外部测试标题$i"
        Write-TrialStep "external edit $i"
        [IO.File]::WriteAllText("$copy/documents/observer.md",("# "+$name+[char]10+[char]10+"独立文件"))
        if($old){
            $delay=if($Fast){0}else{360}
            Invoke-TrialControl "文件已在外部修改，查看并重新载入" $delay
            Invoke-TrialControl "重新载入" $delay
        }
        [void](Find-TrialControl $name)
        if(!$Fast){Start-Sleep -Milliseconds 450}
        Invoke-TrialControl "新建碎片"
        [void](Find-TrialControl "碎片标题")
        if($old){Invoke-TrialControl "取消"}
        else{Invoke-TrialControl "关闭书写页"}
        if($p.HasExited){throw 'Premature exit during edit'}
        Write-TrialStep "PASS cycle $i"
    }
} catch {
    Write-TrialStep "FAIL $($_.Exception.Message) exited=$($p.HasExited)"
    throw
} finally {
    if($p.HasExited -and $reload){Write-TrialStep "observed pre-cleanup exit=$($p.ExitCode)"}
    if(!$p.HasExited){
        Write-TrialStep 'driver requested WM_CLOSE'
        [void][FolioTestWindow]::Find($p,$true)
        if(!$p.WaitForExit(7000)){
            Write-TrialStep 'driver forced stop after timeout'
            $p.Kill();$p.WaitForExit()
        }
    }
    $p.WaitForExit()
    Write-TrialStep "exit=$($p.ExitCode)"
    if($p.ExitCode -ne 0){throw "Exit $($p.ExitCode) in $trial"}
    if($reload -and !(Select-String -Path "$trial/events.log" -Pattern 'aboutToQuit')){throw 'Unverified exit'}
}
