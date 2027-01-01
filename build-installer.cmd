@echo off
setlocal
pushd "%~dp0" || exit /b 1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File ".\tools\windows-release.ps1" -Installer
set "result=%errorlevel%"
if not "%result%"=="0" (
  echo Installer build failed. See the error above.
) else (
  echo The setup EXE in dist is the only file to copy to the target PC.
)
popd
pause
exit /b %result%
