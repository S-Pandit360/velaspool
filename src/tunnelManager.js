const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const config = require('./config');
const { getSetting } = require('./db');

const execFileAsync = promisify(execFile);

let child = null;
let restartTimer = null;
let stopped = false;
let onUrlChangeCallback = null;
let downloadingBinPromise = null;

const state = {
  enabled: Boolean(config.ENABLE_TUNNEL),
  provider: 'cloudflare_quick',
  isStatic: false,
  running: false,
  publicUrl: null,
  qrDataUrl: null,
  lastError: null,
  updatedAt: null
};

function getLanUrls() {
  const ifaces = os.networkInterfaces();
  const urls = [];
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${config.PORT}`);
      }
    }
  }
  return urls;
}

function getManagedCloudflaredPath() {
  const binDir = path.join(config.DATA_DIR, 'bin');
  return path.join(binDir, config.IS_WIN ? 'cloudflared.exe' : 'cloudflared');
}

function resolveCloudflaredPath() {
  const binName = config.IS_WIN ? 'cloudflared.exe' : 'cloudflared';
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', binName) : '',
    path.join(config.ROOT_DIR, 'bin', binName),
    getManagedCloudflaredPath(),
    config.CLOUDFLARED_PATH
  ];
  if (config.IS_WIN) {
    candidates.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe'
    );
  } else {
    candidates.push(
      '/opt/homebrew/bin/cloudflared',
      '/usr/local/bin/cloudflared',
      '/usr/bin/cloudflared'
    );
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

async function ensureCloudflaredBinary() {
  const existing = resolveCloudflaredPath();
  if (existing) return existing;

  // Check if cloudflared is already in PATH
  try {
    await execFileAsync(config.IS_WIN ? 'where' : 'which', ['cloudflared'], { timeout: 3000 });
    return 'cloudflared';
  } catch {}

  if (config.IS_WIN) return 'cloudflared';

  if (downloadingBinPromise) return downloadingBinPromise;

  downloadingBinPromise = (async () => {
    const dest = getManagedCloudflaredPath();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';

    if (config.IS_MAC) {
      const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${arch}.tgz`;
      const tgzPath = dest + '.tgz';
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`Failed to download cloudflared (${resp.status})`);
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(tgzPath, buf);
      await execFileAsync('tar', ['-xzf', tgzPath, '-C', path.dirname(dest)]);
      try { fs.unlinkSync(tgzPath); } catch {}
      fs.chmodSync(dest, 0o755);
      return dest;
    }

    // Linux
    const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to download cloudflared (${resp.status})`);
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(dest, buf);
    fs.chmodSync(dest, 0o755);
    return dest;
  })();

  try {
    return await downloadingBinPromise;
  } finally {
    downloadingBinPromise = null;
  }
}

function resolveNgrokPath() {
  const binName = config.IS_WIN ? 'ngrok.exe' : 'ngrok';
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', binName) : '',
    path.join(config.ROOT_DIR, 'bin', binName)
  ];
  if (config.IS_WIN) {
    candidates.push(
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'ngrok.exe'),
      'C:\\Program Files\\ngrok\\ngrok.exe'
    );
  } else {
    candidates.push('/opt/homebrew/bin/ngrok', '/usr/local/bin/ngrok', '/usr/bin/ngrok');
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'ngrok';
}

async function updatePublicUrl(url) {
  if (!url) return;
  if (state.publicUrl === url && state.qrDataUrl) return;
  state.publicUrl = url;
  state.lastError = null;
  state.updatedAt = new Date().toISOString();
  try {
    state.qrDataUrl = await QRCode.toDataURL(url, { width: 200, margin: 1 });
  } catch {
    state.qrDataUrl = null;
  }
  console.log(`VelaSpool Tunnel URL (${state.provider}): ${url}`);
  if (typeof onUrlChangeCallback === 'function') {
    onUrlChangeCallback(url);
  }
}

function parseCloudflareChunk(chunk) {
  const text = chunk.toString('utf8');
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match) {
    updatePublicUrl(match[0]);
  }
  if (/failed to|error|unable to|ERR /i.test(text) && !state.publicUrl) {
    const lines = text.trim().split(/\r?\n/);
    state.lastError = lines[lines.length - 1].slice(0, 220);
  }
}

function parseNgrokChunk(chunk) {
  const text = chunk.toString('utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.url && String(obj.url).startsWith('https://')) {
        updatePublicUrl(obj.url);
      }
      if (obj.err) {
        state.lastError = String(obj.err).slice(0, 220);
      }
    } catch {
      const urlMatch = line.match(/https:\/\/[a-z0-9.-]+/i);
      if (urlMatch && line.includes('started tunnel')) {
        updatePublicUrl(urlMatch[0]);
      }
    }
  }
}

function cleanNgrokDomain(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const urlMatch = str.match(/https?:\/\/([a-z0-9.-]+)/i);
  if (urlMatch) return urlMatch[1].toLowerCase();
  return str.replace(/^https?:\/\//i, '').split(/[\/\s]+/)[0].toLowerCase();
}

function cleanNgrokToken(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const eqMatch = str.match(/--authtoken=([^\s]+)/i);
  if (eqMatch) return eqMatch[1];
  const parts = str.split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] || '';
}

async function startTunnel() {
  if (!config.ENABLE_TUNNEL) return;
  if (getSetting('host_mode_enabled', 'true') !== 'true') return;
  stopped = false;
  if (child) return;

  const provider = getSetting('tunnel_provider', 'cloudflare_quick');
  const ngrokToken = cleanNgrokToken(getSetting('ngrok_authtoken', ''));
  const ngrokDomain = cleanNgrokDomain(getSetting('ngrok_domain', ''));

  state.provider = provider;
  state.publicUrl = null;
  state.qrDataUrl = null;
  state.lastError = null;

  let binPath;
  let args;

  try {
    if (provider === 'ngrok_static' && ngrokToken && ngrokDomain) {
      state.isStatic = true;
      binPath = resolveNgrokPath();
      args = [
        'http',
        `--domain=${ngrokDomain}`,
        `--authtoken=${ngrokToken}`,
        `http://127.0.0.1:${config.PORT}`,
        '--log=stdout',
        '--log-format=json'
      ];
    } else {
      state.provider = 'cloudflare_quick';
      state.isStatic = false;
      binPath = await ensureCloudflaredBinary();
      args = ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${config.PORT}`];
    }
  } catch (err) {
    state.running = false;
    state.lastError = err.message || 'Could not locate tunnel binary';
    scheduleRestart();
    return;
  }

  if (stopped || child) return;

  try {
    child = spawn(binPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    state.running = false;
    state.lastError = err.message;
    scheduleRestart();
    return;
  }

  state.running = true;
  if (state.provider === 'ngrok_static') {
    child.stdout.on('data', parseNgrokChunk);
    child.stderr.on('data', parseNgrokChunk);
  } else {
    child.stdout.on('data', parseCloudflareChunk);
    child.stderr.on('data', parseCloudflareChunk);
  }

  child.on('error', (err) => {
    state.running = false;
    state.lastError = err.message;
    child = null;
    scheduleRestart();
  });

  child.on('exit', (code) => {
    state.running = false;
    child = null;
    if (!stopped && getSetting('host_mode_enabled', 'true') === 'true') {
      if (!state.lastError && code !== 0) {
        state.lastError = `Tunnel process exited (code ${code}), retrying...`;
      }
      scheduleRestart();
    }
  });
}

function scheduleRestart() {
  if (stopped || restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startTunnel();
  }, 10000);
}

function stopTunnel() {
  stopped = true;
  state.running = false;
  state.publicUrl = null;
  state.qrDataUrl = null;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (child) {
    try { child.kill(); } catch {}
    child = null;
  }
}

function restartTunnel() {
  stopTunnel();
  setTimeout(() => startTunnel(), 400);
}

function getTunnelState() {
  return {
    ...state,
    lanUrls: getLanUrls(),
    localUrl: `http://localhost:${config.PORT}`
  };
}

process.on('exit', stopTunnel);
process.on('SIGINT', () => { stopTunnel(); process.exit(0); });
process.on('SIGTERM', () => { stopTunnel(); process.exit(0); });

module.exports = {
  startTunnel,
  stopTunnel,
  restartTunnel,
  getTunnelState,
  cleanNgrokDomain,
  cleanNgrokToken,
  setOnUrlChange: (fn) => { onUrlChangeCallback = fn; }
};
