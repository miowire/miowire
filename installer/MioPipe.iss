#ifndef AppVersion
  #define AppVersion "0.0.1"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\MioPipe"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif

[Setup]
AppId={{B7F4A2D1-6E8C-4D9A-9F3B-4C2E1A8D7F5E}}
AppName=MioPipe
AppVersion={#AppVersion}
AppVerName=MioPipe {#AppVersion}
AppPublisher=MioPipe
AppPublisherURL=https://github.com/821869798/miopipe
AppSupportURL=https://github.com/821869798/miopipe/issues
DefaultDirName={autopf}\MioPipe
DefaultGroupName=MioPipe
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=yes
CloseApplicationsFilter=*.exe
SetupIconFile={#SourceDir}\nsh\icon.ico
UninstallDisplayIcon={app}\MioPipe.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
OutputDir={#OutputDir}
OutputBaseFilename=MioPipe-{#AppVersion}-windows-x64-setup

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\MioPipe"; Filename: "{app}\MioPipe.exe"
Name: "{autodesktop}\MioPipe"; Filename: "{app}\MioPipe.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MioPipe.exe"; Description: "{cm:LaunchProgram,MioPipe}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\bin\miopipe-daemon.exe"; Parameters: "--uninstall-helper"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveMioPipeHelper"
