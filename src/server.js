const path = require('path');
const express = require('express');
const config = require('./config');
const { getAppSettings } = require('./db');
const remoteRoutes = require('./routes/remote');
const localRoutes = require('./routes/local');
const { startWorker } = require('./printWorker');
const { startTunnel, setOnUrlChange } = require('./tunnelManager');
const { startHeartbeat, publishDeviceHeartbeat } = require('./firebaseService');
const { startVirtualSpoolWatcher } = require('./virtualPrinter');

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '2mb' }));

app.use('/api', remoteRoutes);
app.use('/api', localRoutes);

const publicDir = path.join(config.ROOT_DIR, 'public');
app.use(express.static(publicDir));

app.get('/auth-bridge', (_req, res) => {
  res.sendFile(path.join(publicDir, 'auth-bridge.html'));
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

let onCaptureUiNotify = null;

function startServer() {
  return new Promise((resolve) => {
    startWorker();
    setOnUrlChange(() => {
      publishDeviceHeartbeat();
    });

    if (getAppSettings().host_mode_enabled) {
      startTunnel();
    }
    startHeartbeat();
    startVirtualSpoolWatcher((capture) => {
      if (typeof onCaptureUiNotify === 'function') {
        onCaptureUiNotify(capture);
      }
    });

    const server = app.listen(config.PORT, config.HOST, () => {
      console.log(`VelaSpool running at http://127.0.0.1:${config.PORT}`);
      resolve({ server, alreadyRunning: false });
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(`Port ${config.PORT} is already in use; attaching to running VelaSpool instance.`);
        resolve({ server: null, alreadyRunning: true });
        return;
      }
      throw err;
    });
  });
}

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
module.exports.setOnCaptureHandler = (fn) => {
  onCaptureUiNotify = fn;
};
module.exports.setUninstallExitHandler = (fn) => {
  localRoutes.setUninstallExitHandler(fn);
};
