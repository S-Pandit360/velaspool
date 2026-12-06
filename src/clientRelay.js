const fs = require('fs');
const path = require('path');
const { refreshIdTokenIfNeeded, listAccountDevices } = require('./firebaseService');

const endpointCache = new Map();

async function probeBaseUrl(baseUrl, idToken, timeoutMs = 1800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}/api/remote/ping`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'ngrok-skip-browser-warning': 'true'
      },
      signal: controller.signal
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveDeviceEndpoint(device, idToken) {
  const cached = endpointCache.get(device.deviceId);
  if (cached && Date.now() - cached.at < 30000) {
    return cached.url;
  }

  const candidates = [];
  if (device.isSelf) {
    candidates.push(`http://127.0.0.1:${require('./config').PORT}`);
  }
  for (const lan of device.lanUrls || []) {
    if (lan) candidates.push(lan.replace(/\/+$/, ''));
  }
  if (device.tunnelUrl) {
    candidates.push(device.tunnelUrl.replace(/\/+$/, ''));
  }

  for (const base of candidates) {
    const isLan = base.startsWith('http://');
    const ok = await probeBaseUrl(base, idToken, isLan ? 1500 : 5000);
    if (ok) {
      endpointCache.set(device.deviceId, { at: Date.now(), url: base });
      return base;
    }
  }

  throw new Error(`Host PC "${device.deviceName}" is unreachable over LAN or Tunnel.`);
}

async function findTargetDevice(targetDeviceId) {
  const { devices, error } = await listAccountDevices();
  if (error) throw new Error(error);
  const target = devices.find((d) => d.deviceId === targetDeviceId);
  if (!target) {
    throw new Error('Target Host PC was not found under your Gmail account.');
  }
  if (!target.hostModeEnabled) {
    throw new Error(`Host PC "${target.deviceName}" has Printer Sharing disabled.`);
  }
  return target;
}

async function fetchRemotePrinterCapabilities(targetDeviceId, printerName) {
  const session = await refreshIdTokenIfNeeded();
  if (!session) throw new Error('Sign in with Google first.');
  const target = await findTargetDevice(targetDeviceId);
  const baseUrl = await resolveDeviceEndpoint(target, session.idToken);

  const resp = await fetch(
    `${baseUrl}/api/remote/printers/${encodeURIComponent(printerName)}/capabilities`,
    {
      headers: {
        Authorization: `Bearer ${session.idToken}`,
        'ngrok-skip-browser-warning': 'true'
      }
    }
  );
  if (!resp.ok) {
    throw new Error(`Failed to fetch remote printer capabilities (${resp.status})`);
  }
  return resp.json();
}

async function sendFileToRemoteHost({ targetDeviceId, printerName, filePath, originalFilename, options }) {
  const session = await refreshIdTokenIfNeeded();
  if (!session) throw new Error('Sign in with Google first.');

  const target = await findTargetDevice(targetDeviceId);
  const baseUrl = await resolveDeviceEndpoint(target, session.idToken);

  const fileBuffer = fs.readFileSync(filePath);
  const form = new FormData();
  const blob = new Blob([fileBuffer]);
  form.append('document', blob, originalFilename || path.basename(filePath));
  form.append('printer_name', printerName);
  form.append('source_device_id', require('./config').DEVICE_ID);
  form.append('source_device_name', require('./db').getAppSettings().device_name);

  for (const [key, val] of Object.entries(options || {})) {
    if (val !== undefined && val !== null) {
      form.append(key, String(val));
    }
  }

  const resp = await fetch(`${baseUrl}/api/remote/print`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.idToken}`,
      'ngrok-skip-browser-warning': 'true'
    },
    body: form
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Remote Host rejected print job (${resp.status})`);
  }

  return {
    targetDevice: target,
    baseUrl,
    remoteJob: data.job
  };
}

async function fetchRemoteJobStatus(targetDeviceId, remoteJobId) {
  const session = await refreshIdTokenIfNeeded();
  if (!session) throw new Error('Sign in with Google first.');
  const target = await findTargetDevice(targetDeviceId);
  const baseUrl = await resolveDeviceEndpoint(target, session.idToken);

  const resp = await fetch(`${baseUrl}/api/remote/jobs/${encodeURIComponent(remoteJobId)}`, {
    headers: {
      Authorization: `Bearer ${session.idToken}`,
      'ngrok-skip-browser-warning': 'true'
    }
  });
  if (!resp.ok) {
    throw new Error(`Could not fetch remote job status (${resp.status})`);
  }
  return resp.json();
}

module.exports = {
  resolveDeviceEndpoint,
  fetchRemotePrinterCapabilities,
  sendFileToRemoteHost,
  fetchRemoteJobStatus
};
