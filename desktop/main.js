const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Tray, Menu, nativeImage, shell } = require('electron');

if (app.isPackaged) {
  process.env.VELASPOOL_USER_DATA = app.getPath('userData');
}

const config = require('../src/config');
const { getAppSettings } = require('../src/db');
const { startServer, setOnCaptureHandler, setUninstallExitHandler } = require('../src/server');
const { stopTunnel } = require('../src/tunnelManager');
const { getAuthStateSafe } = require('../src/firebaseService');
const { startAutoUpdateChecker, checkForUpdates, getUpdateState } = require('../src/updater');

let mainWindow = null;
let tray = null;
let isQuitting = false;
const startHidden = process.argv.includes('--tray');

function getAppIcon(forTray = false) {
  const candidates = [
    path.join(__dirname, '..', 'assets', forTray || process.platform !== 'win32' ? 'logo.png' : 'velaspool.ico'),
    path.join(__dirname, '..', 'public', 'logo.png')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        if (!forTray) return img;
        const size = process.platform === 'darwin' ? 18 : 20;
        return img.resize({ width: size, height: size });
      }
    }
  }
  return nativeImage.createEmpty();
}

function showMainWindow(query = '') {
  if (!mainWindow) {
    createWindow(query);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  mainWindow.setAlwaysOnTop(false);
  if (query) {
    mainWindow.webContents.executeJavaScript(
      `window.dispatchEvent(new CustomEvent('velaspool:capture', { detail: ${JSON.stringify(query)} }))`
    ).catch(() => {});
  }
}

function createWindow(initialQuery = '') {
  const icon = getAppIcon(false);
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 920,
    minHeight: 640,
    title: 'VelaSpool — Remote Printer Bridge',
    icon,
    show: !startHidden,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadURL(`http://localhost:${config.PORT}/${initialQuery}`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function buildTrayMenu() {
  const auth = getAuthStateSafe();
  const settings = getAppSettings();
  const upd = getUpdateState();
  return Menu.buildFromTemplate([
    { label: 'Open VelaSpool', click: () => showMainWindow() },
    {
      label: auth.signedIn ? `Gmail: ${auth.user.email}` : 'Not Signed In (Click to Sign In)',
      click: () => showMainWindow()
    },
    {
      label: `Printer Sharing: ${settings.host_mode_enabled ? 'ON' : 'OFF'}`,
      enabled: false
    },
    {
      label: upd.updateAvailable ? `Update Available (v${upd.latestVersion})` : `Check for Updates (v${upd.currentVersion})`,
      click: () => {
        checkForUpdates(true);
        showMainWindow();
      }
    },
    { type: 'separator' },
    {
      label: 'Quit VelaSpool',
      click: () => {
        isQuitting = true;
        stopTunnel();
        app.quit();
      }
    }
  ]);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    setOnCaptureHandler((capture) => {
      if (getAppSettings().virtual_printer_auto_popup) {
        showMainWindow(`?capture=${encodeURIComponent(capture.id)}`);
      }
    });
    setUninstallExitHandler(() => {
      isQuitting = true;
      stopTunnel();
      if (tray) {
        try { tray.destroy(); } catch {}
      }
      app.exit(0);
    });

    await startServer();
    startAutoUpdateChecker({
      isPackaged: app.isPackaged,
      onExit: () => {
        isQuitting = true;
        if (tray) {
          try { tray.destroy(); } catch {}
        }
        app.exit(0);
      }
    });
    createWindow();

    tray = new Tray(getAppIcon(true));
    tray.setToolTip('VelaSpool — Remote Printer Bridge');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => showMainWindow());
    setInterval(() => {
      if (tray) tray.setContextMenu(buildTrayMenu());
    }, 5000);
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('window-all-closed', () => {
    // Keep running in system tray / menu bar until Quit is clicked
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopTunnel();
  });
}
