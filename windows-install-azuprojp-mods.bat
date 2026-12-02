@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem ==========================================================================================
rem  Azur Promilia (JP) mods by LUK.GG - starter
rem
rem  Run it from anywhere (for example your Downloads folder, or the launcher folder). It sets
rem  up the mods in %LOCALAPPDATA%\luk-mods\azur-promilia-jp and keeps a copy of itself there.
rem  Run that copy again if the Mods button disappears after a launcher update.
rem
rem  It uses the official launcher's own program (AZUPRO_JP_Gamelauncher.exe) to run the mods'
rem  JavaScript, so nothing else has to be installed. The code it runs is downloaded into the mod
rem  folder, where you can read it.
rem ==========================================================================================

rem The mod folder gets a newer copy of this file during set-up, so this script runs from a
rem temporary copy (Windows reads a running script from disk line by line).
if /i not "%~1"=="/copy" copy /y "%~f0" "%TEMP%\luk-mods-install.bat" >nul 2>nul && "%TEMP%\luk-mods-install.bat" /copy "%~dp0." %*
set "ORIGIN=%~dp0."
if /i "%~1"=="/copy" (
  set "ORIGIN=%~f2"
  shift /1
  shift /1
)
chcp 65001 >nul
title Azur Promilia mods by LUK.GG

set "REPO=luk-gg/azur-promilia-jp-mods"
set "BRANCH=main"
set "SOURCE=https://raw.githubusercontent.com/%REPO%/%BRANCH%"
set "FROM=github.com/%REPO%"
rem Run from a checkout of the repository (it has maintainer-tools\): install from that folder.
if not defined LUKMODS_SOURCE if exist "%ORIGIN%\maintainer-tools\" if exist "%ORIGIN%\core\install\initialize.js" set "LUKMODS_SOURCE=%ORIGIN%"
if defined LUKMODS_SOURCE set "SOURCE=%LUKMODS_SOURCE%"
if defined LUKMODS_SOURCE set "FROM=%LUKMODS_SOURCE%"
set "MODDIR=%LOCALAPPDATA%\luk-mods\azur-promilia-jp"
if defined LUKMODS_HOME set "MODDIR=%LUKMODS_HOME%"

if not "%REPO%"=="YOUR-GITHUB-USER/YOUR-REPO" goto :repo_ok
if defined LUKMODS_SOURCE goto :repo_ok
echo  This copy of windows-install-azuprojp-mods.bat has no repository set (REPO near the top).
goto :finish
:repo_ok

if /i "%~1"=="/elevated" goto :run

echo.
echo  Azur Promilia (JP) mods by LUK.GG (github.com/%REPO%)
echo.
echo  This sets up mods for the official launcher and the game files they change:
echo    - It downloads the mods' code from %FROM% into
echo      %MODDIR%
echo      (every file is checked against the repository's file list).
echo    - It adds a Mods button to the launcher. To do that it renames
echo      resources\app.asar to resources\launcher.asar and adds resources\app\.
echo    - Game files change only when you pick a mod setting in the launcher (for example a
echo      language). The original files are saved in the mod folder first.
echo  If the Mods button disappears after a launcher update, run this again (a copy is kept
echo  in the mod folder). To undo everything, run windows-remove-azuprojp-mods.bat there (or use
echo  Remove all mods in the launcher).
echo.
set /p "LUKMODS_GO=  Press Enter to continue, or close this window to cancel..."

:run
call :find_launcher
if not defined LAUNCHER goto :finish

echo.
echo  Launcher: %LAUNCHER%
set "ELECTRON_RUN_AS_NODE=1"
set "__COMPAT_LAYER=RunAsInvoker"
"%LAUNCHER%" -e "const [d,s]=process.argv.slice(-2),f=require('fs'),p=require('path'),o=p.join(d,'core','install'),t=p.join(o,'initialize.js');f.mkdirSync(o,{recursive:true});const go=()=>require(t).main({modDir:d,source:s}).catch(e=>{if(e.exitCode!==6){console.error('');console.error('  Error: '+e.message)}process.exitCode=e.exitCode||1});if(!/^https?:/i.test(s)){f.copyFileSync(p.join(s,'core','install','initialize.js'),t);go()}else{const g=u=>require('https').get(u,{headers:{'User-Agent':'luk-mods'}},r=>{if(r.statusCode>299&&r.statusCode<400&&r.headers.location)return g(new URL(r.headers.location,u).href);if(r.statusCode!==200){console.error('  Download failed (HTTP '+r.statusCode+'): '+u);process.exitCode=2;return}const c=[];r.on('data',x=>c.push(x));r.on('end',()=>{f.writeFileSync(t,Buffer.concat(c));go()})}).on('error',e=>{console.error('  Download failed: '+e.message);process.exitCode=2});g(s+'/core/install/initialize.js?v='+Date.now())}" "%MODDIR%" "%SOURCE%"
set "RC=%ERRORLEVEL%"
set "ELECTRON_RUN_AS_NODE="
set "__COMPAT_LAYER="

if "%RC%"=="0" goto :finish
if "%RC%"=="6" goto :other_mod
if not "%RC%"=="5" goto :failed
if /i "%~1"=="/elevated" goto :failed
echo.
echo  Windows needs administrator permission to change the launcher folder.
echo  Starting this script again as administrator...
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '/copy','\"%ORIGIN%\"','/elevated' -Verb RunAs" 2>nul || echo  Could not ask for permission. Right-click this file and choose Run as administrator.
goto :finish

:other_mod
rem Another launcher mod uses resources\app\. The question is asked here: the launcher's program,
rem which runs the set-up, gets no keyboard input from this window.
echo.
set "LUKMODS_ANSWER="
set /p "LUKMODS_ANSWER=  Move the other launcher mod aside and continue? [y/N] "
if /i "%LUKMODS_ANSWER%"=="y" set "LUKMODS_REPLACE_OTHER_MOD=1"
if /i "%LUKMODS_ANSWER%"=="yes" set "LUKMODS_REPLACE_OTHER_MOD=1"
if "%LUKMODS_REPLACE_OTHER_MOD%"=="1" goto :run
echo.
echo  Nothing was changed. To use LUK.GG Mods, uninstall the other launcher mod, then run this again.
goto :finish

:failed
echo.
echo  Nothing more was changed. Details are in %MODDIR%\log.txt

:finish
echo.
pause
exit /b

rem ------------------------------------------------------------------------------------------
:find_launcher
rem Next to this script, then the launcher's uninstall entry in the registry (DisplayIcon),
rem then the usual install folder on every drive, then ask.
set "LAUNCHER="
if defined LUKMODS_LAUNCHER set "LAUNCHER=%LUKMODS_LAUNCHER%"
if defined LAUNCHER exit /b
if exist "%ORIGIN%\AZUPRO_JP_Gamelauncher.exe" set "LAUNCHER=%ORIGIN%\AZUPRO_JP_Gamelauncher.exe"
if defined LAUNCHER exit /b
set "KEY=Microsoft\Windows\CurrentVersion\Uninstall\bbbc3006-6fe5-52d1-8f2c-e554c31fefef"
for %%R in ("HKLM\SOFTWARE\%KEY%" "HKCU\Software\%KEY%" "HKLM\SOFTWARE\WOW6432Node\%KEY%") do (
  if not defined LAUNCHER for /f "tokens=2,*" %%A in ('%SystemRoot%\System32\reg.exe query %%R /v DisplayIcon 2^>nul ^| %SystemRoot%\System32\find.exe /i "DisplayIcon"') do set "LAUNCHER=%%B"
)
if defined LAUNCHER for /f "delims=," %%P in ("%LAUNCHER%") do set "LAUNCHER=%%~P"
if defined LAUNCHER if exist "%LAUNCHER%" exit /b
set "LAUNCHER="
for %%D in (C D E F G H I J K L M N O P Q R S T U V W X Y Z) do (
  if not defined LAUNCHER if exist "%%D:\YostarGames\AZUPRO_JP_Gamelauncher\AZUPRO_JP_Gamelauncher.exe" set "LAUNCHER=%%D:\YostarGames\AZUPRO_JP_Gamelauncher\AZUPRO_JP_Gamelauncher.exe"
)
if defined LAUNCHER exit /b
echo.
echo  The launcher was not found automatically.
set /p "LAUNCHER=  Drag AZUPRO_JP_Gamelauncher.exe into this window and press Enter: "
if defined LAUNCHER set "LAUNCHER=%LAUNCHER:"=%"
if defined LAUNCHER if exist "%LAUNCHER%" exit /b
echo  That file was not found.
set "LAUNCHER="
exit /b
