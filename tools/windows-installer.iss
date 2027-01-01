; Compiled by windows-release.ps1 with Inno Setup 6.3 or newer.
[Setup]
AppId=Dataphion.RestaurantPOS
AppName=Restaurant POS
AppVersion={#AppVersion}
AppPublisher=Dataphion
VersionInfoVersion={#FileVersion}
DefaultDirName={localappdata}\Programs\Restaurant POS
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed={#Platform}
ArchitecturesInstallIn64BitMode={#Platform}
MinVersion=10.0
OutputBaseFilename={#SetupName}
SetupIconFile=..\app\windows\runner\resources\app_icon.ico
UninstallDisplayIcon={app}\restaurant_pos.exe
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
DiskSpanning=no
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#ReleaseDir}\restaurant_pos.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#ReleaseDir}\*.dll"; DestDir: "{app}"; Excludes: "msvcp140*.dll,vcruntime140*.dll,concrt140.dll,vccorlib140.dll"; Flags: ignoreversion
Source: "{#ReleaseDir}\data\*"; DestDir: "{app}\data"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#CrtDir}\*.dll"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Restaurant POS"; Filename: "{app}\restaurant_pos.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\Restaurant POS"; Filename: "{app}\restaurant_pos.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\restaurant_pos.exe"; WorkingDir: "{app}"; Description: "Launch Restaurant POS"; Flags: nowait postinstall skipifsilent
