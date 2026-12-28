; Inno Setup 6 installer script for 嵌念 · Tessera / 拾序 · Folio (Windows x64 Native)
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\out\release-1.0.0\Tessera-1.0.0-win-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\out\release-1.0.0"
#endif
#ifndef MarkerFile
  #define MarkerFile "..\out\release-1.0.0\installed.marker"
#endif

[Setup]
AppId={{B8E4C7A2-6F19-4D3E-9A5B-2C8E4F1D7A30}}
AppName=嵌念 · Tessera
AppVerName=嵌念 · Tessera v{#MyAppVersion}
AppVersion={#MyAppVersion}
AppPublisher=Shixu / Tessera
AppPublisherURL=https://github.com/haehe/folio
AppSupportURL=https://github.com/haehe/folio/issues
AppUpdatesURL=https://github.com/haehe/folio/releases
DefaultDirName={autopf}\Tessera
DefaultGroupName=嵌念 · Tessera
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=..\tessera.ico
UninstallDisplayIcon={app}\Tessera.exe
UninstallDisplayName=嵌念 · Tessera
OutputDir={#OutputDir}
OutputBaseFilename=Tessera-Setup-{#MyAppVersion}-win-x64
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=yes
LicenseFile=..\..\LICENSE
DisableProgramGroupPage=yes

[Languages]
#if FileExists(CompilerPath + "Languages\ChineseSimplified.isl")
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
#endif
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#MarkerFile}"; DestDir: "{app}"; DestName: "installed.marker"; Flags: ignoreversion

[Icons]
Name: "{group}\嵌念 · Tessera"; Filename: "{app}\Tessera.exe"; IconFilename: "{app}\Tessera.exe"
Name: "{group}\卸载 嵌念 · Tessera"; Filename: "{uninstallexe}"
Name: "{autodesktop}\嵌念 · Tessera"; Filename: "{app}\Tessera.exe"; IconFilename: "{app}\Tessera.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Tessera.exe"; Description: "Launch 嵌念 · Tessera"; Flags: nowait postinstall skipifsilent
Filename: "{app}\Tessera.exe"; Flags: nowait skipifnotsilent
