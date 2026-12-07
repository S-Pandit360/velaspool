const fs = require('fs');
const os = require('os');
const config = require('./config');
const { getAppSettings, syncLocalPrinters } = require('./db');
const { listPrinters } = require('./spooler');
const { getTunnelState } = require('./tunnelManager');

let heartbeatTimer = null;
let cachedSession = null;
let lastPublishedSignature = '';
let lastPublishedAt = 0;
const verifiedTokenCache = new Map();
const HEARTBEAT_CHECK_MS = 30000;
const KEEPALIVE_INTERVAL_MS = 180000; // 3 minutes keep-alive for Host PCs
const DEVICE_ONLINE_WINDOW_MS = 420000; // 7 minutes online window

function getFirebaseConfig() {
  return config.loadBundledFirebaseConfig();
}

function saveFirebaseConfig(nextCfg) {
  const clean = {
    apiKey: String(nextCfg?.apiKey || '').trim(),
    authDomain: String(nextCfg?.authDomain || '').trim() || (nextCfg?.projectId ? `${String(nextCfg.projectId).trim()}.firebaseapp.com` : ''),
    projectId: String(nextCfg?.projectId || '').trim(),
    databaseURL: String(nextCfg?.databaseURL || '').trim().replace(/\/+$/, '')
  };
  if (!clean.apiKey || !clean.projectId) {
    throw new Error('Firebase apiKey and projectId are required.');
  }
  fs.writeFileSync(config.FIREBASE_CONFIG_PATH, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function loadSession() {
  if (cachedSession) return cachedSession;
  if (!fs.existsSync(config.AUTH_SESSION_PATH)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(config.AUTH_SESSION_PATH, 'utf8'));
    if (data && data.uid && data.refreshToken) {
      cachedSession = data;
      return cachedSession;
    }
  } catch {
    // Ignore corrupt session
  }
  return null;
}

function saveSession(sessionData) {
  const clean = {
    uid: String(sessionData.uid),
    email: String(sessionData.email || ''),
    displayName: String(sessionData.displayName || sessionData.email || 'User'),
    photoURL: String(sessionData.photoURL || ''),
    idToken: String(sessionData.idToken || ''),
    refreshToken: String(sessionData.refreshToken || ''),
    expiresAt: Number(sessionData.expiresAt || (Date.now() + 3500 * 1000))
  };
  cachedSession = clean;
  fs.writeFileSync(config.AUTH_SESSION_PATH, JSON.stringify(clean, null, 2), { mode: 0o600 });
  return clean;
}

function clearSession() {
  cachedSession = null;
  verifiedTokenCache.clear();
  if (fs.existsSync(config.AUTH_SESSION_PATH)) {
    try { fs.unlinkSync(config.AUTH_SESSION_PATH); } catch {}
  }
}

async function refreshIdTokenIfNeeded() {
  const session = loadSession();
  if (!session) return null;
  if (session.idToken && Date.now() < Number(session.expiresAt) - 120000) {
    return session;
  }

  const fb = getFirebaseConfig();
  if (!fb || !fb.apiKey || !session.refreshToken) {
    return session;
  }

  const resp = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(fb.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken
    })
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Firebase token refresh failed: ${errText.slice(0, 180)}`);
  }

  const data = await resp.json();
  return saveSession({
    ...session,
    idToken: data.id_token,
    refreshToken: data.refresh_token || session.refreshToken,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000
  });
}

async function verifyIncomingFirebaseToken(idToken) {
  if (!idToken) return null;
  const cached = verifiedTokenCache.get(idToken);
  if (cached && Date.now() - cached.at < 300000) {
    return cached.user;
  }

  const fb = getFirebaseConfig();
  if (!fb || !fb.apiKey) return null;

  const resp = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fb.apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken })
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const user = data?.users?.[0];
  if (!user || !user.localId) return null;

  const verified = {
    uid: user.localId,
    email: user.email || '',
    displayName: user.displayName || user.email || ''
  };
  verifiedTokenCache.set(idToken, { at: Date.now(), user: verified });
  return verified;
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number' && Number.isInteger(v)) fields[k] = { integerValue: String(v) };
    else if (typeof v === 'number') fields[k] = { doubleValue: v };
    else fields[k] = { stringValue: String(v ?? '') };
  }
  return { fields };
}

function fromFirestoreFields(doc) {
  const fields = doc?.fields || {};
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if ('stringValue' in v) out[k] = v.stringValue;
    else if ('booleanValue' in v) out[k] = v.booleanValue;
    else if ('integerValue' in v) out[k] = Number(v.integerValue);
    else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
  }
  return out;
}

async function buildCurrentDevicePayload() {
  const settings = getAppSettings();
  const session = loadSession();
  const tunnel = getTunnelState();

  const detected = await listPrinters();
  const synced = syncLocalPrinters(detected);
  const sharedPrinters = settings.host_mode_enabled
    ? synced
        .filter((p) => p.sharedEnabled && !p.isVelaSpoolVirtual)
        .map((p) => ({
          name: p.name,
          company: p.company,
          model: p.model,
          connectionType: p.connectionType,
          connectionLabel: p.connectionLabel,
          supportsColor: Boolean(p.supportsColor),
          supportsDuplex: Boolean(p.supportsDuplex),
          online: Boolean(p.online),
          status: p.status,
          isDefault: Boolean(p.isDefault)
        }))
    : [];

  return {
    deviceId: config.DEVICE_ID,
    deviceName: settings.device_name || os.hostname(),
    ownerEmail: session?.email || '',
    hostModeEnabled: Boolean(settings.host_mode_enabled),
    tunnelUrl: settings.host_mode_enabled ? (tunnel.publicUrl || '') : '',
    lanUrlsJson: JSON.stringify(settings.host_mode_enabled ? (tunnel.lanUrls || []) : []),
    printersJson: JSON.stringify(sharedPrinters),
    printerCount: sharedPrinters.length,
    platform: process.platform,
    updatedAt: new Date().toISOString()
  };
}

let lastRegisterError = null;

async function publishDeviceHeartbeat(force = false) {
  const fb = getFirebaseConfig();
  if (!fb) return { ok: false, reason: 'Firebase not configured' };

  let session = loadSession();
  if (!session) return { ok: false, reason: 'Not signed in' };

  try {
    session = await refreshIdTokenIfNeeded();
    const payload = await buildCurrentDevicePayload();

    const signature = JSON.stringify({
      deviceName: payload.deviceName,
      hostModeEnabled: payload.hostModeEnabled,
      tunnelUrl: payload.tunnelUrl,
      lanUrlsJson: payload.lanUrlsJson,
      printersJson: payload.printersJson
    });

    const elapsed = Date.now() - lastPublishedAt;
    const isActiveHost = payload.hostModeEnabled && payload.printerCount > 0;

    // Skip redundant writes when nothing changed (Client-only PCs don't need periodic keep-alives)
    if (!force && signature === lastPublishedSignature) {
      if (!isActiveHost || elapsed < KEEPALIVE_INTERVAL_MS) {
        return { ok: true, skipped: true };
      }
    }

    if (fb.databaseURL) {
      const url = `${fb.databaseURL}/velaspool_users/${encodeURIComponent(session.uid)}/devices/${encodeURIComponent(config.DEVICE_ID)}.json?auth=${encodeURIComponent(session.idToken)}`;
      const resp = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`RTDB error (${resp.status}): ${txt.slice(0, 180)}`);
      }
    } else {
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/(default)/documents/velaspool_users/${encodeURIComponent(session.uid)}/devices/${encodeURIComponent(config.DEVICE_ID)}`;
      const resp = await fetch(url, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.idToken}`
        },
        body: JSON.stringify(toFirestoreFields(payload))
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`Firestore error (${resp.status}): ${txt.slice(0, 180)}`);
      }
    }

    lastPublishedSignature = signature;
    lastPublishedAt = Date.now();
    lastRegisterError = null;
    return { ok: true };
  } catch (err) {
    lastRegisterError = err.message;
    return { ok: false, error: err.message };
  }
}

function normalizeDeviceRecord(raw) {
  let lanUrls = [];
  let printers = [];
  try { lanUrls = JSON.parse(raw.lanUrlsJson || '[]'); } catch {}
  try { printers = JSON.parse(raw.printersJson || '[]'); } catch {}
  const updatedMs = Date.parse(raw.updatedAt || '');
  const online = Number.isFinite(updatedMs) && (Date.now() - updatedMs < DEVICE_ONLINE_WINDOW_MS);
  return {
    deviceId: raw.deviceId || '',
    deviceName: raw.deviceName || 'Windows PC',
    ownerEmail: raw.ownerEmail || '',
    hostModeEnabled: Boolean(raw.hostModeEnabled),
    tunnelUrl: raw.tunnelUrl || '',
    lanUrls: Array.isArray(lanUrls) ? lanUrls : [],
    printers: Array.isArray(printers) ? printers : [],
    updatedAt: raw.updatedAt || '',
    online,
    isSelf: raw.deviceId === config.DEVICE_ID
  };
}

async function listAccountDevices() {
  const fb = getFirebaseConfig();
  if (!fb) return { devices: [], error: 'Firebase not configured' };

  let session = loadSession();
  if (!session) return { devices: [], error: 'Not signed in' };

  try {
    session = await refreshIdTokenIfNeeded();
    let records = [];

    if (fb.databaseURL) {
      const url = `${fb.databaseURL}/velaspool_users/${encodeURIComponent(session.uid)}/devices.json?auth=${encodeURIComponent(session.idToken)}`;
      const resp = await fetch(url);
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`RTDB read error (${resp.status}): ${txt.slice(0, 180)}`);
      }
      const data = await resp.json();
      if (data && typeof data === 'object') {
        records = Object.values(data).map(normalizeDeviceRecord);
      }
    } else {
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/(default)/documents/velaspool_users/${encodeURIComponent(session.uid)}/devices`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${session.idToken}` }
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`Firestore read error (${resp.status}): ${txt.slice(0, 180)}`);
      }
      const data = await resp.json();
      const docs = Array.isArray(data?.documents) ? data.documents : [];
      records = docs.map((d) => normalizeDeviceRecord(fromFirestoreFields(d)));
    }

    records.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
      return a.deviceName.localeCompare(b.deviceName);
    });

    return { devices: records, error: null };
  } catch (err) {
    return { devices: [], error: err.message };
  }
}

async function markDeviceOfflineAndSignOut() {
  const fb = getFirebaseConfig();
  const session = loadSession();
  if (fb && session) {
    try {
      const valid = await refreshIdTokenIfNeeded();
      if (fb.databaseURL) {
        const url = `${fb.databaseURL}/velaspool_users/${encodeURIComponent(valid.uid)}/devices/${encodeURIComponent(config.DEVICE_ID)}.json?auth=${encodeURIComponent(valid.idToken)}`;
        await fetch(url, { method: 'DELETE' });
      } else {
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/(default)/documents/velaspool_users/${encodeURIComponent(valid.uid)}/devices/${encodeURIComponent(config.DEVICE_ID)}`;
        await fetch(url, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${valid.idToken}` }
        });
      }
    } catch {
      // Best-effort cleanup
    }
  }
  clearSession();
}

function startHeartbeat() {
  if (heartbeatTimer) return;
  publishDeviceHeartbeat(true);
  heartbeatTimer = setInterval(() => {
    publishDeviceHeartbeat(false);
  }, HEARTBEAT_CHECK_MS);
}

function getAuthStateSafe() {
  const fb = getFirebaseConfig();
  const session = loadSession();
  return {
    firebaseConfigured: Boolean(fb && fb.apiKey && fb.projectId),
    firebaseMode: fb?.databaseURL ? 'rtdb' : 'firestore',
    firebaseProjectId: fb?.projectId || '',
    signedIn: Boolean(session && session.uid),
    user: session
      ? {
          uid: session.uid,
          email: session.email,
          displayName: session.displayName,
          photoURL: session.photoURL
        }
      : null,
    lastSyncError: lastRegisterError
  };
}

module.exports = {
  getFirebaseConfig,
  saveFirebaseConfig,
  loadSession,
  saveSession,
  clearSession,
  refreshIdTokenIfNeeded,
  verifyIncomingFirebaseToken,
  publishDeviceHeartbeat,
  listAccountDevices,
  markDeviceOfflineAndSignOut,
  startHeartbeat,
  getAuthStateSafe
};
