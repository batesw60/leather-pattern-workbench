@echo off
setlocal
cd /d "%~dp0"
set "WORKBENCH_MODE=--open"
if /I "%~1"=="--no-open" (
  set "WORKBENCH_MODE="
)
if /I "%~1"=="--check" set "WORKBENCH_MODE=--check"
if not defined WORKBENCH_PYTHON set "WORKBENCH_PYTHON=python"
if not exist "%WORKBENCH_PYTHON%" (
  where /q "%WORKBENCH_PYTHON%"
  if errorlevel 1 (
    >&2 echo Python was not found. Select the workbench Python with WORKBENCH_PYTHON. See OFFLINE-STARTUP.md.
    if "%~1"=="" pause
    exit /b 2
  )
)
if defined WORKBENCH_OFFLINE_SITE (
  "%WORKBENCH_PYTHON%" -I -S -B serve-workbench.py --runtime-site "%WORKBENCH_OFFLINE_SITE%" %WORKBENCH_MODE%
) else (
  "%WORKBENCH_PYTHON%" -B serve-workbench.py %WORKBENCH_MODE%
)
set "WORKBENCH_RESULT=%ERRORLEVEL%"
if not "%WORKBENCH_RESULT%"=="0" if "%~1"=="" pause
exit /b %WORKBENCH_RESULT%
