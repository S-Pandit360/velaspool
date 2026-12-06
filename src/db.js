const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_printers (
      name TEXT PRIMARY KEY,
      company TEXT NOT NULL DEFAULT 'Unknown',
      model TEXT NOT NULL DEFAULT '',
      driver_name TEXT NOT NULL DEFAULT '',
      port_name TEXT NOT NULL DEFAULT '',
      connection_type TEXT NOT NULL DEFAULT 'local',
      connection_label TEXT NOT NULL DEFAULT 'Local',
      is_virtual INTEGER NOT NULL DEFAULT 0,
      supports_color INTEGER NOT NULL DEFAULT 0,
      supports_duplex INTEGER NOT NULL DEFAULT 0,
      online INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'Normal',
      shared_enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS print_jobs (
      id TEXT PRIMARY KEY,
      tracking_code TEXT UNIQUE NOT NULL,
      direction TEXT NOT NULL DEFAULT 'incoming',
      source_device_id TEXT,
      source_device_name TEXT,
      target_device_id TEXT,
      target_device_name TEXT,
      sender_email TEXT,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      temp_pdf_path TEXT,
      file_ext TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      copies INTEGER NOT NULL DEFAULT 1,
      paper_size TEXT NOT NULL DEFAULT 'A4',
      color_mode TEXT NOT NULL DEFAULT 'bw',
      page_range TEXT NOT NULL DEFAULT 'all',
      orientation TEXT NOT NULL DEFAULT 'portrait',
      collate_pages INTEGER NOT NULL DEFAULT 1,
      media_type TEXT NOT NULL DEFAULT 'Plain Paper',
      resolution TEXT NOT NULL DEFAULT '600 dpi',
      multiple_page TEXT NOT NULL DEFAULT 'normal',
      page_order TEXT NOT NULL DEFAULT 'right_down',
      border_line TEXT NOT NULL DEFAULT 'none',
      duplex TEXT NOT NULL DEFAULT 'none',
      scaling TEXT NOT NULL DEFAULT 'fit',
      paper_source TEXT NOT NULL DEFAULT 'Auto Select',
      watermark TEXT NOT NULL DEFAULT '',
      printer_name TEXT,
      remote_job_id TEXT,
      status TEXT NOT NULL,
      status_detail TEXT,
      spooler_job_id INTEGER,
      spooler_status TEXT,
      error_message TEXT,
      files_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      printed_at TEXT,
      deleted_at TEXT,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL,
      job_id TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const defaults = {
    device_name: config.DEFAULT_DEVICE_NAME,
    host_mode_enabled: 'true',
    emergency_stop: 'false',
    auto_delete_on_success: String(config.AUTO_DELETE_ON_SUCCESS),
    max_file_size_mb: String(config.MAX_FILE_SIZE_MB),
    max_copies: String(config.MAX_COPIES),
    job_expiry_minutes: String(config.JOB_EXPIRY_MINUTES),
    tunnel_provider: 'cloudflare_quick',
    ngrok_domain: '',
    ngrok_authtoken: '',
    default_remote_device_id: '',
    default_remote_printer_name: '',
    virtual_printer_auto_popup: 'true'
  };

  const now = new Date().toISOString();
  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  for (const [key, value] of Object.entries(defaults)) {
    insertSetting.run(key, value, now);
  }
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value ?? ''), now);
}

function getAppSettings() {
  return {
    device_id: config.DEVICE_ID,
    device_name: getSetting('device_name', config.DEFAULT_DEVICE_NAME),
    host_mode_enabled: getSetting('host_mode_enabled', 'true') === 'true',
    emergency_stop: getSetting('emergency_stop', 'false') === 'true',
    auto_delete_on_success: getSetting('auto_delete_on_success', 'true') === 'true',
    max_file_size_mb: Number(getSetting('max_file_size_mb', String(config.MAX_FILE_SIZE_MB))) || 35,
    max_copies: Number(getSetting('max_copies', String(config.MAX_COPIES))) || 50,
    job_expiry_minutes: Number(getSetting('job_expiry_minutes', String(config.JOB_EXPIRY_MINUTES))) || 120,
    tunnel_provider: getSetting('tunnel_provider', 'cloudflare_quick'),
    ngrok_domain: getSetting('ngrok_domain', ''),
    ngrok_authtoken: getSetting('ngrok_authtoken', ''),
    default_remote_device_id: getSetting('default_remote_device_id', ''),
    default_remote_printer_name: getSetting('default_remote_printer_name', ''),
    virtual_printer_auto_popup: getSetting('virtual_printer_auto_popup', 'true') === 'true'
  };
}

function syncLocalPrinters(detectedPrinters) {
  const now = new Date().toISOString();
  const existingRows = db.prepare('SELECT * FROM local_printers').all();
  const existingMap = new Map(existingRows.map((r) => [r.name.toLowerCase(), r]));

  const upsert = db.prepare(`
    INSERT INTO local_printers (
      name, company, model, driver_name, port_name, connection_type, connection_label,
      is_virtual, supports_color, supports_duplex, online, status, shared_enabled, is_default, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      company = excluded.company,
      model = excluded.model,
      driver_name = excluded.driver_name,
      port_name = excluded.port_name,
      connection_type = excluded.connection_type,
      connection_label = excluded.connection_label,
      is_virtual = excluded.is_virtual,
      supports_color = excluded.supports_color,
      supports_duplex = excluded.supports_duplex,
      online = excluded.online,
      status = excluded.status,
      last_seen_at = excluded.last_seen_at
  `);

  const seenNames = new Set();
  for (const p of detectedPrinters) {
    seenNames.add(p.name.toLowerCase());
    const prev = existingMap.get(p.name.toLowerCase());
    const defaultShare = p.isVirtual ? 0 : 1;
    const sharedEnabled = prev ? (p.isVelaSpoolVirtual ? 0 : prev.shared_enabled) : defaultShare;
    const isDefault = prev ? prev.is_default : (p.isWindowsDefault && !p.isVirtual ? 1 : 0);

    upsert.run(
      p.name,
      p.company || 'Unknown',
      p.model || p.name,
      p.driverName || '',
      p.portName || '',
      p.connectionType || 'local',
      p.connectionLabel || 'Local',
      p.isVirtual ? 1 : 0,
      p.supportsColor ? 1 : 0,
      p.supportsDuplex ? 1 : 0,
      p.online ? 1 : 0,
      p.status || 'Normal',
      sharedEnabled,
      isDefault,
      now
    );
  }

  for (const prev of existingRows) {
    if (!seenNames.has(prev.name.toLowerCase())) {
      db.prepare('DELETE FROM local_printers WHERE name = ?').run(prev.name);
    }
  }

  return detectedPrinters.map((p) => {
    const row = db.prepare('SELECT * FROM local_printers WHERE name = ?').get(p.name);
    return {
      ...p,
      sharedEnabled: row ? Boolean(row.shared_enabled) : !p.isVirtual,
      isDefault: row ? Boolean(row.is_default) : Boolean(p.isWindowsDefault)
    };
  });
}

function setPrinterSharing(printerName, sharedEnabled, isDefault) {
  if (sharedEnabled !== undefined) {
    db.prepare('UPDATE local_printers SET shared_enabled = ? WHERE name = ?')
      .run(sharedEnabled ? 1 : 0, printerName);
  }
  if (isDefault) {
    db.prepare('UPDATE local_printers SET is_default = 0').run();
    db.prepare('UPDATE local_printers SET is_default = 1 WHERE name = ?').run(printerName);
  }
}

function logAudit(eventType, actor, jobId, message) {
  db.prepare(`
    INSERT INTO audit_logs (event_type, actor, job_id, message, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(eventType, actor, jobId || null, message, new Date().toISOString());
}

initDatabase();

module.exports = {
  db,
  getSetting,
  setSetting,
  getAppSettings,
  syncLocalPrinters,
  setPrinterSharing,
  logAudit
};
