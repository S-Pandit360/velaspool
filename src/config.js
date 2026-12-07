const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

const ROOT_DIR = path.resolve(__dirname, '..');
const RUNTIME_DIR = process.env.VELASPOOL_USER_DATA
  ? path.resolve(process.env.VELASPOOL_USER_DATA)
  : ROOT_DIR;

const envPath = fs.existsSync(path.join(RUNTIME_DIR, '.env'))
  ? path.join(RUNTIME_DIR, '.env')
  : path.join(ROOT_DIR, '.env');
require('dotenv').config({ path: envPath });

const DATA_DIR = path.join(RUNTIME_DIR, 'data');
const UPLOADS_DIR = path.join(RUNTIME_DIR, 'uploads');
const TEMP_PDF_DIR = path.join(RUNTIME_DIR, 'temp_pdfs');

for (const dir of [DATA_DIR, UPLOADS_DIR, TEMP_PDF_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function resolveSumatraPdfPath() {
  const unpacked = path.join(
    ROOT_DIR.replace('app.asar', 'app.asar.unpacked'),
    'node_modules',
    'pdf-to-printer',
    'dist',
    'SumatraPDF-3.4.6-32.exe'
  );
  if (fs.existsSync(unpacked)) return unpacked;
  return undefined;
}

function getOrCreateDeviceId() {
  const deviceFile = path.join(DATA_DIR, 'device.id');
  if (fs.existsSync(deviceFile)) {
    const existing = fs.readFileSync(deviceFile, 'utf8').trim();
    if (existing) return existing;
  }
  const id = 'pc-' + crypto.randomUUID().slice(0, 12);
  fs.writeFileSync(deviceFile, id, 'utf8');
  return id;
}

function loadBundledFirebaseConfig() {
  const candidates = [
    path.join(DATA_DIR, 'firebase-config.json'),
    path.join(RUNTIME_DIR, 'firebase-config.json'),
    path.join(ROOT_DIR, 'firebase-config.json')
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && parsed.apiKey && parsed.projectId) {
          return {
            apiKey: String(parsed.apiKey).trim(),
            authDomain: String(parsed.authDomain || `${parsed.projectId}.firebaseapp.com`).trim(),
            projectId: String(parsed.projectId).trim(),
            databaseURL: String(parsed.databaseURL || '').trim().replace(/\/+$/, '')
          };
        }
      } catch {
        // Ignore malformed JSON
      }
    }
  }
  if (process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID) {
    return {
      apiKey: process.env.FIREBASE_API_KEY.trim(),
      authDomain: (process.env.FIREBASE_AUTH_DOMAIN || `${process.env.FIREBASE_PROJECT_ID.trim()}.firebaseapp.com`).trim(),
      projectId: process.env.FIREBASE_PROJECT_ID.trim(),
      databaseURL: (process.env.FIREBASE_DATABASE_URL || '').trim().replace(/\/+$/, '')
    };
  }
  return null;
}

function resolveVirtualSpoolPaths() {
  if (IS_WIN) {
    const dir = 'C:\\ProgramData\\VelaSpool\\spool';
    return { dir, file: path.join(dir, 'spool.pdf') };
  }
  if (IS_LINUX) {
    // Shared spool directory readable by user VelaSpool and writable by CUPS backend
    const dir = '/tmp/velaspool-spool';
    return { dir, file: path.join(dir, 'spool.pdf') };
  }
  // macOS: ~/Library/PDF Services script copies PDFs into DATA_DIR/spool
  const dir = path.join(DATA_DIR, 'spool');
  return { dir, file: path.join(dir, 'spool.pdf') };
}

const { dir: VIRTUAL_SPOOL_DIR, file: VIRTUAL_SPOOL_FILE } = resolveVirtualSpoolPaths();
const VIRTUAL_PRINTER_NAME = IS_WIN
  ? 'VelaSpool Remote Printer'
  : IS_MAC
    ? 'Print via VelaSpool'
    : 'VelaSpool-Remote-Printer';

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.xlsx',
  '.xls',
  '.jpg',
  '.jpeg',
  '.png',
  '.txt'
]);

const ALLOWED_PAPER_SIZES = ['A4', 'Letter', 'Legal', 'Executive', 'A5', 'A6'];
const ALLOWED_COLOR_MODES = ['bw', 'color'];
const ALLOWED_ORIENTATIONS = ['portrait', 'landscape'];
const ALLOWED_DUPLEX_MODES = ['none', 'long_edge', 'short_edge'];
const ALLOWED_MULTIPLE_PAGE = ['normal', '2in1', '4in1', '6in1', '9in1', '16in1'];
const ALLOWED_SCALING = ['fit', 'shrink', 'noscale'];

module.exports = {
  APP_NAME: 'VelaSpool',
  IS_WIN,
  IS_MAC,
  IS_LINUX,
  ROOT_DIR,
  RUNTIME_DIR,
  DATA_DIR,
  UPLOADS_DIR,
  TEMP_PDF_DIR,
  DB_PATH: path.join(DATA_DIR, 'velaspool.db'),
  AUTH_SESSION_PATH: path.join(DATA_DIR, 'auth-session.json'),
  FIREBASE_CONFIG_PATH: path.join(DATA_DIR, 'firebase-config.json'),
  DEVICE_ID: getOrCreateDeviceId(),
  DEFAULT_DEVICE_NAME: os.hostname() || (IS_MAC ? 'Mac' : IS_LINUX ? 'Linux PC' : 'Windows PC'),
  SUMATRA_PDF_PATH: resolveSumatraPdfPath(),
  VIRTUAL_PRINTER_NAME,
  VIRTUAL_SPOOL_DIR,
  VIRTUAL_SPOOL_FILE,
  PORT: Number(process.env.PORT) || 3090,
  HOST: process.env.HOST || '0.0.0.0',
  ENABLE_TUNNEL: process.env.ENABLE_TUNNEL !== 'false',
  CLOUDFLARED_PATH: process.env.CLOUDFLARED_PATH || '',
  MAX_FILE_SIZE_MB: Number(process.env.MAX_FILE_SIZE_MB) || 35,
  MAX_COPIES: Number(process.env.MAX_COPIES) || 50,
  JOB_EXPIRY_MINUTES: Number(process.env.JOB_EXPIRY_MINUTES) || 120,
  CLEANUP_INTERVAL_SECONDS: Number(process.env.CLEANUP_INTERVAL_SECONDS) || 60,
  AUTO_DELETE_ON_SUCCESS: process.env.AUTO_DELETE_ON_SUCCESS !== 'false',
  loadBundledFirebaseConfig,
  ALLOWED_EXTENSIONS,
  ALLOWED_PAPER_SIZES,
  ALLOWED_COLOR_MODES,
  ALLOWED_ORIENTATIONS,
  ALLOWED_DUPLEX_MODES,
  ALLOWED_MULTIPLE_PAGE,
  ALLOWED_SCALING
};
