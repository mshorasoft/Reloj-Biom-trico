# Cómo generar el instalador independiente `Reloj-Biometrico-Setup.exe`

Esta carpeta ya viene preparada para compilar el programa como una **aplicación de escritorio independiente para Windows (64 bits)** usando **Electron + NSIS**:

- Ícono propio en el escritorio y en el menú Inicio (`electron/icon.ico`).
- No depende de Chrome ni de pestañas abiertas.
- Funciona **100% sin internet** (todos los modelos faciales van empaquetados adentro).
- Preserva la base de datos local (IndexedDB) en `http://localhost:45781` cada vez que se abre.
- Habilita automáticamente los permisos de cámara web y permite iniciar sesión con Google Drive / Google Sheets.
- Tecla **F11** para activar o salir de pantalla completa (modo kiosco).

---

## Opción 1: Generarlo en cualquier PC con Windows (más rápido)

1. Descomprimí toda la carpeta `reloj-biometrico/` en la PC.
2. Asegurate de tener instalado **Node.js LTS** (versión 20 o superior) desde https://nodejs.org.
3. Hacé **doble clic** en **`generar-setup-exe.bat`**.
4. Esperá 1–2 minutos mientras instala dependencias, compila la app y empaqueta el instalador.
5. Al terminar se abrirá la carpeta **`release\`** con tu archivo **`Reloj-Biometrico-Setup-1.0.0.exe`** listo para copiar e instalar en cualquier PC con Windows.

*(También podés correr los comandos a mano en CMD/PowerShell dentro de la carpeta: `npm install` y luego `npm run dist:win`.)*

---

## Opción 2: Generarlo gratis en la nube con GitHub Actions (sin instalar nada)

1. Subí esta carpeta completa a tu repositorio de GitHub (el archivo `.github/workflows/build-windows.yml` ya viene incluido).
2. En GitHub, entrá a la pestaña **Actions**.
3. Seleccioná **Generar instalador Windows (.exe)** → **Run workflow**.
4. Esperá ~2 minutos y descargá el archivo **`Reloj-Biometrico-Windows-Setup`** (adentro viene el `.exe` instalable).

---

## Nota sobre Windows SmartScreen

Como el instalador no tiene certificado pago de firma digital, la primera vez que lo ejecutes en una PC Windows puede mostrar **"Windows protegió su PC"**. Hacé clic en **Más información → Ejecutar de todas formas** y el asistente instalará el programa normalmente.

## Nota para otro programador

- `electron/main.cjs` levanta un servidor HTTP local restringido estrictamente a `127.0.0.1:45781` (accedido por `http://localhost:45781`) para garantizar contexto seguro de cámara, IndexedDB persistente entre reinicios, rutas `/models/*` y compatibilidad con popups OAuth de Google.
- `package.json` del paquete `.zip` ya incluye `"main": "electron/main.cjs"`, `"dist:win"`, `electron`, `electron-builder` y la configuración NSIS en español.
