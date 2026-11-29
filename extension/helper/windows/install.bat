@echo off
rem Installs the relaybot. profile helper for Google Chrome on Windows.
setlocal
set "EXT_ID=cglfgclglgabjhfpgkkdifgmcdgbochp"
set "DEST=%LOCALAPPDATA%\relaybot\helper"
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0relaybot-helper.ps1" "%DEST%\relaybot-helper.ps1" >nul
copy /Y "%~dp0relaybot-helper.bat" "%DEST%\relaybot-helper.bat" >nul
set "JSONDEST=%DEST:\=\\%"
> "%DEST%\com.arges.relaybot.json" (
  echo {
  echo   "name": "com.arges.relaybot",
  echo   "description": "relaybot. profile helper",
  echo   "path": "%JSONDEST%\\relaybot-helper.bat",
  echo   "type": "stdio",
  echo   "allowed_origins": ["chrome-extension://%EXT_ID%/"]
  echo }
)
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.arges.relaybot" /ve /t REG_SZ /d "%DEST%\com.arges.relaybot.json" /f >nul
if errorlevel 1 (
  echo Could not register the helper with Chrome.
  pause
  exit /b 1
)
echo.
echo relaybot. helper installed.
echo Close Chrome completely and open it again.
echo.
pause
