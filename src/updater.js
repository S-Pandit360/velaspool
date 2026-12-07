const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const config = require('./config');
const pkg = require('../package.json');
const { db } = require('./db');
const { stopTunnel } = require('./tunnelManager');

const GITHUB_OWNER = 'S-Pandit360';
const GITHUB_REPO = 'velaspool';
const CURRENT_VERSION = String(pkg.version || '1.0.1').replace(/^v/i, '');

let checkTimer = null;
let onExitForUpdate = null;

const state = {
  currentVersion: CURRENT_VERSION,
  platform: process.platform,
  arch: process.arch,
  status: 'idle',
  updateAvailable: false,
  latestVersion: null,
  releaseUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
  releaseNotes: '',
  assetName: null,
  assetUrl: null,
  assetSize: 0,
  downloadedBytes: 0,
  progress: 0,
  downloadedFilePath: null,
  lastCheckedAt: null,
  error: null,
  isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE),
  isPackaged: false
};

function parseSemver(v) {
  const parts = String(v || '0.0.0')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

function isNewerVersion(latest, current) {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

function pickReleaseAsset(assets) {
  if (!Array.isArray(assets) || !assets.length) return null;

  if (config.IS_MAC) {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x64';
    return (
      assets.find((a) => new RegExp(`mac.*${archTag}.*\\.zip$`, 'i').test(a.name)) ||
      assets.find((a) => new RegExp(`mac.*${archTag}.*\\.dmg$`, 'i').test(a.name)) ||
      assets.find((a) => /\.zip$/i.test(a.name) && /mac|darwin/i.test(a.name)) ||
      assets.find((a) => /\.dmg$/i.test(a.name)) ||
      null
    );
  }

  if (config.IS_LINUX) {
    const isArm = process.arch === 'arm64';
    const archRegex = isArm ? /arm64|aarch64/i : /x86_64|amd64|x64/i;
    if (process.env.APPIMAGE) {
      return (
        assets.find((a) => /\.AppImage$/i.test(a.name) && archRegex.test(a.name)) ||
        assets.find((a) => /\.AppImage$/i.test(a.name)) ||
        null
      );
    }
    return (
      assets.find((a) => /\.deb$/i.test(a.name) && archRegex.test(a.name)) ||
      assets.find((a) => /\.AppImage$/i.test(a.name) && archRegex.test(a.name)) ||
      assets.find((a) => /\.(AppImage|deb)$/i.test(a.name)) ||
      null
    );
  }

  // Windows
  if (state.isPortable) {
    return (
      assets.find((a) => a.name.toLowerCase() === 'velaspool.exe') ||
      assets.find((a) => /\.exe$/i.test(a.name) && !/setup/i.test(a.name)) ||
      null
    );
  }
  return (
    assets.find((a) => a.name.toLowerCase() === 'velaspool-setup.exe') ||
    assets.find((a) => /setup.*\.exe$/i.test(a.name)) ||
    assets.find((a) => /\.exe$/i.test(a.name)) ||
    null
  );
}

async function checkForUpdates(manual = false) {
  if (state.status === 'downloading' || state.status === 'installing') {
    return getUpdateState();
  }

  state.status = 'checking';
  state.error = null;

  try {
    const resp = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `VelaSpool/${CURRENT_VERSION}`
        }
      }
    );

    if (!resp.ok) {
      throw new Error(`GitHub check failed (HTTP ${resp.status})`);
    }

    const release = await resp.json();
    const tag = String(release.tag_name || '').trim();
    const latestClean = tag.replace(/^v/i, '');
    const asset = pickReleaseAsset(release.assets);

    state.lastCheckedAt = new Date().toISOString();
    state.latestVersion = latestClean || CURRENT_VERSION;
    state.releaseUrl = release.html_url || state.releaseUrl;
    state.releaseNotes = String(release.body || '').slice(0, 600);

    if (latestClean && isNewerVersion(latestClean, CURRENT_VERSION) && asset?.browser_download_url) {
      state.updateAvailable = true;
      state.assetName = asset.name;
      state.assetUrl = asset.browser_download_url;
      state.assetSize = Number(asset.size || 0);
      state.status = 'available';
    } else {
      state.updateAvailable = false;
      state.assetName = asset?.name || null;
      state.assetUrl = asset?.browser_download_url || null;
      state.assetSize = Number(asset.size || 0);
      state.status = 'up_to_date';
    }
  } catch (err) {
    state.lastCheckedAt = new Date().toISOString();
    if (manual) {
      state.status = 'error';
      state.error = err.message || 'Could not reach GitHub Releases';
    } else {
      state.status = state.updateAvailable ? 'available' : 'idle';
    }
  }

  return getUpdateState();
}

async function downloadAndInstallUpdate() {
  if (state.status === 'downloading' || state.status === 'installing') {
    return getUpdateState();
  }

  if (!state.updateAvailable || !state.assetUrl) {
    await checkForUpdates(true);
  }
  if (!state.updateAvailable || !state.assetUrl) {
    throw new Error(state.error || 'Already running the latest version.');
  }

  if (!state.isPackaged) {
    throw new Error('Auto-install only runs in the packaged desktop application (not npm dev mode).');
  }

  state.status = 'downloading';
  state.error = null;
  state.downloadedBytes = 0;
  state.progress = 0;

  const safeTag = (state.latestVersion || 'latest').replace(/[^a-zA-Z0-9._-]/g, '_');
  const tempDest = path.join(os.tmpdir(), `velaspool-update-${safeTag}-${state.assetName}`);

  try {
    const resp = await fetch(state.assetUrl, {
      headers: { 'User-Agent': `VelaSpool/${CURRENT_VERSION}` }
    });
    if (!resp.ok || !resp.body) {
      throw new Error(`Failed to download update (HTTP ${resp.status})`);
    }

    const total = Number(resp.headers.get('content-length')) || state.assetSize || 0;
    state.assetSize = total;

    const reader = resp.body.getReader();
    const outStream = fs.createWriteStream(tempDest);

    const nodeStream = new Readable({
      async read() {
        try {
          const { done, value } = await reader.read();
          if (done) {
            this.push(null);
            return;
          }
          state.downloadedBytes += value.byteLength;
          if (total > 0) {
            state.progress = Math.min(99, Math.round((state.downloadedBytes / total) * 100));
          }
          this.push(Buffer.from(value));
        } catch (err) {
          this.destroy(err);
        }
      }
    });

    await pipeline(nodeStream, outStream);

    const finalStat = fs.statSync(tempDest);
    if (finalStat.size < 10 * 1024 * 1024) {
      throw new Error('Downloaded update file looks incomplete.');
    }
    if (total > 0 && finalStat.size !== total) {
      throw new Error(`Downloaded size mismatch (${finalStat.size} vs ${total} bytes).`);
    }

    state.progress = 100;
    state.downloadedFilePath = tempDest;
    state.status = 'installing';

    launchUpdaterAndExit(tempDest);
    return getUpdateState();
  } catch (err) {
    if (fs.existsSync(tempDest)) {
      try { fs.unlinkSync(tempDest); } catch {}
    }
    state.status = 'error';
    state.error = err.message || 'Update download failed';
    throw err;
  }
}

function launchUpdaterAndExit(downloadedPath) {
  stopTunnel();
  try { db.close(); } catch {}

  if (config.IS_MAC) {
    const shEsc = (s) => String(s || '').replace(/'/g, "'\\''");
    let shScript;
    if (downloadedPath.toLowerCase().endsWith('.zip')) {
      // process.execPath on macOS is .../VelaSpool.app/Contents/MacOS/VelaSpool
      const appBundle = path.resolve(process.execPath, '..', '..', '..');
      const extractDir = `${downloadedPath}-extract`;
      shScript = `
        sleep 2
        rm -rf '${shEsc(extractDir)}'
        mkdir -p '${shEsc(extractDir)}'
        ditto -xk '${shEsc(downloadedPath)}' '${shEsc(extractDir)}'
        NEW_APP=$(find '${shEsc(extractDir)}' -maxdepth 2 -name '*.app' | head -n 1)
        if [ -n "$NEW_APP" ]; then
          rm -rf '${shEsc(appBundle)}'
          mv "$NEW_APP" '${shEsc(appBundle)}'
        fi
        rm -rf '${shEsc(extractDir)}' '${shEsc(downloadedPath)}'
        open '${shEsc(appBundle)}'
      `;
    } else {
      shScript = `sleep 1; open '${shEsc(downloadedPath)}'`;
    }

    setTimeout(() => {
      const child = spawn('sh', ['-c', shScript], { detached: true, stdio: 'ignore' });
      child.unref();
      if (typeof onExitForUpdate === 'function') onExitForUpdate();
      else process.exit(0);
    }, 300);
    return;
  }

  if (config.IS_LINUX) {
    const shEsc = (s) => String(s || '').replace(/'/g, "'\\''");
    const appImageTarget = process.env.APPIMAGE || '';
    let shScript;
    if (appImageTarget && downloadedPath.toLowerCase().endsWith('.appimage')) {
      shScript = `
        sleep 2
        chmod +x '${shEsc(downloadedPath)}'
        mv -f '${shEsc(downloadedPath)}' '${shEsc(appImageTarget)}'
        '${shEsc(appImageTarget)}' >/dev/null 2>&1 &
      `;
    } else if (downloadedPath.toLowerCase().endsWith('.deb')) {
      shScript = `
        sleep 1
        if command -v pkexec >/dev/null 2>&1; then
          pkexec dpkg -i '${shEsc(downloadedPath)}' || pkexec apt-get install -f -y
        else
          xdg-open '${shEsc(downloadedPath)}'
        fi
      `;
    } else {
      shScript = `chmod +x '${shEsc(downloadedPath)}'; xdg-open '${shEsc(path.dirname(downloadedPath))}'`;
    }

    setTimeout(() => {
      const child = spawn('sh', ['-c', shScript], { detached: true, stdio: 'ignore' });
      child.unref();
      if (typeof onExitForUpdate === 'function') onExitForUpdate();
      else process.exit(0);
    }, 300);
    return;
  }

  // Windows
  const esc = (p) => String(p || '').replace(/'/g, "''");
  const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE || '';
  let psScript;

  if (state.isPortable && portableTarget) {
    psScript = `
      Start-Sleep -Milliseconds 1800
      $src = '${esc(downloadedPath)}'
      $dst = '${esc(portableTarget)}'
      for ($i = 0; $i -lt 15; $i++) {
        try {
          Move-Item -Path $src -Destination $dst -Force
          break
        } catch {
          Start-Sleep -Milliseconds 500
        }
      }
      Start-Process -FilePath $dst
    `;
  } else {
    const installedExe = process.execPath;
    psScript = `
      Start-Sleep -Milliseconds 1800
      $installer = '${esc(downloadedPath)}'
      $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
      Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue
      if (Test-Path '${esc(installedExe)}') {
        Start-Process -FilePath '${esc(installedExe)}'
      }
    `;
  }

  setTimeout(() => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();

    if (typeof onExitForUpdate === 'function') {
      onExitForUpdate();
    } else {
      process.exit(0);
    }
  }, 300);
}

function startAutoUpdateChecker({ isPackaged = false, onExit = null } = {}) {
  state.isPackaged = Boolean(isPackaged);
  onExitForUpdate = onExit;

  if (!checkTimer) {
    setTimeout(() => checkForUpdates(false), 8000);
    checkTimer = setInterval(() => checkForUpdates(false), 4 * 60 * 60 * 1000);
  }
}

function getUpdateState() {
  return { ...state };
}

module.exports = {
  checkForUpdates,
  downloadAndInstallUpdate,
  startAutoUpdateChecker,
  getUpdateState
};
