@echo off
rem Keeps the shared extension folder current (docs/EXTENSION_AUTO_UPDATE.md).
rem Run by the "GST Keeper extension update" scheduled task on the host PC.
rem Takes main exactly as it is on GitHub (a local edit in the share is thrown
rem away), then writes the result to update.log beside the checkout.
setlocal
set "REPO=%~1"
if "%REPO%"=="" set "REPO=C:\GSTKeeperExtension"
set "GIT=C:\Program Files\Git\cmd\git.exe"
if not exist "%GIT%" set "GIT=git"
if not exist "%REPO%\extension\manifest.json" (
  echo %REPO% holds no extension\manifest.json, nothing done.
  exit /b 1
)
"%GIT%" -c safe.directory=* -C "%REPO%" fetch --quiet origin main || (echo %date% %time% fetch failed>> "%REPO%\update.log" & exit /b 1)
"%GIT%" -c safe.directory=* -C "%REPO%" reset --quiet --hard origin/main || (echo %date% %time% reset failed>> "%REPO%\update.log" & exit /b 1)
for /f "delims=" %%v in ('findstr /c:"\"version\"" "%REPO%\extension\manifest.json"') do set "VER=%%v"
echo %date% %time% up to date, extension%VER%>> "%REPO%\update.log"
endlocal
