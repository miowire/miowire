#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\MioWire"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif

[Setup]
AppId={{E4C9A812-3D71-4B6E-9A40-8F2D6B1E9C3A}}
AppName=MioWire
AppVersion={#AppVersion}
AppVerName=MioWire {#AppVersion}
AppPublisher=MioWire
AppPublisherURL=https://github.com/821869798/miowire
AppSupportURL=https://github.com/821869798/miowire/issues
DefaultDirName={autopf}\MioWire
DefaultGroupName=MioWire
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=yes
CloseApplicationsFilter=*.exe
SetupIconFile={#SourceDir}\nsh\icon.ico
UninstallDisplayIcon={app}\MioWire.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
OutputDir={#OutputDir}
OutputBaseFilename=MioWire-{#AppVersion}-windows-x64-setup

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\MioWire"; Filename: "{app}\MioWire.exe"
Name: "{autodesktop}\MioWire"; Filename: "{app}\MioWire.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MioWire.exe"; Description: "{cm:LaunchProgram,MioWire}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\bin\miowire-daemon.exe"; Parameters: "--uninstall-helper"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveMioWireHelper"
