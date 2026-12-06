const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const { db, getAppSettings, syncLocalPrinters, logAudit } = require('../db');
const { loadSession, verifyIncomingFirebaseToken } = require('../firebaseService');
const { listPrinters, getPrinterCapabilities } = require('../spooler');
const { triggerQueue } = require('../printWorker');

const router = express.Router();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.pdf';
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});

function createUploadMiddleware() {
  const settings = getAppSettings();
  const maxBytes = Math.max(1, settings.max_file_size_mb) * 1024 * 1024;
  return multer({
    storage,
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!config.ALLOWED_EXTENSIONS.has(ext)) {
        return cb(new Error(`File type "${ext || 'unknown'}" is not allowed.`));
      }
      return cb(null, true);
    }
  }).single('document');
}

async function requireSameAccountAuth(req, res, next) {
  const settings = getAppSettings();
  if (!settings.host_mode_enabled) {
    return res.status(503).json({ error: 'Printer sharing (Host Mode) is disabled on this PC.' });
  }

  const hostSession = loadSession();
  if (!hostSession || !hostSession.uid) {
    return res.status(401).json({ error: 'Host PC is not signed in with Google.' });
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Missing Firebase authorization token.' });
  }

  try {
    const caller = await verifyIncomingFirebaseToken(token);
    if (!caller || caller.uid !== hostSession.uid) {
      return res.status(403).json({ error: 'Account mismatch: sign in with the same Gmail account.' });
    }
    req.remoteCaller = caller;
    return next();
  } catch (err) {
    return res.status(401).json({ error: err.message || 'Token verification failed' });
  }
}

router.use('/remote', requireSameAccountAuth);

router.get('/remote/ping', (_req, res) => {
  const settings = getAppSettings();
  res.json({
    ok: true,
    deviceId: config.DEVICE_ID,
    deviceName: settings.device_name,
    emergencyStop: settings.emergency_stop
  });
});

router.get('/remote/printers', async (_req, res) => {
  try {
    const synced = syncLocalPrinters(await listPrinters());
    const shared = synced.filter((p) => p.sharedEnabled && !p.isVelaSpoolVirtual);
    res.json({ printers: shared });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/remote/printers/:name/capabilities', async (req, res) => {
  try {
    const printerName = decodeURIComponent(req.params.name || '');
    const capabilities = await getPrinterCapabilities(printerName);
    res.json({ printer: printerName, capabilities });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/remote/print', (req, res) => {
  const upload = createUploadMiddleware();
  upload(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || 'Upload error' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No document file attached' });
    }

    const cleanupUpload = () => {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        try { fs.unlinkSync(req.file.path); } catch {}
      }
    };

    try {
      const settings = getAppSettings();
      if (settings.emergency_stop) {
        cleanupUpload();
        return res.status(503).json({ error: 'Emergency Stop is active on the Host PC.' });
      }

      const synced = syncLocalPrinters(await listPrinters());
      const shared = synced.filter((p) => p.sharedEnabled && !p.isVelaSpoolVirtual);
      const requestedPrinter = String(req.body?.printer_name || '').trim();
      const targetPrinter =
        shared.find((p) => p.name.toLowerCase() === requestedPrinter.toLowerCase()) ||
        shared.find((p) => p.isDefault) ||
        shared[0];

      if (!targetPrinter) {
        cleanupUpload();
        return res.status(400).json({ error: 'No shared printer is available on this Host PC.' });
      }

      const copies = Math.min(settings.max_copies, Math.max(1, Number(req.body?.copies) || 1));
      const requestedColor = config.ALLOWED_COLOR_MODES.includes(req.body?.color_mode) ? req.body.color_mode : 'bw';
      const colorMode = targetPrinter.supportsColor ? requestedColor : 'bw';

      const requestedDuplex = config.ALLOWED_DUPLEX_MODES.includes(req.body?.duplex) ? req.body.duplex : 'none';
      const duplex = targetPrinter.supportsDuplex ? requestedDuplex : 'none';

      const paperSize = config.ALLOWED_PAPER_SIZES.includes(req.body?.paper_size) ? req.body.paper_size : 'A4';
      const orientation = config.ALLOWED_ORIENTATIONS.includes(req.body?.orientation) ? req.body.orientation : 'portrait';
      const multiplePage = config.ALLOWED_MULTIPLE_PAGE.includes(req.body?.multiple_page) ? req.body.multiple_page : 'normal';
      const pageOrder = req.body?.page_order === 'down_right' ? 'down_right' : 'right_down';
      const borderLine = ['none', 'solid', 'dashed'].includes(req.body?.border_line) ? req.body.border_line : 'none';
      const scaling = config.ALLOWED_SCALING.includes(req.body?.scaling) ? req.body.scaling : 'fit';
      const pageRange = String(req.body?.page_range || 'all').trim() || 'all';
      const watermark = String(req.body?.watermark || '').trim().slice(0, 48);

      const jobId = crypto.randomUUID();
      const trackingCode = 'VS-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + settings.job_expiry_minutes * 60 * 1000).toISOString();
      const ext = path.extname(req.file.originalname || '').toLowerCase() || '.pdf';

      db.prepare(`
        INSERT INTO print_jobs (
          id, tracking_code, direction, source_device_id, source_device_name,
          target_device_id, target_device_name, sender_email,
          original_filename, stored_filename, file_ext, file_size,
          copies, paper_size, color_mode, page_range, orientation,
          collate_pages, media_type, resolution, multiple_page,
          page_order, border_line, duplex, scaling, paper_source, watermark,
          printer_name, status, status_detail, created_at, updated_at, expires_at
        ) VALUES (?, ?, 'incoming', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
      `).run(
        jobId,
        trackingCode,
        String(req.body?.source_device_id || ''),
        String(req.body?.source_device_name || 'Remote PC'),
        config.DEVICE_ID,
        settings.device_name,
        req.remoteCaller.email || '',
        req.file.originalname || 'document.pdf',
        req.file.filename,
        ext,
        req.file.size,
        copies,
        paperSize,
        colorMode,
        pageRange,
        orientation,
        req.body?.collate === 'false' ? 0 : 1,
        String(req.body?.media_type || 'Plain Paper'),
        String(req.body?.resolution || '600 dpi'),
        multiplePage,
        pageOrder,
        borderLine,
        duplex,
        scaling,
        String(req.body?.paper_source || 'Auto Select'),
        watermark,
        targetPrinter.name,
        `Queued from ${req.body?.source_device_name || 'Remote PC'}`,
        now,
        now,
        expiresAt
      );

      logAudit('remote_job_received', req.remoteCaller.email || 'remote', jobId, `${req.file.originalname} -> ${targetPrinter.name}`);
      triggerQueue();

      const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);
      return res.status(201).json({ job });
    } catch (err) {
      cleanupUpload();
      return res.status(500).json({ error: err.message || 'Failed to accept remote print job' });
    }
  });
});

router.get('/remote/jobs/:id', (req, res) => {
  const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  return res.json({ job });
});

module.exports = router;
