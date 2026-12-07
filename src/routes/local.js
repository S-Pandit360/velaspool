const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const {
  db,
  getAppSettings,
  setSetting,
  syncLocalPrinters,
  setPrinterSharing,
  logAudit
} = require('../db');
const {
  listPrinters,
  getPrinterCapabilities,
  clearCapabilitiesCache,
  getPrintJobs,
  cancelSpoolerJob
} = require('../spooler');
const { triggerQueue, deleteJobFiles } = require('../printWorker');
const {
  getTunnelState,
  startTunnel,
  stopTunnel,
  restartTunnel,
  cleanNgrokDomain,
  cleanNgrokToken
} = require('../tunnelManager');
const {
  getFirebaseConfig,
  saveFirebaseConfig,
  saveSession,
  verifyIncomingFirebaseToken,
  publishDeviceHeartbeat,
  listAccountDevices,
  markDeviceOfflineAndSignOut,
  getAuthStateSafe
} = require('../firebaseService');
const {
  getVirtualPrinterStatus,
  installVirtualPrinter,
  uninstallVirtualPrinter,
  cleanupProgramDataIfAny,
  listPendingCaptures,
  getPendingCapture,
  consumePendingCapture
} = require('../virtualPrinter');
const { spawn } = require('child_process');
const {
  fetchRemotePrinterCapabilities,
  sendFileToRemoteHost,
  fetchRemoteJobStatus
} = require('../clientRelay');
const {
  checkForUpdates,
  downloadAndInstallUpdate,
  getUpdateState
} = require('../updater');

const router = express.Router();

function requireLocalhost(req, res, next) {
  const ip = req.socket?.remoteAddress || '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) {
    return res.status(403).json({ error: 'Local desktop UI access only' });
  }
  return next();
}

router.use('/local', requireLocalhost);

const clientUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.TEMP_PDF_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.pdf';
    cb(null, `out-${crypto.randomUUID()}${ext}`);
  }
});

function createClientUpload() {
  const settings = getAppSettings();
  return multer({
    storage: clientUploadStorage,
    limits: { fileSize: Math.max(1, settings.max_file_size_mb) * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!config.ALLOWED_EXTENSIONS.has(ext)) {
        return cb(new Error(`Unsupported file type "${ext}"`));
      }
      return cb(null, true);
    }
  }).single('document');
}

router.get('/local/state', async (_req, res) => {
  try {
    const settings = getAppSettings();
    const detected = await listPrinters();
    const localPrinters = syncLocalPrinters(detected);
    const virtualPrinter = await getVirtualPrinterStatus();
    const tunnel = getTunnelState();
    const auth = getAuthStateSafe();
    const fb = getFirebaseConfig();

    const defaultLocal = localPrinters.find((p) => p.sharedEnabled && !p.isVirtual) || localPrinters[0];
    const spoolerJobs = defaultLocal ? await getPrintJobs(defaultLocal.name) : [];

    const incomingJobs = db
      .prepare("SELECT * FROM print_jobs WHERE direction = 'incoming' ORDER BY created_at DESC LIMIT 80")
      .all();
    const outgoingJobs = db
      .prepare("SELECT * FROM print_jobs WHERE direction = 'outgoing' ORDER BY created_at DESC LIMIT 80")
      .all();
    const auditLogs = db
      .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 40')
      .all();

    res.json({
      app: { name: config.APP_NAME, deviceId: config.DEVICE_ID },
      auth,
      firebaseConfig: fb ? { ...fb } : null,
      settings,
      tunnel,
      virtualPrinter,
      localPrinters,
      spoolerJobs,
      incomingJobs,
      outgoingJobs,
      pendingCaptures: listPendingCaptures(),
      auditLogs,
      update: getUpdateState()
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load state' });
  }
});

router.get('/local/firebase-public-config', (_req, res) => {
  const fb = getFirebaseConfig();
  if (!fb) {
    return res.status(404).json({ error: 'Firebase config not set yet' });
  }
  return res.json(fb);
});

router.post('/local/firebase-config', async (req, res) => {
  try {
    const saved = saveFirebaseConfig(req.body || {});
    logAudit('firebase_configured', 'user', null, `Project: ${saved.projectId}`);
    res.json({ ok: true, firebaseConfig: saved, auth: getAuthStateSafe() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/local/auth/complete', async (req, res) => {
  try {
    const { uid, email, displayName, photoURL, idToken, refreshToken, expiresAt } = req.body || {};
    if (!uid || !idToken || !refreshToken) {
      return res.status(400).json({ error: 'Incomplete Firebase auth payload' });
    }
    const verified = await verifyIncomingFirebaseToken(idToken);
    if (!verified || verified.uid !== uid) {
      return res.status(401).json({ error: 'Could not verify Firebase ID token' });
    }

    const session = saveSession({
      uid: verified.uid,
      email: verified.email || email,
      displayName: verified.displayName || displayName || email,
      photoURL: photoURL || '',
      idToken,
      refreshToken,
      expiresAt: Number(expiresAt) || (Date.now() + 3500 * 1000)
    });

    logAudit('google_signin', session.email, null, `Signed in on ${getAppSettings().device_name}`);
    await publishDeviceHeartbeat();
    res.json({ ok: true, auth: getAuthStateSafe() });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Sign-in completion failed' });
  }
});

router.post('/local/auth/signout', async (_req, res) => {
  await markDeviceOfflineAndSignOut();
  logAudit('google_signout', 'user', null, 'Signed out');
  res.json({ ok: true, auth: getAuthStateSafe() });
});

router.get('/local/remote/devices', async (_req, res) => {
  const result = await listAccountDevices();
  res.json(result);
});

router.get('/local/remote/capabilities', async (req, res) => {
  try {
    const deviceId = String(req.query.deviceId || '').trim();
    const printerName = String(req.query.printerName || '').trim();
    if (!deviceId || !printerName) {
      return res.status(400).json({ error: 'deviceId and printerName are required' });
    }
    if (deviceId === config.DEVICE_ID) {
      const capabilities = await getPrinterCapabilities(printerName);
      return res.json({ printer: printerName, capabilities });
    }
    const data = await fetchRemotePrinterCapabilities(deviceId, printerName);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

async function submitOutgoingPrint({ targetDeviceId, printerName, filePath, originalFilename, fileSize, options }) {
  const settings = getAppSettings();
  const jobId = crypto.randomUUID();
  const trackingCode = 'VS-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + settings.job_expiry_minutes * 60 * 1000).toISOString();
  const ext = path.extname(originalFilename || '').toLowerCase() || '.pdf';

  const result = await sendFileToRemoteHost({
    targetDeviceId,
    printerName,
    filePath,
    originalFilename,
    options
  });

  db.prepare(`
    INSERT INTO print_jobs (
      id, tracking_code, direction, source_device_id, source_device_name,
      target_device_id, target_device_name, sender_email,
      original_filename, stored_filename, file_ext, file_size,
      copies, paper_size, color_mode, page_range, orientation,
      collate_pages, media_type, resolution, multiple_page,
      page_order, border_line, duplex, scaling, paper_source, watermark,
      printer_name, remote_job_id, status, status_detail, created_at, updated_at, expires_at
    ) VALUES (?, ?, 'outgoing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    jobId,
    result.remoteJob?.tracking_code || trackingCode,
    config.DEVICE_ID,
    settings.device_name,
    result.targetDevice.deviceId,
    result.targetDevice.deviceName,
    getAuthStateSafe().user?.email || '',
    originalFilename,
    '',
    ext,
    fileSize || 0,
    Number(options.copies) || 1,
    options.paper_size || 'A4',
    options.color_mode || 'bw',
    options.page_range || 'all',
    options.orientation || 'portrait',
    options.collate === false ? 0 : 1,
    options.media_type || 'Plain Paper',
    options.resolution || '600 dpi',
    options.multiple_page || 'normal',
    options.page_order || 'right_down',
    options.border_line || 'none',
    options.duplex || 'none',
    options.scaling || 'fit',
    options.paper_source || 'Auto Select',
    options.watermark || '',
    printerName,
    result.remoteJob?.id || '',
    result.remoteJob?.status || 'queued',
    `Sent via ${result.baseUrl.startsWith('http://') ? 'Direct LAN' : 'Secure Tunnel'} -> ${result.targetDevice.deviceName}`,
    now,
    now,
    expiresAt
  );

  logAudit('outgoing_job_sent', 'user', jobId, `${originalFilename} -> ${result.targetDevice.deviceName} / ${printerName}`);
  return db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);
}

router.post('/local/print/direct', (req, res) => {
  const upload = createClientUpload();
  upload(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'Please select a file to print' });

    const tempPath = req.file.path;
    try {
      const targetDeviceId = String(req.body?.target_device_id || '').trim();
      const printerName = String(req.body?.printer_name || '').trim();
      if (!targetDeviceId || !printerName) {
        return res.status(400).json({ error: 'Select a target PC and printer' });
      }

      const job = await submitOutgoingPrint({
        targetDeviceId,
        printerName,
        filePath: tempPath,
        originalFilename: req.file.originalname,
        fileSize: req.file.size,
        options: {
          copies: req.body?.copies,
          paper_size: req.body?.paper_size,
          color_mode: req.body?.color_mode,
          page_range: req.body?.page_range,
          orientation: req.body?.orientation,
          duplex: req.body?.duplex,
          multiple_page: req.body?.multiple_page,
          page_order: req.body?.page_order,
          border_line: req.body?.border_line,
          scaling: req.body?.scaling,
          watermark: req.body?.watermark
        }
      });
      return res.status(201).json({ job });
    } catch (sendErr) {
      return res.status(500).json({ error: sendErr.message || 'Remote print failed' });
    } finally {
      if (fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath); } catch {}
      }
    }
  });
});

router.post('/local/print/captured', async (req, res) => {
  const { capture_id, target_device_id, printer_name, ...options } = req.body || {};
  const cap = getPendingCapture(capture_id);
  if (!cap) {
    return res.status(404).json({ error: 'Captured print file expired or not found' });
  }
  if (!target_device_id || !printer_name) {
    return res.status(400).json({ error: 'Select a target PC and printer' });
  }

  try {
    const job = await submitOutgoingPrint({
      targetDeviceId: target_device_id,
      printerName: printer_name,
      filePath: cap.filePath,
      originalFilename: cap.filename,
      fileSize: cap.fileSize,
      options
    });
    consumePendingCapture(capture_id, true);
    return res.status(201).json({ job });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to forward captured print' });
  }
});

router.get('/local/captures/:id/preview', (req, res) => {
  const cap = getPendingCapture(req.params.id);
  if (!cap) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Content-Type', 'application/pdf');
  return res.sendFile(cap.filePath);
});

router.delete('/local/captures/:id', (req, res) => {
  consumePendingCapture(req.params.id, true);
  res.json({ ok: true });
});

router.get('/local/jobs/:id/sync', async (req, res) => {
  const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  if (job.direction === 'outgoing' && job.remote_job_id && job.target_device_id && !['completed', 'failed', 'expired'].includes(job.status)) {
    try {
      const data = await fetchRemoteJobStatus(job.target_device_id, job.remote_job_id);
      if (data?.job) {
        db.prepare(`
          UPDATE print_jobs
          SET status = ?, status_detail = ?, spooler_status = ?, updated_at = ?, printed_at = ?
          WHERE id = ?
        `).run(
          data.job.status,
          data.job.status_detail || job.status_detail,
          data.job.spooler_status || null,
          new Date().toISOString(),
          data.job.printed_at || null,
          job.id
        );
      }
    } catch {
      // Keep last known status
    }
  }
  return res.json({ job: db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(job.id) });
});

router.post('/local/virtual-printer/install', async (_req, res) => {
  try {
    const status = await installVirtualPrinter();
    logAudit('virtual_printer_installed', 'user', null, config.VIRTUAL_PRINTER_NAME);
    res.json({ ok: true, virtualPrinter: status });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to install virtual printer' });
  }
});

router.post('/local/virtual-printer/uninstall', async (_req, res) => {
  try {
    const status = await uninstallVirtualPrinter();
    logAudit('virtual_printer_uninstalled', 'user', null, config.VIRTUAL_PRINTER_NAME);
    res.json({ ok: true, virtualPrinter: status });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to uninstall virtual printer' });
  }
});

router.post('/local/settings', async (req, res) => {
  const body = req.body || {};
  const prevHost = getAppSettings().host_mode_enabled;

  if (body.device_name !== undefined && String(body.device_name).trim()) {
    setSetting('device_name', String(body.device_name).trim().slice(0, 60));
  }
  if (body.host_mode_enabled !== undefined) {
    setSetting('host_mode_enabled', body.host_mode_enabled ? 'true' : 'false');
  }
  if (body.emergency_stop !== undefined) {
    setSetting('emergency_stop', body.emergency_stop ? 'true' : 'false');
  }
  if (body.auto_delete_on_success !== undefined) {
    setSetting('auto_delete_on_success', body.auto_delete_on_success ? 'true' : 'false');
  }
  if (body.virtual_printer_auto_popup !== undefined) {
    setSetting('virtual_printer_auto_popup', body.virtual_printer_auto_popup ? 'true' : 'false');
  }
  if (body.default_remote_device_id !== undefined) {
    setSetting('default_remote_device_id', String(body.default_remote_device_id));
  }
  if (body.default_remote_printer_name !== undefined) {
    setSetting('default_remote_printer_name', String(body.default_remote_printer_name));
  }
  if (body.tunnel_provider !== undefined) {
    setSetting('tunnel_provider', body.tunnel_provider === 'ngrok_static' ? 'ngrok_static' : 'cloudflare_quick');
  }
  if (body.ngrok_domain !== undefined) {
    setSetting('ngrok_domain', cleanNgrokDomain(body.ngrok_domain));
  }
  if (body.ngrok_authtoken !== undefined && String(body.ngrok_authtoken).trim()) {
    setSetting('ngrok_authtoken', cleanNgrokToken(body.ngrok_authtoken));
  }

  const nextSettings = getAppSettings();
  if (!prevHost && nextSettings.host_mode_enabled) {
    startTunnel();
  } else if (prevHost && !nextSettings.host_mode_enabled) {
    stopTunnel();
  }

  await publishDeviceHeartbeat();
  res.json({ ok: true, settings: nextSettings, tunnel: getTunnelState() });
});

router.post('/local/printers/sharing', async (req, res) => {
  const { printer_name, shared_enabled, is_default } = req.body || {};
  if (!printer_name) return res.status(400).json({ error: 'printer_name required' });
  setPrinterSharing(printer_name, shared_enabled, is_default);
  await publishDeviceHeartbeat();
  const printers = syncLocalPrinters(await listPrinters());
  res.json({ ok: true, localPrinters: printers });
});

router.post('/local/printers/refresh', async (_req, res) => {
  clearCapabilitiesCache();
  const printers = syncLocalPrinters(await listPrinters(true));
  await publishDeviceHeartbeat();
  res.json({ ok: true, localPrinters: printers });
});

router.post('/local/tunnel/restart', (_req, res) => {
  restartTunnel();
  res.json({ ok: true, tunnel: getTunnelState() });
});

router.post('/local/jobs/:id/retry', (req, res) => {
  const job = db.prepare("SELECT * FROM print_jobs WHERE id = ? AND direction = 'incoming'").get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  db.prepare(`
    UPDATE print_jobs SET status = 'queued', status_detail = 'Retrying print...', updated_at = ?
    WHERE id = ?
  `).run(new Date().toISOString(), job.id);
  triggerQueue();
  res.json({ ok: true });
});

router.post('/local/jobs/:id/cancel', async (req, res) => {
  const job = db.prepare("SELECT * FROM print_jobs WHERE id = ? AND direction = 'incoming'").get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.spooler_job_id && job.printer_name) {
    await cancelSpoolerJob(job.printer_name, job.spooler_job_id);
  }
  db.prepare(`
    UPDATE print_jobs SET status = 'rejected', status_detail = 'Cancelled on Host PC', updated_at = ?
    WHERE id = ?
  `).run(new Date().toISOString(), job.id);
  deleteJobFiles(job);
  res.json({ ok: true });
});

router.post('/local/updates/check', async (_req, res) => {
  const update = await checkForUpdates(true);
  res.json({ ok: true, update });
});

router.post('/local/updates/install', async (_req, res) => {
  try {
    const current = getUpdateState();
    if (!current.updateAvailable) {
      await checkForUpdates(true);
    }
    const checked = getUpdateState();
    if (!checked.updateAvailable) {
      return res.status(400).json({ error: checked.error || 'Already up to date' });
    }
    if (!checked.isPackaged) {
      return res.status(400).json({ error: 'Auto-install only runs in the packaged VelaSpool.exe / installed app.' });
    }
    // Run download asynchronously so UI can poll progress
    downloadAndInstallUpdate().catch(() => {});
    return res.json({ ok: true, update: getUpdateState() });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Update failed' });
  }
});

let onAppUninstallExit = null;
router.setUninstallExitHandler = (fn) => {
  onAppUninstallExit = fn;
};

router.post('/local/uninstall-all', async (req, res) => {
  const deleteExe = Boolean(req.body?.deleteExe);
  try {
    await markDeviceOfflineAndSignOut();
    stopTunnel();
    await cleanupProgramDataIfAny();

    const isPackagedUserData = Boolean(process.env.VELASPOOL_USER_DATA);
    try { db.close(); } catch {}

    res.json({ ok: true, wiping: true });

    if (config.IS_WIN) {
      const pathsToDelete = isPackagedUserData
        ? [
            config.RUNTIME_DIR,
            path.join(process.env.LOCALAPPDATA || '', 'VelaSpool'),
            path.join(process.env.LOCALAPPDATA || '', 'velaspool-updater'),
            'C:\\ProgramData\\VelaSpool'
          ]
        : [
            config.DATA_DIR,
            config.UPLOADS_DIR,
            config.TEMP_PDF_DIR,
            'C:\\ProgramData\\VelaSpool'
          ];

      const portableExe = process.env.PORTABLE_EXECUTABLE_FILE || '';
      const esc = (p) => String(p || '').replace(/'/g, "''");
      const psDeletes = pathsToDelete
        .filter(Boolean)
        .map((p) => `Remove-Item -Path '${esc(p)}' -Recurse -Force -ErrorAction SilentlyContinue`)
        .join('; ');
      const exeDelete = deleteExe && portableExe && fs.existsSync(portableExe)
        ? `; Remove-Item -Path '${esc(portableExe)}' -Force -ErrorAction SilentlyContinue`
        : '';

      const cleanupCmd = `Start-Sleep -Milliseconds 1500; Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'VelaSpool' -ErrorAction SilentlyContinue; ${psDeletes}${exeDelete}`;

      setTimeout(() => {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', cleanupCmd],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        child.unref();
        if (typeof onAppUninstallExit === 'function') onAppUninstallExit();
        else process.exit(0);
      }, 250);
      return;
    }

    // macOS & Linux clean wipe
    const shEsc = (s) => String(s || '').replace(/'/g, "'\\''");
    const home = os.homedir();
    const posixPaths = isPackagedUserData
      ? [
          config.RUNTIME_DIR,
          config.VIRTUAL_SPOOL_DIR,
          path.join(home, '.cache', 'VelaSpool'),
          path.join(home, '.cache', 'velaspool-updater'),
          path.join(home, 'Library', 'Caches', 'com.velaspool.app'),
          path.join(home, 'Library', 'Caches', 'VelaSpool')
        ]
      : [config.DATA_DIR, config.UPLOADS_DIR, config.TEMP_PDF_DIR, config.VIRTUAL_SPOOL_DIR];

    const appImageFile = process.env.APPIMAGE || '';
    const extraDelete = deleteExe && appImageFile && fs.existsSync(appImageFile)
      ? `; rm -f '${shEsc(appImageFile)}'`
      : '';
    const rmCmd = `sleep 1.5; ${posixPaths.map((p) => `rm -rf '${shEsc(p)}'`).join('; ')}${extraDelete}`;

    setTimeout(() => {
      const child = spawn('sh', ['-c', rmCmd], { detached: true, stdio: 'ignore' });
      child.unref();
      if (typeof onAppUninstallExit === 'function') onAppUninstallExit();
      else process.exit(0);
    }, 250);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Cleanup failed' });
  }
});

module.exports = router;
