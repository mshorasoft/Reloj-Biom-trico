# Reloj Biométrico

Aplicación web progresiva (PWA) de control de asistencia por reconocimiento facial desde la webcam de una PC. Todo el procesamiento biométrico y el almacenamiento principal funcionan **100% de forma local** en el navegador (incluso sin internet), con exportación a Excel (`.xlsx`) y sincronización opcional en vivo con Google Drive / Google Sheets.

---

## Stack tecnológico

- **UI / Framework:** React 19 + TypeScript + Vite 8 + Tailwind CSS 4 + Lucide Icons
- **Biometría local:** `@vladmandic/face-api` (modelos en `public/models/`, aceleración WebGL con fallback a CPU)
- **Persistencia local:** IndexedDB (`reloj-biometrico-db`) con respaldo en `localStorage` y backup JSON
- **Audio y voz:** Web Audio API (tonos sintetizados) + Web Speech API en español
- **Reportes Excel:** `xlsx` (SheetJS) con 3 hojas (`Registros`, `Resumen Diario`, `Personal`) + File System Access API para archivo vinculado
- **Sincronización en la nube (opcional):** Firebase Auth (Google Sign-In client-side) + REST API de Google Drive y Google Sheets (scopes `drive.file` y `spreadsheets`, token guardado **solo en memoria**)
- **Soporte PWA / Offline:** `vite-plugin-pwa` (manifiesto instalable + precaché de modelos faciales ~12 MB)

---

## Estructura del proyecto

```text
.
├── index.html                  # Punto de entrada HTML, metadatos y título
├── metadata.json               # Nombre y descripción de la app
├── package.json                # Dependencias y scripts (dev, build, lint, preview)
├── tsconfig.json               # Configuración de TypeScript
├── vite.config.ts              # Configuración de Vite, Tailwind y PWA (caché offline)
├── firebase-applet-config.json # Configuración pública de Firebase Auth para OAuth Google
├── public/                     # Recursos estáticos servidos tal cual
│   ├── icon.svg                # Ícono vectorial de la app
│   ├── favicon.ico
│   ├── apple-touch-icon.png
│   ├── pwa-192x192.png
│   ├── pwa-512x512.png
│   ├── pwa-maskable-512x512.png
│   └── models/                 # Redes neuronales locales de reconocimiento facial (~12 MB)
│       ├── ssd_mobilenetv1_model.*
│       ├── face_landmark_68_model.*
│       ├── face_recognition_model.*
│       └── tiny_face_detector_model.*
└── src/
    ├── main.tsx                # Montaje de React y registro del Service Worker PWA
    ├── App.tsx                 # Estado global, navegación por pestañas y orquestación
    ├── index.css               # Estilos globales y tokens de diseño (Tailwind CSS)
    ├── types.ts                # Tipos TypeScript compartidos (Employee, AttendanceRecord, AppSettings)
    │
    ├── components/             # Pantallas y componentes de interfaz
    │   ├── TopBar.tsx              # Barra superior (pestañas + botón rápido Exportar Excel)
    │   ├── TerminalView.tsx        # Pantalla principal: cámara, escaneo en vivo, reloj y últimas marcas
    │   ├── EnrollmentModal.tsx     # Modal de alta/edición facial con guía de giros y auto-captura IA
    │   ├── PersonalView.tsx        # ABM de empleados habilitados y estado actual (en turno / fuera)
    │   ├── RegistrosView.tsx       # Historial filtrable, carga manual, resumen diario y descargas
    │   ├── AjustesView.tsx         # Configuración de cámara, umbrales biométricos, voz, turno máx. y backups
    │   ├── GoogleDriveSyncCard.tsx # Tarjeta de vinculación y sincronización con Google Sheets / Drive
    │   ├── GoogleSignInButton.tsx  # Botón de acceso/cierre de sesión con Google
    │   ├── ConfirmDialog.tsx       # Modal de confirmación reutilizable (sin window.confirm)
    │   ├── PWAInstallButton.tsx    # Botón para instalar la app en el equipo
    │   └── OfflineIndicator.tsx    # Aviso discreto cuando la PC pierde conexión
    │
    ├── hooks/
    │   └── usePWAInstall.ts        # Hook que captura el evento beforeinstallprompt del navegador
    │
    └── lib/                    # Lógica de negocio pura y servicios (sin JSX)
        ├── biometrics.ts           # Carga de modelos, detección, yaw acotado, nitidez, luz y matching dual
        ├── attendance.ts           # Resolución de Ingreso/Salida, turnos noche y salidas omitidas
        ├── storage.ts              # IndexedDB + fallback localStorage + importación/exportación JSON
        ├── excel.ts                # Generación de .xlsx (3 hojas), CSV y vínculo directo a archivo local
        ├── audio.ts                # Tonos Web Audio y avisos de voz en español
        ├── googleAuth.ts           # Login Google con Firebase Auth y caché de token solo en memoria
        └── googleSheets.ts         # Cliente REST para crear/actualizar planillas en Google Drive/Sheets
```

---

## Cómo funciona la lógica clave

1. **Enrolamiento (`EnrollmentModal.tsx` + `biometrics.ts`)**
   - Toma entre 3 y 5 muestras (obligatorias: frente, giro suave izquierda, giro suave derecha).
   - Mide el giro horizontal (`screenYaw`) con la relación acotada nariz–mandíbula en `[-1, +1]` corrigiendo el modo espejo.
   - Valida iluminación, contraluz, nitidez, distancia y que todas las capturas correspondan a la misma persona.
   - Incluye **auto-captura IA**: al sostener el ángulo correcto durante 3 cuadros (~450 ms) captura la foto sola y guía al siguiente paso por pantalla y voz.

2. **Reconocimiento en vivo (`TerminalView.tsx` + `biometrics.ts`)**
   - Compara cada rostro contra el **mejor ángulo individual** y el **centroide** del empleado, rechazando coincidencias ambiguas entre dos personas distintas.
   - Aplica fusión multi-cuadro para estabilidad y vía rápida cuando la coincidencia es muy fuerte.

3. **Turnos noche y salidas omitidas (`attendance.ts`)**
   - En modo `Automático`, revisa la última marca real del empleado aunque sea del día anterior.
   - Si el último fichaje fue `INGRESO` y no pasó el límite configurado (`maxShiftHours`), registra `SALIDA` (marcándola como turno noche si cruzó medianoche).
   - Si superó `maxShiftHours`, considera la salida previa como **omitida** y registra un nuevo `INGRESO` con aviso visual.

4. **Sincronización con Drive / Sheets (`googleAuth.ts` + `googleSheets.ts`)**
   - Cada vez que se registra un fichaje (o se edita personal/registros), puede actualizar automáticamente la planilla vinculada en Google Drive.
   - El token OAuth de acceso permanece únicamente en memoria RAM (nunca en `localStorage` ni `sessionStorage`).

---

## Comandos para desarrollo local

```bash
# 1. Instalar dependencias
npm install

# 2. Levantar entorno de desarrollo (puerto 3000)
npm run dev

# 3. Verificar tipos de TypeScript
npm run lint

# 4. Compilar versión de producción (incluye Service Worker y modelos)
npm run build

# 5. Probar localmente el build generado
npm run preview
```

---

## Notas para otro programador

- **No se requiere backend propio:** todo corre en el navegador. Los modelos en `public/models/` deben mantenerse junto con `dist/` al desplegar para que la app funcione sin conexión.
- **Sin `window.alert` / `window.confirm` / `window.open`:** todas las confirmaciones y diálogos usan componentes React.
- **Privacidad de datos:** los vectores faciales (128 números por muestra) y las miniaturas viven en el IndexedDB del equipo donde se instala la app; a Google Sheets solo se envían los datos administrativos de asistencia y personal.
