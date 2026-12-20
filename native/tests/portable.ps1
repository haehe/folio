#requires -Version 7.3
param([ValidatePattern('^r[0-9]+(\.[0-9]+)*$')][string]$Release='r11.1',[switch]$WithoutOcr,[switch]$BundleAudit,[switch]$WriterAudit,[switch]$ChromeAudit,[switch]$StudyAudit,[switch]$PairingAudit,[switch]$PrefsAudit,[switch]$ToggleAudit,[switch]$ClockAudit,[switch]$Audit,[switch]$FromBuild,[switch]$BaselineR5,[switch]$ExportAudit,[switch]$DamageAudit,[switch]$FormulaAudit,[ValidateRange(0,100)][int]$ReloadCycles=0)
$ErrorActionPreference = "Stop"
$name=if($BaselineR5){"Folio-x64-r5"}else{"Folio-x64-$Release"}
if($WithoutOcr){$name+="-lite"}
if($ReloadCycles){$Audit=$true}
if($PairingAudit){$StudyAudit=$true}
if($ToggleAudit){$PrefsAudit=$true}
$here=Join-Path (Split-Path $PSScriptRoot) "out"
$trial=Join-Path $here ("launch-"+[guid]::NewGuid())
if($ChromeAudit){
    $py=Join-Path (Split-Path (Get-Command playwright.exe).Source) "python.exe"
    if(!(Test-Path $py)){throw "Missing Python Playwright test runtime"}
}
if($FromBuild){
    $build=if($WithoutOcr){"build-lite"}else{"build"}
    $binaryDir=Join-Path (Split-Path $PSScriptRoot) $build
    New-Item -ItemType Directory -Path "$trial/$name" | Out-Null
    if($ChromeAudit){Copy-Item "$PSScriptRoot/../../extensions/folio-chrome-companion" "$trial/$name" -Recurse}
    Copy-Item "$binaryDir/*.dll","$binaryDir/Folio.exe" "$trial/$name/"
    foreach($leaf in @("generic","iconengines","imageformats","networkinformation","platforms","qml","res","seed","tls")){
        Copy-Item -LiteralPath "$binaryDir/$leaf" -Destination "$trial/$name/" -Recurse
    }
    if(!$WithoutOcr){Copy-Item "$binaryDir/ocr","$binaryDir/FolioOCR.exe" "$trial/$name/" -Recurse}
}else{[System.IO.Compression.ZipFile]::ExtractToDirectory("$here/$name.zip",$trial)}
$exe=Join-Path $trial "$name/Folio.exe"
$source=Join-Path $trial "fixture"
$copy=Join-Path $trial "测试副本"
Copy-Item -LiteralPath "$trial/$name/seed" -Destination $source -Recurse
# Valid single-page document with a 32 MiB uncompressed comments stream.
$big="$source/assets/size-test.pdf"
$stream=[IO.File]::Create($big)
function Write-AsciiBytes([string]$value) {
    $bytes=[Text.Encoding]::ASCII.GetBytes($value)
    $stream.Write($bytes,0,$bytes.Length)
}
try{
    $offsets=@()
    Write-AsciiBytes "%PDF-1.4`n"
    foreach($entry in @('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj','2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj','3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << >> /Contents 4 0 R >> endobj')){
        $offsets+=$stream.Position
        Write-AsciiBytes "$entry`n"
    }
    $offsets+=$stream.Position
    Write-AsciiBytes "4 0 obj << /Length 33554432 >> stream`n"
    $bytes=[Text.Encoding]::ASCII.GetBytes(("%"+(" " * 1022)+"`n")*1024)
    for($i=0;$i -lt 32;$i++){$stream.Write($bytes,0,$bytes.Length)}
    Write-AsciiBytes "endstream`nendobj`n"
    $xref=$stream.Position
    Write-AsciiBytes "xref`n0 5`n0000000000 65535 f `n"
    foreach($offset in $offsets){Write-AsciiBytes ("{0:0000000000} 00000 n `n" -f $offset)}
    Write-AsciiBytes "trailer << /Root 1 0 R /Size 5 >>`nstartxref`n$xref`n%%EOF`n"
}finally{$stream.Dispose()}

# MainWindowTitle ignores windows started with SW_HIDE. Inspect only the test process.
if(!("FolioTestWindow" -as [type])){Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Text;
using System.Runtime.InteropServices;
public static class FolioTestWindow {
    public static IntPtr Window;
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w,IntPtr after,int x,int y,int cx,int cy,uint flags);
    public static void LayoutOffscreen(Process p){
        uint owner;GetWindowThreadProcessId(Window,out owner);
        if(owner!=p.Id || p.HasExited)throw new Exception("Wrong process");
        // Realize the scene without activation or desktop input, outside the monitor area.
        SetWindowPos(Window,IntPtr.Zero,-24000,-23000,0,0,0x55);
        System.Threading.Thread.Sleep(750);
    }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rect r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    struct Rect { public int l,t,r,b; }
    public static int[] Size(bool physical=false){
        IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{
            Rect r;GetClientRect(Window,out r);
            double factor=physical?1:96.0/GetDpiForWindow(Window);
            return new int[]{(int)Math.Round(r.r*factor),(int)Math.Round(r.b*factor)};
        }finally{SetThreadDpiAwarenessContext(old);}
    }
    // Only the private process launched above receives test input.
    struct ClientPoint { public int x,y; }
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w,ref ClientPoint pt);
    public static void ClickElement(Process p,double left,double top,double width,double height){
        IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{
            var pt=new ClientPoint();
            if(!ClientToScreen(Window,ref pt))throw new Exception("Missing client area");
            double scale=GetDpiForWindow(Window)/96.0;
            Click(p,(int)Math.Round((left+width/2-pt.x)/scale),(int)Math.Round((top+height/2-pt.y)/scale));
        }finally{SetThreadDpiAwarenessContext(old);}
    }
    public static void Click(Process p,int x,int y){
        uint owner;GetWindowThreadProcessId(Window,out owner);
        if(owner!=p.Id||p.HasExited)throw new Exception("Wrong process");
        var size=Size();
        if(x<0||y<0||x>=size[0]||y>=size[1])throw new Exception("Outside window");
        double dpi=GetDpiForWindow(Window)/96.0;
        var pos=(IntPtr)((int)Math.Round(x*dpi)+((int)Math.Round(y*dpi)<<16));
        PostMessage(Window,0x200,IntPtr.Zero,pos);System.Threading.Thread.Sleep(100);
        PostMessage(Window,0x201,(IntPtr)1,pos);System.Threading.Thread.Sleep(80);
        PostMessage(Window,0x202,IntPtr.Zero,pos);System.Threading.Thread.Sleep(520);
    }
    public static void Drag(Process p,int x,int y,int dx,int dy){
        uint owner;GetWindowThreadProcessId(Window,out owner);
        if(owner!=p.Id||p.HasExited)throw new Exception("Wrong process");
        var size=Size();
        double dpi=GetDpiForWindow(Window)/96.0;
        for(int i=0;i<=14;i++){
            int px=x+dx*i/14,py=y+dy*i/14;
            if(px<0||py<0||px>=size[0]||py>=size[1])throw new Exception("Outside window");
            var pos=(IntPtr)((int)Math.Round(px*dpi)+((int)Math.Round(py*dpi)<<16));
            PostMessage(Window,0x200,i==0?IntPtr.Zero:(IntPtr)1,pos);
            if(i==0)PostMessage(Window,0x201,(IntPtr)1,pos);
            if(i==14)PostMessage(Window,0x202,IntPtr.Zero,pos);
            System.Threading.Thread.Sleep(34);
        }
        System.Threading.Thread.Sleep(650);
    }
    private delegate bool Visit(IntPtr handle, IntPtr param);
    [DllImport("user32.dll")] private static extern bool EnumThreadWindows(int thread,Visit callback,IntPtr extra);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr wnd,StringBuilder title,int count);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr wnd,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Visit callback,IntPtr extra);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr w);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,StringBuilder value,int n);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr w,uint msg,IntPtr n,string value);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr w,uint msg,IntPtr n,StringBuilder value);
    public static string ExportDirectory(Process p,IntPtr picker,string directory){
        var controls=new StringBuilder();
        IntPtr input=IntPtr.Zero;
        EnumChildWindows(picker,(h,payload)=>{
            var cls=new StringBuilder(128);
            GetClassName(h,cls,128);
            if(cls.ToString()!="Edit")return true;
            int id=GetDlgCtrlID(h),parent=GetDlgCtrlID(GetParent(h)),host=GetDlgCtrlID(GetParent(GetParent(h)));
            controls.Append(" Edit "+id+"/"+parent+"/"+host);
            if(id==1148||parent==1148||host==1148||id==1152||parent==1152||host==1152)input=h;
            return true;
        },IntPtr.Zero);
        uint owner;GetWindowThreadProcessId(input,out owner);
        if(input==IntPtr.Zero||p.HasExited||owner!=p.Id)throw new Exception("No folder input on private picker"+controls);
        SendMessage(input,0xC,IntPtr.Zero,directory);
        System.Threading.Thread.Sleep(240);
        var value=new StringBuilder(2048);
        SendMessage(input,0xD,(IntPtr)2048,value);
        if(value.ToString()!=directory)throw new Exception("Folder picker did not accept the test path");
        return controls.ToString();
    }
    public static void ConfirmFolder(Process p, IntPtr picker){
        IntPtr confirm=IntPtr.Zero;
        EnumChildWindows(picker,(h,payload)=>{
            var cls=new StringBuilder(128);
            GetClassName(h,cls,128);
            if(cls.ToString()=="Button"&&GetDlgCtrlID(h)==1)confirm=h;
            return true;
        },IntPtr.Zero);
        uint owner;GetWindowThreadProcessId(confirm,out owner);
        if(confirm==IntPtr.Zero||p.HasExited||owner!=p.Id)throw new Exception("No IDOK button in test picker");
        PostMessage(confirm,0x00F5,IntPtr.Zero,IntPtr.Zero);
    }
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    public static IntPtr Picker(Process p,bool image=false){
        p.Refresh();
        IntPtr picker=IntPtr.Zero;
        foreach(ProcessThread thread in p.Threads){
            EnumThreadWindows(thread.Id,(h,payload)=>{
                var title=new StringBuilder(512);
                GetWindowText(h,title,512);
                if(image){
                    var cls=new StringBuilder(128);
                    GetClassName(h,cls,128);
                    if(cls.ToString()!="#32770")return true;
                }else if(title.ToString()!="选择导出位置，将新建文档文件夹")return true;
                uint owner;GetWindowThreadProcessId(h,out owner);
                if(owner!=p.Id||p.HasExited)return true;
                picker=h;
                SetWindowPos(h,IntPtr.Zero,-23500,-22600,0,0,0x15);
                return false;
            },IntPtr.Zero);
            if(picker!=IntPtr.Zero)break;
        }
        return picker;
    }
    public static string Find(Process p,bool close) {
        string caption="";
        foreach(ProcessThread thread in p.Threads){
            EnumThreadWindows(thread.Id,(h,payload)=>{
                var text=new StringBuilder(512);
                GetWindowText(h,text,512);
                if(text.ToString().StartsWith("拾序 Folio")&&text.ToString().Contains(" — ")){
                    Window=h;
                    caption=text.ToString();
                    if(close)PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);
                    return false;
                }
                return true;
            },IntPtr.Zero);
            if(caption.Length>0)break;
        }
        return caption;
    }
}
'@
}
function Test-PortableWindow([string]$arguments,[string]$stage){
    function Save-FolioWindow([string]$tag){
        if($p.HasExited -or $p.Path -ne [IO.Path]::GetFullPath($exe) -or !(Test-Path "$copy/.chenxi/native-sample")){throw "Window guard"}
        Add-Type -AssemblyName System.Drawing
        $cw,$ch=[FolioTestWindow]::Size($true)
        $bmp=[Drawing.Bitmap]::new($cw,$ch)
        $graphics=[Drawing.Graphics]::FromImage($bmp)
        try{
            for($frame=0;$frame -lt 10;$frame++){
                if($p.HasExited){throw "Test process exited before capture"}
                $dc=$graphics.GetHdc()
                try{$ok=[FolioTestWindow]::PrintWindow([FolioTestWindow]::Window,$dc,3)}finally{$graphics.ReleaseHdc($dc)}
                $colors=[Collections.Generic.HashSet[int]]::new()
                for($y=13;$y -lt $ch -and $colors.Count -lt 12;$y+=31){
                    for($x=21;$x -lt $cw;$x+=37){[void]$colors.Add($bmp.GetPixel($x,$y).ToArgb())}
                }
                if($ok -and $colors.Count -ge 12){
                    $bmp.Save("$trial/$tag.png",[Drawing.Imaging.ImageFormat]::Png)
                    "Window image $tag"
                    return
                }
                # A newly mapped offscreen Qt window may not have painted yet.
                if($frame -eq 2 -and $tag -in @("desktop","reminder")){
                    Invoke-FolioElement "偏好设置"
                    Invoke-FolioElement "完成"
                }
                Start-Sleep -Milliseconds 220
            }
            throw "No painted frame for $tag"
        }finally{$graphics.Dispose();$bmp.Dispose()}
    }
    function Find-FolioElement([string]$label){
        $cond=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$label)
        for($attempt=0;$attempt -lt 20;$attempt++){
            $found=$el.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)
            if($found){return $found}
            Start-Sleep -Milliseconds 150
        }
        if($stage -in @("export","study","recover","repeatRecovery","setPrefs","reopenPrefs","pluginOff")){
            $available=$el.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
            Write-Warning "Fixture controls $(@($available | ForEach-Object {$_.Current.Name} | Where-Object {$_}) -join ' / ')"
        }
        throw "Missing control $label"
    }
    function Invoke-FolioElement([string]$label){
        $button=Find-FolioElement $label
        try{
            $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }catch{
            throw "UI Automation could not invoke $label (process $($p.Id), exited $($p.HasExited), exit $($p.ExitCode)): $($_.Exception.Message)"
        }
        Start-Sleep -Milliseconds 360
    }
    function Set-FolioField([string]$label,[string]$text){
        $field=Find-FolioElement $label
        $pattern=$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $pattern.SetValue($text)
        Start-Sleep -Milliseconds 300
        if($pattern.Current.Value -ne $text){throw "Input was not accepted at $label"}
    }
    $log="$trial/$stage.log"
    $env:QT_FORCE_STDERR_LOGGING="1"
    $env:FOLIO_TEST_LIFECYCLE="1"
    $argsForProcess=@{FilePath=$exe; WorkingDirectory=$trial; PassThru=$true; WindowStyle="Hidden"; RedirectStandardError=$log}
    if($arguments){$argsForProcess.ArgumentList=$arguments}
    $p=Start-Process @argsForProcess
    $forced=$false
    "Trial $stage pid $($p.Id) at $trial"
    try{
        for($i=0;$i -lt 60 -and !$p.HasExited;$i++){
            Start-Sleep -Milliseconds 150
            $p.Refresh()
            if($p.HasExited){break}
            $caption=[FolioTestWindow]::Find($p,$false)
            if($caption -like "拾序 Folio*"){break}
        }
        $expected=if($Audit -and $stage -in @("reopen","remember")){"灵感收集箱"}else{"Transformer"}
        if($stage -eq "export"){$expected="第一篇笔记"}
        if($stage -eq "document"){$expected="灵感收集箱"}
        if($stage -in @("document","schedule")){
            for($i=0;$i -lt 40 -and $caption -notlike "*$expected*";$i++){
                Start-Sleep -Milliseconds 100
                $caption=[FolioTestWindow]::Find($p,$false)
            }
        }
        if($p.HasExited -or $caption -notlike "*$expected*"){throw "Window failed $stage $caption $(Get-Content $log)"}
        if($p.Path -ne [IO.Path]::GetFullPath($exe)){throw "Unexpected process path $($p.Path), expected $exe"}
        $hash=(Get-FileHash -LiteralPath $exe).Hash
        $expectedHash=if($FromBuild){(Get-FileHash "$binaryDir/Folio.exe").Hash}else{(Get-FileHash "$here/$name/Folio.exe").Hash}
        if($hash -ne $expectedHash){throw "Wrong process hash"}
        "Folio.exe SHA256 $hash"
        Start-Sleep -Milliseconds 550
        $mods=$p.Modules.ModuleName
        if($mods -match '^(electron|node|onnxruntime|python.*|Qt6WebEngine.*)\.dll$'){throw "Unexpected module"}
        if(!($mods -contains "pdfium.dll") -or !($mods -contains "Qt6Quick.dll")){throw "Missing module"}
        if($BundleAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            $caseName=(Get-Content -LiteralPath "$here/r3-backend/latest.txt" -Raw).Trim()
            if([IO.Path]::GetFileName($caseName) -ne $caseName -or !$caseName.EndsWith(".folio.json")){throw "Unexpected bundle fixture"}
            $sample=[IO.Path]::GetFullPath("$trial/大附件.folio.json")
            Copy-Item -LiteralPath "$here/r3-backend/$caseName" -Destination $sample
            function Start-BundlePreview{
                Invoke-FolioElement "查看笔记库路径"
                Invoke-FolioElement "导入数据包…"
                for($i=0;$i -lt 25;$i++){
                    $picker=[FolioTestWindow]::Picker($p,$true)
                    if($picker -ne [IntPtr]::Zero){break}
                    Start-Sleep -Milliseconds 150
                }
                if(!$picker){throw "Missing bundle picker"}
                Start-Sleep -Milliseconds 550
                [void][FolioTestWindow]::ExportDirectory($p,$picker,$sample)
                [FolioTestWindow]::ConfirmFolder($p,$picker)
                Start-Sleep -Milliseconds 1400
                [void](Find-FolioElement "确认合并")
            }
            $oldIndex=(Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash
            Start-BundlePreview
            Save-FolioWindow "preview"
            if($oldIndex -ne (Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash){throw "Preview wrote to active library"}
            Invoke-FolioElement "确认合并"
            Start-Sleep -Milliseconds 1300
            $pdf="$copy/assets/big.pdf"
            if(!(Test-Path $pdf) -or (Get-Item $pdf).Length -ne 26MB -or !(Test-Path "$copy/documents/position-reading.md")){throw "Incomplete merge"}
            $merged=(Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash
            $original=Get-ChildItem -LiteralPath $trial -Directory -Filter '测试副本-before-*'
            if($original.Count -ne 1 -or (Get-FileHash -LiteralPath "$($original.FullName)/.chenxi/index.json").Hash -ne $oldIndex){throw "Backup mismatch"}
            "PASS real preview stayed read-only and merge retained both libraries, original index and 26 MiB attachment"
            Start-BundlePreview
            Invoke-FolioElement "替换"
            Invoke-FolioElement "确认替换"
            Start-Sleep -Milliseconds 1400
            if(Test-Path "$copy/documents/position-reading.md"){throw "Replace did not remove previous sample note"}
            $replaced=(Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash
            Invoke-FolioElement "更多"
            Invoke-FolioElement "撤销    Ctrl+Z"
            if($merged -ne (Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash){throw "Undo mismatch"}
            Invoke-FolioElement "更多"
            Invoke-FolioElement "重做    Ctrl+Y"
            if($replaced -ne (Get-FileHash -LiteralPath "$copy/.chenxi/index.json").Hash){throw "Redo mismatch"}
            "PASS real replace, byte-exact undo and redo"
            return
        }
        if($WriterAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            Save-FolioWindow "desktop"
            Invoke-FolioElement "新建碎片"
            Set-FolioField "碎片标题" "画面与概念"
            Set-FolioField "碎片正文" "先记录，再求证"
            Invoke-FolioElement "花青"
            Invoke-FolioElement "加宽"
            Invoke-FolioElement "选图"
            for($i=0;$i -lt 30;$i++){
                $handle=[FolioTestWindow]::Picker($p,$true)
                if($handle -ne [IntPtr]::Zero){break}
                Start-Sleep -Milliseconds 120
            }
            if(!$handle){throw "No image picker"}
            Start-Sleep -Milliseconds 440
            [void][FolioTestWindow]::ExportDirectory($p,$handle,[IO.Path]::GetFullPath("$source/assets/rotation-steps.svg"))
            [FolioTestWindow]::ConfirmFolder($p,$handle)
            Start-Sleep -Milliseconds 1600
            $record=Get-Content "$copy/documents/position-reading.md" -Raw
            if($record -notmatch '!\[\]\(\.\./(assets/[a-f0-9]{64}\.png)\)'){throw "No durable inline PNG after picker"}
            $asset=$Matches[1]
            if(!(Test-Path "$copy/$asset") -or $record -notmatch "先记录，再求证"){throw "Lost note or image"}
            Save-FolioWindow "writer"
            Invoke-FolioElement "保存   Ctrl+S"
            "PASS writer title, persistent body, blue swatch, widen, Windows file picker and PNG"
            Invoke-FolioElement "概念索引"
            Invoke-FolioElement "新建概念"
            Set-FolioField "碎片标题" "离线中的概念"
            Set-FolioField "碎片正文" "主定义正文"
            Invoke-FolioElement "保存   Ctrl+S"
            Invoke-FolioElement "新增义项"
            Set-FolioField "碎片标题" "第一义项"
            Set-FolioField "碎片正文" "第一段定义"
            Invoke-FolioElement "保存并新增"
            Set-FolioField "碎片标题" "第二义项"
            Set-FolioField "碎片正文" "第二段定义"
            Invoke-FolioElement "保存   Ctrl+S"
            $concept=@(Get-ChildItem "$copy/concepts" -Filter *.md | Where-Object {(Get-Content $_.FullName -Raw).Contains("主定义正文")})
            if($concept.Count -ne 1){throw "Main definition missing"}
            $md=Get-Content $concept[0].FullName -Raw
            foreach($line in @("第一义项","第二义项","第一段定义","第二段定义")){
                if(!$md.Contains($line)){throw "Lost concept $line"}
            }
            Save-FolioWindow "concept"
            "PASS consecutive creation of two independent definitions after a main definition"
            return
        }
        if($ChromeAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            Invoke-FolioElement "更多"
            Invoke-FolioElement "Chrome 伴读与本地 API"
            Invoke-FolioElement "启动本地服务"
            $getToken={
                $fields=$el.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
                foreach($field in $fields){
                    if($field.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit){continue}
                    $val=$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
                    if($val -match '^folio_ext_[a-f0-9]{64}$'){return $val}
                }
                throw "Token field not found"
            }
            $key=& $getToken
            $apiPort=(Get-NetTCPConnection -OwningProcess $p.Id -State Listen -LocalAddress 127.0.0.1).LocalPort
            Invoke-FolioElement "停止服务"
            Invoke-FolioElement "启动本地服务"
            if((& $getToken) -ne $key){throw "Token not retained"}
            Invoke-FolioElement "重置令牌"
            $new=& $getToken
            if($new -eq $key){throw "Token not rotated"}
            Invoke-FolioElement "完成"
            $new | & $py -X utf8 "$PSScriptRoot/chrome.py" $trial $name $apiPort
            if($LASTEXITCODE){throw "Isolated extension QA failed"}
            "PASS EXE local API token persistence and rotation"
            return
        }
        if($PrefsAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            function Test-FolioOption([string]$label,[bool]$enabled,[bool]$change){
                $item=Find-FolioElement $label
                $opt=$item.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                if($change -and $ToggleAudit){$opt.Toggle();Start-Sleep -Milliseconds 345}
                elseif($change){
                    $area=$item.Current.BoundingRectangle
                    [FolioTestWindow]::ClickElement($p,$area.Left,$area.Top,$area.Width,$area.Height)
                }
                if(($opt.Current.ToggleState -eq 'On') -ne $enabled){throw "Preference $label should be $enabled"}
            }
            $first=$stage -eq 'setPrefs'
            Invoke-FolioElement "更多"
            Invoke-FolioElement "偏好设置    Ctrl+,"
            Invoke-FolioElement "外观"
            if($first){Invoke-FolioElement "黑蓝"}
            Test-FolioOption "启动时收起文库" $true $first
            Invoke-FolioElement "画布与推导"
            if($first){Invoke-FolioElement "宽松"}
            Test-FolioOption "开启磁吸拼接" $false $first
            Invoke-FolioElement "PDF 与识别"
            Test-FolioOption "默认连续阅读" $true $first
            Invoke-FolioElement "版本与更新"
            Test-FolioOption "启动时检查上游版本" $false $false
            Test-FolioOption "包含预发布版本" $false $first
            Invoke-FolioElement "插件"
            if($stage -eq 'pluginOff'){
                Test-FolioOption "启用写作统计和公式模板" $false $false
                Invoke-FolioElement "完成"
                "PASS EXE plugin remains disabled after second restart"
                return
            }
            Test-FolioOption "启用写作统计和公式模板" $true $first
            Invoke-FolioElement "本文统计"
            if($first){
                Invoke-FolioElement "侧栏 · 写作统计"
                Save-FolioWindow "statistics"
            }else{
                Save-FolioWindow "plugins"
                Test-FolioOption "启用写作统计和公式模板" $false $true
                Invoke-FolioElement "完成"
                Invoke-FolioElement "更多"
                Invoke-FolioElement "偏好设置    Ctrl+,"
                Invoke-FolioElement "外观"
                Invoke-FolioElement "纸白"
                Invoke-FolioElement "完成"
            }
            if(Select-String -Path $log -Pattern 'qrc:|TypeError|ReferenceError'){throw "QML diagnostics in $log"}
            "PASS EXE $stage appearance, layout, continuous PDF, plugin command and release settings without network"
            return
        }
        if($ClockAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            if($stage -eq 'startTimer'){
                Invoke-FolioElement "更多"
                Invoke-FolioElement "学习伴侣"
                Invoke-FolioElement "1 分"
                Set-FolioField "本轮目标" "回看一次图解"
                Invoke-FolioElement "开始专注"
                Invoke-FolioElement "日程"
                Set-FolioField "日程标题" "检查提醒"
                Invoke-FolioElement "添加日程"
                Invoke-FolioElement "关闭学习伴侣"
                "PASS one-minute focus and reminder created"
            }else{
                [void](Find-FolioElement "稍后")
                Save-FolioWindow "reminder"
                Invoke-FolioElement "稍后"
                $index=Get-Content "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable
                if(!$index.schedules.Values.snoozedUntil){throw "Reminder snooze missing"}
                Invoke-FolioElement "更多"
                Invoke-FolioElement "学习伴侣"
                [void](Find-FolioElement "暂停")
                $goal=(Find-FolioElement "本轮目标").GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
                if($goal -ne '回看一次图解'){throw "Goal missing"}
                Invoke-FolioElement "关闭学习伴侣"
                "PASS reminder from isolated sample, snoozed, running clock and goal restored on restart"
                $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,"回顾目标")
                $started=Get-Date
                while(!($el.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)) -and ((Get-Date)-$started).TotalSeconds -le 67){
                    Start-Sleep -Milliseconds 510
                }
                Invoke-FolioElement "回顾目标"
                Save-FolioWindow "reflect"
                Invoke-FolioElement "已完成"
                Invoke-FolioElement "开始休息"
                Invoke-FolioElement "结束"
                Invoke-FolioElement "关闭学习伴侣"
                "PASS actual expiration, complete goal, start rest, end and return"
            }
            return
        }
        if($StudyAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            if($stage -eq "document"){
                [void](Find-FolioElement "新建碎片")
                "PASS registered sample document.open via CLI selected inbox"
                return
            }
            if($stage -in @("schedule","review")){
                if($stage -eq "schedule"){[void](Find-FolioElement "日程标题")}
                else{[void](Find-FolioElement "闪卡正面")}
                Invoke-FolioElement "关闭学习伴侣"
                "PASS private offline-snapshot launch $stage"
                return
            }
            Invoke-FolioElement "偏好设置"
            Invoke-FolioElement "画布与推导"
            Invoke-FolioElement "舒展"
            Save-FolioWindow "settings"
            Invoke-FolioElement "版本与更新"
            [void](Find-FolioElement "上游版本日志")
            Invoke-FolioElement "完成"
            Invoke-FolioElement "更多"
            Invoke-FolioElement "学习伴侣"
            Set-FolioField "本轮目标" "重新检查正弦位置编码"
            Invoke-FolioElement "开始专注"
            Invoke-FolioElement "暂停"
            Save-FolioWindow "focus"
            Invoke-FolioElement "继续"
            Invoke-FolioElement "结束"
            Invoke-FolioElement "日程"
            Set-FolioField "日程标题" "复习图解"
            Invoke-FolioElement "添加日程"
            Invoke-FolioElement "延后 10 分钟"
            Invoke-FolioElement "闪卡"
            Set-FolioField "卡组名称" "测试包"
            Invoke-FolioElement "新建卡组"
            Set-FolioField "闪卡正面" "一加一"
            Set-FolioField "闪卡答案" "二"
            Invoke-FolioElement "添加闪卡"
            Invoke-FolioElement "显示答案"
            Save-FolioWindow "review"
            Invoke-FolioElement "良好"
            Invoke-FolioElement "桌宠"
            Invoke-FolioElement "开启联动"
            if($PairingAudit){
                $bridge=Get-Content "$trial/$name/profile/companion/bridge.json" -Raw|ConvertFrom-Json
                if($bridge.pid -ne $p.Id -or $bridge.host -ne "127.0.0.1" -or $bridge.status -ne "online" -or
                   [IO.Path]::GetFullPath($bridge.executablePath) -ne [IO.Path]::GetFullPath($exe)){throw "Wrong companion host"}
                $owned=Get-NetTCPConnection -OwningProcess $p.Id -State Listen -LocalAddress 127.0.0.1 -LocalPort $bridge.port
                if(!$owned){throw "No private listener"}
                $hello=@{id="hello";kind="request";type="auth.hello";payload=@{clientId="folio-r11-test";displayName="本机测试客户端"}}
                foreach($phase in "pair","reconnect","revoked"){
                    $peer=[Net.Sockets.TcpClient]::new()
                    try{
                        $peer.Connect([Net.IPAddress]::Loopback,$bridge.port)
                        $io=$peer.GetStream()
                        $io.ReadTimeout=3000
                        $reader=[IO.StreamReader]::new($io)
                        $wire=[Text.Encoding]::UTF8.GetBytes(($hello|ConvertTo-Json -Compress)+[char]10)
                        $io.Write($wire,0,$wire.Length)
                        $reply=$reader.ReadLine()|ConvertFrom-Json
                        if($phase -eq 'pair'){
                            if($reply.payload.error.code -ne 'PAIRING_PENDING'){throw 'Missing pairing prompt'}
                            Save-FolioWindow "pairing"
                            Invoke-FolioElement "允许配对"
                            $paired=$reader.ReadLine()|ConvertFrom-Json
                            if($paired.type -ne 'auth.paired' -or $paired.payload.token.Length -ne 64 -or $paired.payload.settings.shareStudySnippets){throw 'Missing pairing event or wrong defaults'}
                            $hello.payload.token=$paired.payload.token
                        }elseif($phase -eq 'reconnect'){
                            if(!$reply.payload.ok){throw 'Reconnect failed'}
                            $snap=$reader.ReadLine()|ConvertFrom-Json
                            if($snap.type -ne "schedule.snapshot" -or $snap.payload.items.Count -ne 1){throw "Missing schedule"}
                            function Send-TestTimer([hashtable]$payload){
                                $notification=@{kind="event";type="pomodoro.state";id="timer";payload=$payload}
                                $message=[Text.Encoding]::UTF8.GetBytes(($notification|ConvertTo-Json -Compress)+[char]10)
                                $io.Write($message,0,$message.Length)
                                Start-Sleep -Milliseconds 250
                            }
                            Invoke-FolioElement "番茄钟"
                            Send-TestTimer @{phase="study";remainingSec=0;goal="远端倒计时";sessionId="qa"}
                            Start-Sleep -Milliseconds 1000
                            [void](Find-FolioElement "暂停")
                            "PASS EXE waits at remote zero without settling the mirrored clock"
                            Send-TestTimer @{phase="choice";remainingSec=0;awaitingOutcome=$true;sessionId="qa"}
                            Invoke-FolioElement "还差一点"
                            for($i=0;$i -lt 25;$i++){
                                $frame=$reader.ReadLine()|ConvertFrom-Json
                                if($frame.type -eq "pomodoro.reflect"){break}
                            }
                            if($frame.payload.outcome -ne 'almost' -or $frame.payload.sessionId -ne 'qa'){throw "Remote reflection missing"}
                            Send-TestTimer @{phase="study";remainingSec=3;goal="掉线接续";sessionId="qa2"}
                            Invoke-FolioElement "桌宠"
                            Invoke-FolioElement "撤权"
                            Invoke-FolioElement "番茄钟"
                            [void](Find-FolioElement "暂停")
                            Start-Sleep -Milliseconds 2750
                            Invoke-FolioElement "已完成"
                            "PASS EXE remote reflection and running clock settles locally only after disconnect"
                        }elseif($reply.payload.error.code -ne 'UNAUTHORIZED'){throw 'Revoked client still has access'}
                    }finally{$peer.Dispose()}
                }
                "PASS EXE isolated pairing, reconnect, private schedule snapshot, revoke and rejection"
            }
            Invoke-FolioElement "关闭学习伴侣"
            $index=Get-Content "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable
            if(!$index.schedules.Values.snoozedUntil -or $index.flashcards.Count -ne 1 -or [int]@($index.flashcards.Values)[0].reps -ne 1){throw "Study state missing"}
            if(Select-String -Path $log -Pattern 'qrc:|TypeError|ReferenceError'){throw "QML diagnostics in $log"}
            "PASS R11 EXE preferences, spacing, changelog, focus, pause, resume, schedule, snooze and flashcard review"
            return
        }
        if($FormulaAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            $w,$h=[FolioTestWindow]::Size()
            $rail=[math]::Round([math]::Min(262,[math]::Max(218,$w*.148)))
            if($w -lt 1100){$rail=0}
            $pane=[math]::Round(($w-$rail-1)*.491)
            $margin=if($pane -gt 550){20}else{12}
            $bar=if($h -le 870){50}else{56}
            $paper=$pane-2*$margin
            $file="$copy/documents/position-reading.md"
            function Read-Attachment{
                $index=Get-Content "$copy/.chenxi/index.json" -Raw |ConvertFrom-Json -AsHashtable
                if($index.formulaAttachments.Count -ne 1){throw "Expected one binding"}
                @($index.formulaAttachments.Values)[0]
            }
            if($stage -eq "crop"){
                [FolioTestWindow]::Drag($p,($rail+$margin+$paper*.31),($bar+$margin+$paper*1.414*.257),($paper*.39),($paper*1.414*.075))
                Invoke-FolioElement "公式"
                for($i=0;$i -lt 180 -and (Read-Attachment).ocrStatus -eq "pending";$i++){Start-Sleep -Milliseconds 200}
                $a=Read-Attachment
                if(!(Test-Path "$copy/$($a.cropAsset)") -or $a.source.page -ne 6){throw "Missing page or image"}
                if($WithoutOcr){
                    if($a.ocrStatus -ne "failed"){throw "Missing manual-only state"}
                }elseif($a.ocrStatus -ne "ready" -or $a.candidateLatex -notmatch "omega"){throw "Unexpected candidate $($a.candidateLatex)"}
                "PASS packaged PDF pointer drag at $w x $h, page 6, asset and OCR state $($a.ocrStatus)"
                Invoke-FolioElement "校对公式"
                Save-FolioWindow "ocr"
                $editType=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
                $fields=$el.FindAll([System.Windows.Automation.TreeScope]::Descendants,$editType)
                $picked=@($fields | Where-Object {
                    $area=$_.Current.BoundingRectangle
                    $_.Current.IsEnabled -and $area.Width -gt 420
                })
                if($picked.Count -ne 1){throw "Expected single formula input, found $($picked.Count) of $($fields.Count)"}
                $pattern=$picked[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                $pattern.SetValue("x=52")
                Start-Sleep -Milliseconds 300
                [void][FolioTestWindow]::Find($p,$true)
                Start-Sleep -Milliseconds 450
                if($p.HasExited -or $pattern.Current.Value -ne "x=52"){throw "Lost candidate on WM_CLOSE"}
                [void](Find-FolioElement "放弃修改")
                Invoke-FolioElement "采用公式"
                if(![IO.File]::ReadAllText($file).Contains('$$x=52$$') -or (Read-Attachment).ocrStatus -ne "confirmed"){throw "Confirmation not saved"}
                "PASS edited candidate survived WM_CLOSE and was adopted into Markdown"
            }else{
                if((Read-Attachment).candidateLatex -ne "x=52"){throw "Manual change lost after restart"}
                Invoke-FolioElement "校对公式"
                Invoke-FolioElement "切回原图"
                $a=Read-Attachment
                if($a.displayMode -ne "image" -or ![IO.File]::ReadAllText($file).Contains($a.cropAsset)){throw "Return to image failed"}
                "PASS packaged restart and revert to original image"
            }
            if(Select-String -Path $log -Pattern 'qrc:|TypeError|ReferenceError'){throw "QML diagnostics in $log"}
            return
        }
        if($DamageAudit){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            $file="$copy/documents/position-reading.md"
            $index="$copy/.chenxi/index.json"
            $draft="干扰测试中的草稿"
            $text="磁吸之前先记录。αβ = 123"
            if($stage -in @("recover","repeatRecovery")){
                [void](Find-FolioElement "找回草稿 · 另存")
                $recovered=(Find-FolioElement "碎片正文").GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
                if($recovered -ne "保留外部版本"){throw "Interrupted conflict draft not recovered"}
                if((Get-Content "$copy/.chenxi/native-draft.json" -Raw|ConvertFrom-Json).body -ne $recovered){throw "Starting recovery corrupted saved draft"}
                if($stage -eq "repeatRecovery"){
                    if($p.HasExited -or $p.Path -ne [IO.Path]::GetFullPath($exe) -or !(Test-Path "$copy/.chenxi/native-sample")){throw "Test recovery guard"}
                    $p.Kill()
                    if(!$p.WaitForExit(5000)){throw "Recovery did not exit"}
                    $forced=$true
                    "PASS interrupted recovery a second time with complete draft"
                    return
                }
                Invoke-FolioElement "取消"
                Invoke-FolioElement "放弃修改"
                if(Test-Path "$copy/.chenxi/native-draft.json"){throw "Recovery draft not discarded"}
                "PASS restart recovered rejected body separately, explicit discard cleared it"
                [void](Find-FolioElement $draft)
                [void](Find-FolioElement $text)
                if([IO.File]::ReadAllText($file).Contains("未提交的第二份")){throw "Rejected draft unexpectedly persisted"}
                if(!(Test-Path "$copy/documents/conflict.md")){throw "External modification lost"}
                "PASS restart read committed text and external file, rejected draft absent"
                $safeIndex=[IO.File]::ReadAllBytes($index)
                $original=(Get-FileHash $file).Hash
                try{
                    [IO.File]::WriteAllText($index,'{"version":1,')
                    [void](Find-FolioElement "文件已在外部修改，查看并重新载入")
                    Start-Sleep -Milliseconds 350
                    [void](Find-FolioElement $draft)
                    if($p.HasExited -or [IO.File]::ReadAllText($index) -ne '{"version":1,' -or (Get-FileHash $file).Hash -ne $original){throw "Damaged index overwrote last readable state"}
                }finally{[IO.File]::WriteAllBytes($index,$safeIndex)}
                Start-Sleep -Milliseconds 900
                [IO.File]::WriteAllText("$copy/documents/resume.md","# 恢复后的新文档"+[char]10+"再次自动加载")
                [void](Find-FolioElement "恢复后的新文档")
                [void](Find-FolioElement $draft)
                if((Get-FileHash $file).Hash -ne $original){throw "Repair changed existing note"}
                "PASS truncated index kept readable UI, restored valid bytes then detected next clean external change"
                return
            }
            $initial=(Get-FileHash $file).Hash
            Invoke-FolioElement "新建碎片"
            Set-FolioField "碎片正文" $text
            [void][FolioTestWindow]::Find($p,$true)
            Start-Sleep -Milliseconds 500
            if($p.HasExited -or (Get-FileHash $file).Hash -ne $initial){throw "WM_CLOSE lost draft or prematurely saved"}
            [void](Find-FolioElement "放弃修改")
            Set-FolioField "碎片标题" $draft
            Start-Sleep -Milliseconds 1050
            if(![IO.File]::ReadAllText($file).Contains($text)){throw "Title did not autosave"}
            "PASS valid title branches from guarded unnamed draft to persisted body"
            Invoke-FolioElement "保存   Ctrl+S"
            if(![IO.File]::ReadAllText($file).Contains($text)){throw "Draft text not saved"}
            $saved=(Get-FileHash $file).Hash
            Invoke-FolioElement "更多"
            Invoke-FolioElement "撤销    Ctrl+Z"
            if((Get-FileHash $file).Hash -ne $initial){throw "Undo not byte exact"}
            Invoke-FolioElement "更多"
            Invoke-FolioElement "重做    Ctrl+Y"
            if((Get-FileHash $file).Hash -ne $saved){throw "Redo not byte exact"}
            "PASS blocked close, save retained draft, byte-identical undo and redo"
            $metadata=(Get-FileHash $index).Hash
            Invoke-FolioElement "新建碎片"
            Set-FolioField "碎片正文" "保留外部版本"
            [IO.File]::WriteAllText("$copy/documents/conflict.md","# 外部修改"+[char]10+"独立文件")
            Set-FolioField "碎片标题" "未提交的第二份"
            Invoke-FolioElement "保存   Ctrl+S"
            $value=(Find-FolioElement "碎片正文").GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
            if($value -ne "保留外部版本" -or (Get-FileHash $index).Hash -ne $metadata -or (Get-FileHash $file).Hash -ne $saved){throw "Conflict not blocked"}
            "PASS external edit blocked write without discarding draft or changing committed files"
            if($p.HasExited -or $p.Path -ne [IO.Path]::GetFullPath($exe) -or !(Test-Path "$copy/.chenxi/native-sample")){throw "Test process guard"}
            $p.Kill()
            if(!$p.WaitForExit(5000)){throw "Test process did not exit"}
            $forced=$true
            "PASS interrupted private EXE with unsaved second draft at $stage"
            return
        }
        if($stage -eq "export"){
            [FolioTestWindow]::LayoutOffscreen($p)
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            Invoke-FolioElement "成文"
            Invoke-FolioElement "展开引用"
            Save-FolioWindow "reference"
            [void](Find-FolioElement "相位差")
            [void](Find-FolioElement "尾段仍在")
            Invoke-FolioElement "角频率决定相位的变化率。   ←   相位定义   第 3 行"
            [void](Find-FolioElement "- 相位差")
            Invoke-FolioElement "关闭详情"
            Invoke-FolioElement "折叠引用"
            "PASS ZIP EXE expanded full body, source line 3 in details, fold before export"
            $exportRoot=(New-Item -Path "$trial/导出验收" -ItemType Directory).FullName
            Invoke-FolioElement "导出文档"
            for($i=0;$i -lt 25;$i++){
                $hwnd=[FolioTestWindow]::Picker($p)
                if($hwnd -ne [IntPtr]::Zero){break}
                Start-Sleep -Milliseconds 120
            }
            if(!$hwnd){throw "Private folder picker missing"}
            $picker=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            if($picker.Current.ProcessId -ne $p.Id){throw "Private folder picker missing"}
            [FolioTestWindow]::ExportDirectory($p,$hwnd,$exportRoot)
            [FolioTestWindow]::ConfirmFolder($p,$hwnd)
            Start-Sleep -Milliseconds 650
            if([FolioTestWindow]::Picker($p) -eq $hwnd){
                $controls=$picker.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
                $destination=@($controls|Where-Object {$_.Current.Name.EndsWith($exportRoot,[StringComparison]::OrdinalIgnoreCase) -and $_.Current.ClassName -match "Toolbar|Address"})
                "Still in folder dialog, matching path controls $($destination.Count)"
                if(!$destination.Count){throw "Folder dialog navigation not confirmed"}
                [FolioTestWindow]::ConfirmFolder($p,$hwnd)
            }
            $md="$exportRoot/第一篇笔记/第一篇笔记.md"
            for($i=0;$i -lt 30 -and !(Test-Path -LiteralPath $md);$i++){Start-Sleep -Milliseconds 120}
            if(!(Test-Path -LiteralPath $md)){throw "No Markdown appeared under $exportRoot"}
            if([IO.File]::ReadAllText($md) -cne $expectedText){throw "EXE export differs from the checked Markdown"}
            if((Get-FileHash -LiteralPath "$exportRoot/第一篇笔记/assets/rotation-steps.svg").Hash -ne (Get-FileHash -LiteralPath $diagram).Hash){throw "Exported diagram changed"}
            "PASS ZIP EXE folder picker export SHA-256 $((Get-FileHash -LiteralPath $md).Hash) at $md"
        }
        if($Audit -and $stage -eq "copy"){
            [FolioTestWindow]::LayoutOffscreen($p)
            $w,$h=[FolioTestWindow]::Size()
            "Client $w x $h"
            $dy=if($h -le 870){-6}else{0}
            $rail=[math]::Round([math]::Min(262,[math]::Max(218,$w*.148)))
            if($w -lt 1100){[FolioTestWindow]::Click($p,25,25);$rail=238}
            Add-Type -AssemblyName UIAutomationClient
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            [FolioTestWindow]::Click($p,105,($dy+544))
            $caption=[FolioTestWindow]::Find($p,$false)
            if($caption -notlike "*灵感收集箱*"){throw "Document click failed $caption"}
            if($w -lt 1100){[FolioTestWindow]::Click($p,25,25)}
            [FolioTestWindow]::Click($p,108,($dy+636))
            $controls=$el.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
            $positions=@($controls | Where-Object {$_.Current.Name -eq '引用到《灵感收集箱》'} | ForEach-Object {$_.Current.BoundingRectangle.Y})
            if($positions.Count -ne 5 -or ($positions|Sort-Object -Unique).Count -ne 5){throw "Expected five distinct cite buttons, found $positions"}
            "PASS five distinct cite buttons at $positions"
            [FolioTestWindow]::Click($p,($rail-31),($dy+346))
            $saved=Get-Content -LiteralPath "$copy/documents/inbox.md" -Raw -Encoding UTF8
            if($saved -notmatch 'chenxi:reference position-quote '){throw "Tag and reference click failed"}
            "PASS real EXE document switch, tag selection, cite search result, Markdown on disk"
            if($ReloadCycles){
                for($cycle=1;$cycle -le $ReloadCycles;$cycle++){
                    $title="外部测试标题$cycle"
                    [IO.File]::WriteAllText("$copy/documents/observer.md",("# "+$title+[char]10+[char]10+"独立文件"))
                    if($BaselineR5){foreach($label in @("文件已在外部修改，查看并重新载入","重新载入")){
                        $control=Find-FolioElement $label
                        $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    }}
                    [void](Find-FolioElement $title)
                    Invoke-FolioElement "新建碎片"
                    [void](Find-FolioElement "碎片标题")
                    Invoke-FolioElement "取消"
                    if($p.HasExited){throw "Unexpected exit at $cycle with code $($p.ExitCode)"}
                    "PASS consecutive reload, immediate editor and cancel $cycle"
                }
                return
            }
            [IO.File]::WriteAllText("$copy/documents/observer.md",("# 外部测试标题"+[char]10+[char]10+"独立文件"))
            if($BaselineR5){
                Invoke-FolioElement "文件已在外部修改，查看并重新载入"
                Invoke-FolioElement "重新载入"
            }
            [void](Find-FolioElement "外部测试标题")
            "PASS real EXE watcher reload and new Markdown listed"
            Invoke-FolioElement "新建碎片"
            Set-FolioField "碎片标题" "便携版推导检查"
            Set-FolioField "碎片正文" '$$x+x$$'
            Invoke-FolioElement "自由推导"
            Invoke-FolioElement "续推"
            Set-FolioField "推导源码" "=2x"
            Invoke-FolioElement "写回正文"
            Invoke-FolioElement "保存   Ctrl+S"
            $disk=Get-Content -LiteralPath "$copy/documents/inbox.md" -Raw -Encoding UTF8
            if(!$disk.Contains("便携版推导检查") -or !$disk.Contains('$$=2x$$')){throw "Failed to persist proof from the packaged app"}
            $index=Get-Content -LiteralPath "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable
            if(!($index.placements.Values | Where-Object {$_.derivationBlocks -and $_.derivationBlocks[0].mode -eq 'one-sided' -and $_.derivationBlocks[0].anchor.hash})){
                throw "Proof has no indexed anchor"
            }
            "PASS R4 real EXE create, edit, continue, write back, save and check Markdown + line anchor"
        }
        if($Audit -and $stage -eq "reopen"){
            [FolioTestWindow]::LayoutOffscreen($p)
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            Set-FolioField "搜索文库" "便携版推导检查"
            Invoke-FolioElement "便携版推导检查"
            $saved=Get-Content -LiteralPath "$copy/documents/inbox.md" -Raw -Encoding UTF8
            if(!$saved.Contains('$$=2x$$')){throw "Lost proof after restart"}
            "PASS reopened EXE found the saved proof by title and opened the search result"
            Invoke-FolioElement "更多"
            Invoke-FolioElement "高级画布 · 知识梳理"
            Invoke-FolioElement "全局理序"
            Invoke-FolioElement "脉络聚光"
            Invoke-FolioElement "筛选碎片"
            $check=Find-FolioElement "复习时仅显示标题"
            $check.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
            Start-Sleep -Milliseconds 300
            Invoke-FolioElement "完成筛选"
            Invoke-FolioElement "筛选碎片"
            $check=Find-FolioElement "复习时仅显示标题"
            if($check.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne 'On'){throw "Title review not retained"}
            Invoke-FolioElement "全部重置"
            Invoke-FolioElement "更多"
            Invoke-FolioElement "高级画布 · 散点整理"
            Invoke-FolioElement "自动排列"
            Invoke-FolioElement "新建空分类区"
            Invoke-FolioElement "熏衣"
            Invoke-FolioElement "保存"
            $index=Get-Content -LiteralPath "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable
            if(!($index.documents.inbox.frames|Where-Object {$_.color -eq "lavender" -and !$_.memberIds.Count})){throw "Empty colored zone not persisted"}
            if(!($index.placements.Values|Where-Object {$_.scatterPos})){throw "Scatter positions missing"}
            "PASS R5 real EXE layouts, spotlight, title review, empty colored zone and disk state"
            $frame=$index.documents.inbox.frames[-1]
            $w,$h=[FolioTestWindow]::Size()
            $rail=if($w -lt 1100){0}else{[math]::Round([math]::Min(262,[math]::Max(218,$w*.148)))}
            $bar=if($h -le 870){50}else{56}
            $scale=($w-$rail)/2/($frame.anchor.x+200)
            $fx=[int]($rail+($frame.anchor.x+93)*$scale)
            $fy=[int]($bar+($frame.anchor.y+19)*$scale)
            [FolioTestWindow]::Drag($p,$fx,$fy,64,70)
            $moved=(Get-Content -LiteralPath "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable).documents.inbox.frames[-1]
            if([math]::Abs(($moved.anchor.x-$frame.anchor.x)*$scale-64) -gt 2 -or [math]::Abs(($moved.anchor.y-$frame.anchor.y)*$scale-70) -gt 2){
                throw "Frame drag did not follow the pointer at $fx $fy, zoom $scale"
            }
            Invoke-FolioElement "折叠分类区"
            $folded=(Get-Content -LiteralPath "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable).documents.inbox.frames[-1]
            if(!$folded.collapsed){throw "Collapse not saved"}
            Invoke-FolioElement "展开分类区"
            "PASS R5 real EXE drag 64 x 70 at zoom $scale, saved coordinates, collapse and expand"
            Invoke-FolioElement "成文"
            Invoke-FolioElement "隐藏旁注"
            Invoke-FolioElement "显示旁注"
            Invoke-FolioElement "专注阅读"
            Invoke-FolioElement "退出专注阅读"
            Invoke-FolioElement "查看便携版推导检查"
            Invoke-FolioElement "关闭详情"
            Invoke-FolioElement "回溯"
            Invoke-FolioElement "查看最近一次记录"
            Invoke-FolioElement "碎片画布"
            Invoke-FolioElement "返回阅读"
            "PASS R5 real EXE notes, focus, inspector, history and return"
            Invoke-FolioElement "新建碎片"
            Set-FolioField "碎片标题" "便携版概念检查"
            Set-FolioField "碎片正文" "[[便携光学#几何光学|反射]]"
            Invoke-FolioElement "保存   Ctrl+S"
            Invoke-FolioElement "概念索引"
            Invoke-FolioElement "便携光学"
            Invoke-FolioElement "编辑正文"
            Invoke-FolioElement "切回 Markdown"
            Set-FolioField "碎片正文" "反射角等于入射角"
            Invoke-FolioElement "保存   Ctrl+S"
            $concepts=Get-ChildItem -LiteralPath "$copy/concepts" -Filter "*.md" -File |
                Where-Object {
                    $text=Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8
                    $text.Contains("## 几何光学") -and $text.Contains("反射角等于入射角")
                }
            if(@($concepts).Count -ne 1){throw "Sheet not written through inline editor"}
            "PASS real EXE link, alias, concept index, open named sheet, switch view and save inline body"
            if(!$BaselineR5){
                Set-FolioField "搜索文库" "便携版推导检查"
                Invoke-FolioElement "便携版推导检查"
                Set-FolioField "搜索文库" "便携光学"
                Invoke-FolioElement "引用概念「便携光学」"
                $content=[IO.File]::ReadAllText("$copy/documents/inbox.md")
                $matchesInNote=[regex]::Matches($content,'<!-- chenxi:reference ([\w.-]+) ([\w.-]+) -->')
                if($matchesInNote.Count -ne 3){throw "Wrong number of references after citing concept"}
                $sourceId=$matchesInNote[2].Groups[1].Value
                if(![IO.File]::ReadAllText($concepts[0].FullName).Contains($sourceId)){throw "Concept reference does not point at the original sheet"}
                Invoke-FolioElement "更多"
                Invoke-FolioElement "高级画布 · 散点整理"
                Invoke-FolioElement "新建碎片"
                Set-FolioField "碎片标题" "便携待选验证"
                Set-FolioField "碎片正文" "切换模式后仍可取回"
                Invoke-FolioElement "保存   Ctrl+S"
                Invoke-FolioElement "切换到知识梳理"
                if($Release -eq 'r11'){Invoke-FolioElement "待选框  1"}
                [void](Find-FolioElement "便携待选验证")
                $state=Get-Content -LiteralPath "$copy/.chenxi/index.json" -Raw | ConvertFrom-Json -AsHashtable
                if(@($state.placements.Values | Where-Object {$_.knowledgeStaged}).Count -ne 1){throw "New note not staged"}
                Invoke-FolioElement "回溯"
                Invoke-FolioElement "查看最近一次记录"
                Invoke-FolioElement "放大回溯画布"
                Invoke-FolioElement "适应回溯画布"
                Invoke-FolioElement "错开重叠"
                Invoke-FolioElement "返回完整轨迹"
                Invoke-FolioElement "碎片画布"
                "PASS R5.1 EXE concept source, scatter new, knowledge staged, timeline zoom, overlap and return"
            }
        }
        if($Audit -and $stage -eq "remember"){
            [FolioTestWindow]::LayoutOffscreen($p)
            $el=[System.Windows.Automation.AutomationElement]::FromHandle([FolioTestWindow]::Window)
            [void](Find-FolioElement "切换到散点整理")
            if($Release -ne 'r11'){
                [void](Find-FolioElement "便携待选验证")
                Invoke-FolioElement "待选框  1"
            }
            Invoke-FolioElement "待选框  1"
            Invoke-FolioElement "便携待选验证"
            [void](Find-FolioElement "待选框  0")
            Invoke-FolioElement "更多"
            Invoke-FolioElement "撤销    Ctrl+Z"
            [void](Find-FolioElement "待选框  1")
            "PASS R5.1 EXE remembered knowledge mode and staging, release and undo across restart"
        }
        if(Get-Content $log | Select-String 'qrc:|Error|failed|unavailable|not installed'){throw "Runtime error $(Get-Content $log)"}
        "PASS $stage $($caption)"
    }finally{
        if($p.HasExited -and !$forced){throw "Already exited before close, code $($p.ExitCode) at $stage. $(Get-Content $log -Tail 8)"}
        if(!$p.HasExited){
            [void][FolioTestWindow]::Find($p,$true)
            if(!$p.WaitForExit(6000)){
                Stop-Process -Id $p.Id
                if($ReloadCycles){throw "Window ignored WM_CLOSE after reload cycles"}
                Write-Warning "Test process needed forced cleanup";$stuck=$true
            }
            else{
                $p.WaitForExit()
                if($p.ExitCode -ne 0){throw "Unexpected shutdown $($p.ExitCode) at $stage"}
                if(!$BaselineR5 -and !((Get-Content $log -Raw) -match "Close requested[\s\S]*Event loop stopping")){throw "Missing close trace $log"}
                "PASS clean exit at $stage, code $($p.ExitCode)"
            }
        }
    }
    if($stuck){throw "Window ignored WM_CLOSE at $stage"}
}
$old=$env:PATH
try {
    $env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
    if($WithoutOcr -and (Test-Path "$trial/$name/ocr")){throw "Unexpected OCR files"}
    if($BundleAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "bundle"
        "Test output $trial"
        return
    }
    if($WriterAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "writer"
        "Test output $trial"
        return
    }
    if($ChromeAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "chrome"
        "Test output $trial"
        return
    }
    if($PrefsAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "setPrefs"
        Test-PortableWindow ('--vault "'+$copy+'"') "reopenPrefs"
        Test-PortableWindow ('--vault "'+$copy+'"') "pluginOff"
        "Test output $trial"
        return
    }
    if($ClockAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "startTimer"
        if(!(Test-Path "$copy/.chenxi/native-sample")){throw "Missing marker"}
        $path="$copy/.chenxi/index.json"
        $data=Get-Content $path -Raw|ConvertFrom-Json -AsHashtable
        if($data.schedules.Count -ne 1){throw "Missing schedule"}
        foreach($schedule in $data.schedules.Values){$schedule.startAt=[DateTime]::UtcNow.AddMinutes(1).ToString('o')}
        [IO.File]::WriteAllText($path,($data|ConvertTo-Json -Depth 100))
        Test-PortableWindow ('--vault "'+$copy+'"') "resumeTimer"
        "Test output $trial"
        return
    }
    if($StudyAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "study"
        $discovery="$trial/$name/profile/companion"
        $offline=Get-Content "$discovery/offline-snapshot.json" -Raw | ConvertFrom-Json -AsHashtable
        if($offline.shareStudySnippets -or (Get-Content "$discovery/bridge.json" -Raw|ConvertFrom-Json).status -ne "offline"){throw "Unexpected bridge state"}
        $details=$offline.vaults[$offline.activeVaultId]
        if($Release -ne 'r11'){
            Test-PortableWindow ("--companion-action=document.open --vault="+$offline.activeVaultId+" --doc=inbox") "document"
        }
        Test-PortableWindow ($details.schedules[0].launchArgs -join ' ') "schedule"
        Test-PortableWindow ($details.flashcards.launchArgs -join ' ') "review"
        "Test output $trial"
        return
    }
    if($FormulaAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "crop"
        Test-PortableWindow ('--vault "'+$copy+'"') "restore"
        "Test output $trial"
        return
    }
    if($DamageAudit){
        Test-PortableWindow ('--copy "'+$source+'" "'+$copy+'"') "interrupt"
        Test-PortableWindow ('--vault "'+$copy+'"') "repeatRecovery"
        Test-PortableWindow ('--vault "'+$copy+'"') "recover"
        if((Get-FileHash $big).Hash -ne (Get-FileHash "$copy/assets/size-test.pdf").Hash){throw "Large PDF changed"}
        "Test output $trial"
        return
    }
    if($ExportAudit){
        $case=Get-Content -LiteralPath "$here/r51-tested.txt"
        $src=(Resolve-Path -LiteralPath $case[0]).Path
        if([IO.Path]::GetDirectoryName($src) -ne $here -or [IO.Path]::GetFileName($src) -notmatch '^r51-compat-[0-9a-f-]+$'){throw "Unexpected export fixture"}
        $inputDir="$trial/export-input"
        Copy-Item -LiteralPath $src -Destination $inputDir -Recurse
        $file=@(Get-ChildItem -LiteralPath "$inputDir/concepts" -File -Filter "*.md")
        if($file.Count -ne 1){throw "Expected one concept"}
        $diagram="$source/assets/rotation-steps.svg"
        New-Item -ItemType Directory -Force -Path "$inputDir/assets"|Out-Null
        Copy-Item -LiteralPath $diagram -Destination "$inputDir/assets"
        $section="尾段仍在"+[char]10+"![旋转示意图]("
        $before=[IO.File]::ReadAllText($file[0].FullName)
        [IO.File]::WriteAllText($file[0].FullName,$before.Replace("尾段仍在",$section+"../assets/rotation-steps.svg)"))
        $expectedText=[IO.File]::ReadAllText($case[1]).Replace("尾段仍在",$section+"assets/rotation-steps.svg)")
        Test-PortableWindow ("--copy "+[char]34+$inputDir+[char]34+" "+[char]34+$copy+[char]34) "export"
        "Test output $trial"
        return
    }
    if(!$ReloadCycles){Test-PortableWindow "" "fresh"}
    Test-PortableWindow "--copy `"$source`" `"$copy`"" "copy"
    if($ReloadCycles){return}
    Test-PortableWindow "--vault `"$copy`"" "reopen"
    if($Audit -and !$BaselineR5){Test-PortableWindow "--vault `"$copy`"" "remember"}
    if((Get-FileHash $big).Hash -ne (Get-FileHash "$copy/assets/size-test.pdf").Hash){throw "Missing large PDF"}
    if(Test-Path "$source/.chenxi/native-sample"){throw "Source changed"}
    "PASS 32 MiB PDF copy $((Get-FileHash $big).Hash)"
    "Test output $trial"
}finally{$env:PATH=$old}
