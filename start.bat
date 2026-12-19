@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
title TeleOsint Musor

set "PY="
where py >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
  where python >nul 2>nul
  if not errorlevel 1 set "PY=python"
)
if not defined PY (
  echo.
  echo [!] Python 3 не найден.
  echo     Установите Python 3.8 или новее: https://www.python.org/downloads/
  echo     При установке отметьте галочку "Add Python to PATH".
  echo.
  pause
  exit /b 1
)

echo Запускаю TeleOsint Musor...
echo Сервер откроется в браузере: http://127.0.0.1:5088
echo Чтобы остановить — закройте это окно или нажмите Ctrl+C.
echo.
%PY% -X utf8 app.py %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [!] Сервер завершился с ошибкой ^(код %RC%^).
  pause
)
endlocal
