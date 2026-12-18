@echo off
rem One-time setup of the host PC (docs/EXTENSION_AUTO_UPDATE.md, step 2).
rem Clones only the extension folder of GST Keeper into C:\GSTKeeperExtension
rem (a public repository: no login), shares it read-only, and schedules
rem update-extension.cmd every 10 minutes. Run as administrator.
setlocal
set "REPO=C:\GSTKeeperExtension"
set "GIT=C:\Program Files\Git\cmd\git.exe"
if not exist "%GIT%" ( echo Install Git for Windows from https://git-scm.com first. & exit /b 1 )
if not exist "%REPO%\.git" (
  "%GIT%" clone --filter=blob:none --no-checkout https://github.com/KunalDesaiVJD/gst-keeper-pro.git "%REPO%" || exit /b 1
  "%GIT%" -C "%REPO%" sparse-checkout set extension tools/extension-share || exit /b 1
  "%GIT%" -C "%REPO%" checkout main || exit /b 1
)
net share GSTKeeperExtension="%REPO%" /GRANT:Everyone,READ /REMARK:"GST Keeper Chrome extension (read only)"
schtasks /create /f /sc minute /mo 10 /tn "GST Keeper extension update" /ru SYSTEM /tr "\"%REPO%\tools\extension-share\update-extension.cmd\" \"%REPO%\""
echo.
echo Done. Office PCs map \\%COMPUTERNAME%\GSTKeeperExtension and load the "extension" folder inside it.
endlocal
