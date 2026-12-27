@echo off
chcp 65001 >nul
echo ====================================================
echo   Reloj Biometrico - Generador de instalador Windows
echo ====================================================
echo.

where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo [ERROR] No se encontro Node.js instalado en esta PC.
  echo Descargalo desde https://nodejs.org (version LTS 20 o superior) y volve a ejecutar este archivo.
  pause
  exit /b 1
)

echo [1/3] Instalando dependencias (puede tardar 1-2 minutos la primera vez)...
call npm install
if %ERRORLEVEL% NEQ 0 (
  echo [ERROR] Fallo npm install. Verifica tu conexion a internet.
  pause
  exit /b 1
)

echo.
echo [2/3] Compilando la aplicacion web y modelos faciales...
call npm run build
if %ERRORLEVEL% NEQ 0 (
  echo [ERROR] Fallo la compilacion (npm run build).
  pause
  exit /b 1
)

echo.
echo [3/3] Empaquetando instalador de Windows (.exe)...
call npx electron-builder --win nsis --x64 --config electron-builder.yml
if %ERRORLEVEL% NEQ 0 (
  echo [ERROR] Fallo la creacion del instalador Setup.exe.
  pause
  exit /b 1
)

echo.
echo Listo! El instalador se genero en la carpeta "release".
if exist release explorer release
pause
