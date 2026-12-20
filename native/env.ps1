$ErrorActionPreference = "Stop"
$tool = Join-Path $PSScriptRoot ".tools"
$qt = Join-Path $tool "qt/6.8.3/mingw_64"
$env:PATH = "$tool\qt\Tools\mingw1310_64\bin;$qt\bin;$tool\env\Scripts;$env:PATH"
$env:CMAKE_PREFIX_PATH = $qt
