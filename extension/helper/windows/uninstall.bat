@echo off
rem Removes the relaybot. profile helper.
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.arges.relaybot" /f >nul 2>&1
rmdir /S /Q "%LOCALAPPDATA%\relaybot\helper" >nul 2>&1
echo relaybot. helper removed.
pause
