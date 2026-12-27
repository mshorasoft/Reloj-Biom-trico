const { app, BrowserWindow, Menu, session, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const APP_PORT = 45781;
const APP_HOST = '127.0.0.1';
const DIST_DIR = path.join(__dirname, '..', 'dist');
const ICON_PATH = path.join(__dirname, 'icon.ico');

let localServer = null;
let mainWindow = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const OAUTH_ALLOWED_HOSTS = new Set([
  'accounts.google.com',
  'apis.google.com',
  'oauth2.googleapis.com',
]);

function isFirebaseAuthHost(hostname) {
  return (
    hostname.endsWith('.firebaseapp.com') ||
    hostname.endsWith('.web.app') ||
    OAUTH_ALLOWED_HOSTS.has(hostname)
  );
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://localhost:${APP_PORT}`);
        let decodedPath = decodeURIComponent(reqUrl.pathname);
        if (decodedPath === '/') decodedPath = '/index.html';

        const normalized = path.normalize(decodedPath).replace(/^(\.\.[/\\])+/, '');
        let filePath = path.join(DIST_DIR, normalized);

        // Protect against path traversal outside dist/
        if (!filePath.startsWith(DIST_DIR)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          // SPA fallback only for navigation routes (not missing assets/models)
          const ext = path.extname(filePath).toLowerCase();
          if (ext && ext !== '.html') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          filePath = path.join(DIST_DIR, 'index.html');
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000',
        });
        fs.createReadStream(filePath).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Internal error');
      }
    });

    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        // Fallback to an ephemeral local port if 45781 is occupied
        server.listen(0, APP_HOST, () => {
          const addr = server.address();
          resolve({ server, port: addr.port });
        });
      } else {
        reject(err);
      }
    });

    server.listen(APP_PORT, APP_HOST, () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function configurePermissions(port) {
  const localOrigin = `http://localhost:${port}`;
  const localIpOrigin = `http://127.0.0.1:${port}`;
  const allowedPermissions = new Set([
    'media',
    'mediaKeySystem',
    'fullscreen',
    'clipboard-read',
    'clipboard-sanitized-write',
  ]);

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const reqOrigin = details?.requestingUrl || webContents.getURL() || '';
    const isLocal = reqOrigin.startsWith(localOrigin) || reqOrigin.startsWith(localIpOrigin);
    if (isLocal && allowedPermissions.has(permission)) {
      callback(true);
      return;
    }
    callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = requestingOrigin || webContents?.getURL() || '';
    const isLocal = origin.startsWith(localOrigin) || origin.startsWith(localIpOrigin);
    if (isLocal && allowedPermissions.has(permission)) {
      return true;
    }
    return false;
  });
}

function createMainWindow(port) {
  const win = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    title: 'Reloj Biométrico',
    backgroundColor: '#F4F6F8',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // Allow Google Sign-In popup inside Electron and open external https links in system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && isFirebaseAuthHost(parsed.hostname)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 660,
            autoHideMenuBar: true,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (parsed.protocol === 'https:') {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore malformed URLs
    }
    return { action: 'deny' };
  });

  // F11 toggles kiosk/fullscreen mode cleanly
  win.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F11' && input.type === 'keyDown') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });

  void win.loadURL(`http://localhost:${port}`);
  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const { server, port } = await startStaticServer();
    localServer = server;
    configurePermissions(port);
    mainWindow = createMainWindow(port);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow(port);
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    if (localServer) {
      localServer.close();
      localServer = null;
    }
  });
}
