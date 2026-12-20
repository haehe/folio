#requires -Version 7.3
# Generate local reference / actual pairs from captured windows only.
param([switch]$WithPortable,[switch]$Hardened)
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Drawing
Push-Location (Split-Path $PSScriptRoot)
try{
    $release=if($Hardened){"r11.1"}else{"r11"}
    $version=$release.ToUpperInvariant()
    $proof=if($Hardened){"$PWD/out/proof-$release"}else{"$PWD/out/proof11"}
    function Get-TestCaptures([string]$suite){
        if(!$Hardened){return "$PWD/out"}
        $case=[IO.Path]::GetFullPath((Get-Content "$proof/full-$suite.txt" -Raw).Trim())
        if((Split-Path $case) -ne [IO.Path]::GetFullPath($proof)){throw "Test directory outside proof folder"}
        return "$case/out"
    }
    $full=Get-TestCaptures full
    $narrow=Get-TestCaptures narrow
    $focus=Get-TestCaptures focused
    $dest="$proof/ui"
    New-Item -ItemType Directory -Path $dest -Force|Out-Null
    $rows=@(
        @("desktop-light","native-light","桌面 · 纸白"),@("desktop-dark","native-dark","桌面 · 黑蓝"),
        @("manuscript-light","native-manuscript","全页成文 · 纸白"),@("manuscript-dark","native-manuscript-dark","全页成文 · 黑蓝"),
        @("small-reader","native-small","窄屏阅读"),@("small-board","native-small-board","窄屏画布"),@("small-manuscript","native-small-manuscript","窄屏成文"),
        @("state-preview-light","native-preview","磁吸预告 · 纸白"),@("state-preview-dark","native-preview-dark","磁吸预告 · 黑蓝"),
        @("state-selected-light","native-light","选择"),@("state-joined-light","native-joined","拼接"),
        @("toolbar-light","native-light","浮动工具栏 · 纸白"),@("toolbar-dark","native-dark","浮动工具栏 · 黑蓝")
    )
    $index=@()
    foreach($row in $rows){
        $ref,$shot,$label=$row
        $captures=$full
        if($ref -in @("small-reader","small-board") -and (Test-Path "$narrow/clean-$ref.png")){$shot="clean-$ref";$captures=$narrow}
        $a=[Drawing.Bitmap]::FromFile([IO.Path]::GetFullPath("$PWD/../docs/ui/$ref.png"))
        $b=[Drawing.Bitmap]::FromFile("$captures/$shot.png")
        $rect=[Drawing.Rectangle]::new(0,0,$b.Width,$b.Height)
        if($ref.StartsWith('state-')){$rect=[Drawing.Rectangle]::new(940,460,610,453)}
        if($ref.StartsWith('toolbar-')){$rect=[Drawing.Rectangle]::new(1127,910,472,88)}
        $width=$rect.Width;$height=$rect.Height
        $pair=[Drawing.Bitmap]::new(2*$width+2,$height)
        $g=[Drawing.Graphics]::FromImage($pair)
        try{
            $g.InterpolationMode='HighQualityBicubic'
            $g.Clear([Drawing.Color]::FromArgb(192,196,198))
            $g.DrawImage($a,0,0,$width,$height)
            $g.DrawImage($b,[Drawing.Rectangle]::new(($width+2),0,$width,$height),$rect,[Drawing.GraphicsUnit]::Pixel)
            $pair.Save("$dest/$ref.png",[Drawing.Imaging.ImageFormat]::Png)
        }finally{$g.Dispose();$pair.Dispose();$a.Dispose();$b.Dispose()}
        $index+=@{title=$label;url="$ref.png";pair=$true}
    }
    if($WithPortable){
        foreach($edition in 'full','lite'){
            foreach($test in 'writer','study','formula','bundle','chrome','export','pairing','clock','prefs'){
                $log="out/$edition-$test-$release.log"
                if($test -in @('pairing','clock','prefs')){
                    $log="$proof/$edition-$test.log"
                    if($test -eq 'clock'){$log=(Get-ChildItem "$proof/$edition-clock*.log" | Sort-Object LastWriteTime -Descending |Select-Object -First 1).FullName}
                    if(!$log){continue}
                    if(!(Test-Path $log)){continue}
                }
                $last=Get-Content -LiteralPath $log | Where-Object {$_ -like "Test output *"} | Select-Object -Last 1
                if(!$last){throw "No finished trial in $log"}
                $trial=[IO.Path]::GetFullPath($last.Substring(12))
                if((Split-Path $trial) -ne "$PWD\out" -or (Split-Path $trial -Leaf) -notmatch '^launch-[\da-f-]+$'){throw "Unexpected trial"}
                $labels=@{plugins='偏好重启验证';statistics='写作统计';pairing='桌宠配对';reminder='日程提醒';reflect='计时到点';desktop='主窗口';writer='文件选图';concept='连续义项';settings='偏好设置';focus='专注计时';review='闪卡';ocr='公式校对';preview='数据包预览';reference='引用正文';orb='伴读浮球';chart='测试图表框选';formula='测试公式框选';activeTab='浏览器截屏授权提示'}
                foreach($key in $labels.Keys|Sort-Object){
                    if(!(Test-Path -LiteralPath "$trial/$key.png")){continue}
                    if($test -eq 'pairing' -and $key -ne 'pairing'){continue}
                    $url="$edition-$key.png"
                    Copy-Item -LiteralPath "$trial/$key.png" -Destination "$dest/$url"
                    $index+=@{title="$edition · "+$labels[$key];url=$url;pair=$false}
                }
            }
        }
    }
    $extra=[ordered]@{'clean-small-tools'='窄屏调出工具';'r6-writer'='持续写回';'r11-row-preview'='行落点预告';'r11-nested'='嵌套推导';'r7-stream'='连续摘录';'r11-small-review'='窄屏闪卡';'r10-panel'='统计侧栏';'r10-version'='上游日志';'hover-light'='标签悬停 · 纸白';'hover-dark'='标签悬停 · 黑蓝'}
    if($Hardened){
        $extra['search']='概念与义项检索'
        $extra['hover']='悬停预览'
        $extra['recover-sheet']='找回义项草稿'
        $extra['staging']='全部收回到待选框'
    }
    foreach($key in $extra.Keys){
        $captures=if($key -in @('search','hover','recover-sheet','staging')){$focus}elseif($key -eq 'clean-small-tools'){$narrow}else{$full}
        if(!(Test-Path "$captures/$key.png")){continue}
        Copy-Item -LiteralPath "$captures/$key.png" -Destination "$dest/$key.png"
        $index+=@{title="Qt · "+$extra[$key];url="$key.png";pair=$false;qt=$true}
    }
    $html=@"
<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>拾序 $version 视觉复查</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{background:#fafaf8;color:#252826;margin:auto;max-width:1440px;padding:26px 3%;font:15px/1.6 "Microsoft YaHei UI",sans-serif}
h1{margin:0;font-size:24px}p{color:#62645f;margin:6px 0 18px}header{border-bottom:1px solid #dedfd9;margin-bottom:12px}
main{display:grid;grid-template-columns:212px minmax(0,1fr);gap:24px}button{cursor:pointer;display:block;width:100%;padding:8px 12px;text-align:left;border:0;border-radius:6px;font:inherit;color:inherit;background:none}
button[aria-current=true]{background:#e2e9f5;color:#26549e}button:hover{background:#ecece8}img{display:block;max-width:100%;margin:auto}article{position:sticky;top:12px;align-self:start}
aside{font-weight:600;display:flex;justify-content:space-around;margin-bottom:10px}a{color:#3569bf}
@media(max-width:760px){main{display:block}nav{display:flex;overflow-x:auto}button{white-space:nowrap}article{margin-top:12px}}</style>
<header><h1>拾序 Folio　$version 视觉复查</h1><p>前 13 组采用同一视口并排比较。样本正文、题图和字体有差异。点击图片查看原尺寸。</p></header>
<main><nav></nav><article><aside></aside><a target="_blank"><img></a><p></p></article></main>
<script>
let rows=$($index|ConvertTo-Json -Compress)
const find=s=>document.querySelector(s)
rows.forEach((item,i)=>{
 let b=document.createElement('button')
 b.textContent=item.title
 b.onclick=()=>{
  document.querySelectorAll('button').forEach(v=>v.setAttribute('aria-current',v===b))
  find('aside').replaceChildren()
  for(let text of item.pair?['设计归档 · 5fc6920','原生窗口 · $version']:[item.title]){
   let s=document.createElement('span');s.textContent=text;find('aside').append(s)
  }
  find('img').src=find('a').href=item.url;find('img').alt=item.title
  find('article p').textContent=item.pair?'右图来自与主程序共享代码的 Qt 窗口。选择、拼接、预告和工具栏取自 1600 × 1000 窗口的局部。':
   item.qt?'来自与主程序使用同一套界面代码的 Qt 独立交互测试。':/chart|formula|activeTab|orb/.test(item.url)?'独立 Chromium 与本机测试页。浏览器未授予 activeTab 时用本机 PNG 驱动框选层。':'来自解压后实际运行的 Folio.exe，仅使用测试副本。'
 }
 find('nav').append(b)
})
find('button').click()
</script></html>
"@
    Set-Content -LiteralPath "$dest/index.html" -Value $html -Encoding utf8
    "PASS 13 paired screenshots and $($index.Count-13) single screenshots"
}finally{Pop-Location}
