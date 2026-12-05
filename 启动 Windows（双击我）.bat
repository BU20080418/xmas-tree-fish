@echo off
cd /d "%~dp0"
title Christmas Tree

rem ---------------------------------------------------------------------------
rem Pick a Python first; if none works, fall back to server.ps1 (.NET only,
rem so a machine with nothing installed still runs the tree).
rem Keep this file ASCII-only: cmd.exe reads .bat in the OEM code page.
rem ---------------------------------------------------------------------------

py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 goto run_py

python -c "import sys" >nul 2>nul
if not errorlevel 1 goto run_python

goto run_ps


:run_py
py -3 serve.py
goto done

:run_python
python serve.py
goto done

:run_ps
echo Python not found - starting the built-in server instead.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if errorlevel 1 goto fail

:done
goto :eof


:fail
echo.
echo ==========================================================
echo  The local server could not start.
echo.
echo  1. Extract the whole folder first - do not run it
echo     from inside the .zip preview window.
echo  2. Close whatever is using ports 8000-8039.
echo  3. If Windows blocked this file, right-click the .bat
echo     - Properties - tick "Unblock" - OK, then try again.
echo ==========================================================
echo.
pause
