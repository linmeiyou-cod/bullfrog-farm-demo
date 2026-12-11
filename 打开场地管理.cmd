@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "FARM_PREVIEW_URL=http://127.0.0.1:8768/manage.html"

call :preview_ready
if not errorlevel 1 goto open_preview

where node.exe >nul 2>&1
if errorlevel 1 goto missing_node
powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference = 'Stop'; $farmRuntime = (Get-Command node.exe).Source; Start-Process -FilePath $farmRuntime -ArgumentList 'server.cjs' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"
if errorlevel 1 goto preview_failed

for /l %%I in (1,1,15) do (
    call :preview_ready
    if not errorlevel 1 goto open_preview
    ping.exe 127.0.0.1 -n 2 >nul
)
goto preview_failed

:open_preview
if /i not "%~1"=="--start-only" start "" "%FARM_PREVIEW_URL%"
popd
exit /b 0

:missing_node
echo This project requires Node.js with SQLite support.
goto failure

:preview_failed
echo The local preview did not start at %FARM_PREVIEW_URL%.

:failure
if /i not "%~1"=="--start-only" pause
popd
exit /b 1

:preview_ready
curl.exe --noproxy "*" --silent --fail --max-time 2 "%FARM_PREVIEW_URL%" | findstr.exe /l /c:"data-farm-mode" | findstr.exe /l /c:"managed" >nul
exit /b %errorlevel%
