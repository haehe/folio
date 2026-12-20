#requires -Version 7.3
param([switch]$WithoutOcr)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$base = Split-Path $PSScriptRoot
& "$PSScriptRoot/editor-setup.ps1"
New-Item -ItemType Directory -Force -Path "$base/.tools" | Out-Null
Push-Location "$base/.tools"
try {
    $env:UV_CACHE_DIR = "$PWD/cache"
    if (!(Test-Path env/Scripts/python.exe)) {
        $python = python -c "import sys;print(sys._base_executable)"
        uv venv env --python $python
    }
    uv pip install --python env/Scripts/python.exe aqtinstall==3.3.0 cmake==4.5.1 ninja==1.13.2 pypdfium2==5.15.2 pillow==13.0.0 pefile==2024.8.26
    if (!(Test-Path qt/6.8.3/mingw_64/bin/qmake.exe)) {
        ./env/Scripts/aqt.exe install-qt windows desktop 6.8.3 win64_mingw -O qt --archives qtbase qtdeclarative qtsvg qttools MinGW
    }
    if (!(Test-Path qt/Tools/mingw1310_64/bin/g++.exe)) {
        ./env/Scripts/aqt.exe install-tool windows desktop tools_mingw1310 qt.tools.win64_mingw1310 -O qt
    }
    $cc = Get-Item qt/Tools/mingw1310_64/libexec/gcc/*/*/cc1plus.exe
    Copy-Item qt/Tools/mingw1310_64/bin/libwinpthread-1.dll $cc.DirectoryName
    if (!$WithoutOcr) {
        uv pip install --python env/Scripts/python.exe onnxruntime==1.22.0
        uv pip install --python env/Scripts/python.exe --target dml --no-deps onnxruntime-directml==1.22.0
        ./env/Scripts/python.exe ../tools/ocr_setup.py
    }
} finally { Pop-Location }
