@echo off
REM ===================================================================
REM  Build helper untuk Relay Standalone (Windows)
REM  Pakai:  build.bat            -> set-target + build
REM         build.bat flash COM5  -> flash ke port COM5 + monitor
REM         build.bat monitor    -> buka monitor
REM ===================================================================
setlocal

set IDF_PATH=C:\esp\v6.1\esp-idf
set IDF_TOOLS_PATH=C:\Espressif

REM Python IDF env (dibuat oleh idf_tools.py install-python-env)
if exist "C:\Espressif\python_env\idf6.1_py3.11_env\Scripts" (
    set "PATH=C:\Espressif\python_env\idf6.1_py3.11_env\Scripts;C:\Espressif\tools\python;%PATH%"
)
if exist "%USERPROFILE%\esp\v6.1\esp-idf\export.bat" set "IDF_PATH=%USERPROFILE%\esp\v6.1\esp-idf"

call "%IDF_PATH%\export.bat"

cd /d "%~dp0"

if "%1"=="" goto :build
if "%1"=="flash" goto :flash
if "%1"=="monitor" goto :monitor
goto :build

:build
idf.py set-target esp32
idf.py build
goto :eof

:flash
set PORT=%2
if "%PORT%"=="" set PORT=COM5
idf.py -p %PORT% flash monitor
goto :eof

:monitor
idf.py monitor
goto :eof
