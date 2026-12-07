let appState = null;
let remoteDevices = [];
let selectedTarget = null; // { deviceId, deviceName, printer }
let activeCaptureId = null;

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

const GOOGLE_LOGO_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
  <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.24 1.25-.96 2.31-2.05 3.02l3.31 2.57c1.93-1.78 3.04-4.4 3.04-7.49 0-.72-.06-1.41-.19-2.08H12z"/>
  <path fill="#34A853" d="M12 22c2.7 0 4.96-.9 6.62-2.43l-3.31-2.57c-.92.62-2.1.98-3.31.98-2.55 0-4.71-1.72-5.48-4.04H3.1v2.64C4.75 19.86 8.12 22 12 22z"/>
  <path fill="#4A90E2" d="M6.52 13.94A5.98 5.98 0 0 1 6.2 12c0-.67.12-1.32.32-1.94V7.42H3.1A9.97 9.97 0 0 0 2 12c0 1.61.39 3.13 1.1 4.58l3.42-2.64z"/>
  <path fill="#FBBC05" d="M12 6.02c1.47 0 2.79.51 3.83 1.5l2.87-2.87C16.95 3.02 14.7 2 12 2 8.12 2 4.75 4.14 3.1 7.42l3.42 2.64C7.29 7.74 9.45 6.02 12 6.02z"/>
</svg>`;

function renderAccountArea(auth) {
  const area = $('accountArea');
  if (auth.signedIn && auth.user) {
    const avatar = auth.user.photoURL
      ? `<img class="account-avatar" src="${escapeHtml(auth.user.photoURL)}" alt="" />`
      : GOOGLE_LOGO_SVG;
    area.innerHTML = `
      <div class="account-pill">
        ${avatar}
        <span class="account-email" title="${escapeHtml(auth.user.email)}">${escapeHtml(auth.user.email)}</span>
        <button id="signOutBtn" class="btn btn-ghost btn-sm" type="button">Sign out</button>
      </div>
    `;
    $('signOutBtn').addEventListener('click', async () => {
      await api('/api/local/auth/signout', { method: 'POST' });
      remoteDevices = [];
      selectedTarget = null;
      await refreshAll();
    });
  } else {
    area.innerHTML = `<button id="signInBtn" class="btn btn-google btn-sm" type="button">${GOOGLE_LOGO_SVG}<span>Sign in with Gmail</span></button>`;
    $('signInBtn').addEventListener('click', openGoogleSignIn);
  }
}

function openGoogleSignIn() {
  if (!appState?.auth?.firebaseConfigured) {
    switchTab('settings');
    $('fbSaveStatus').className = 'status-msg err';
    $('fbSaveStatus').textContent = 'Save your Firebase Web Config here first, then sign in with Google.';
    return;
  }
  window.open(`http://localhost:${window.location.port || 3090}/auth-bridge`, '_blank');
}

function renderBanner(auth) {
  const banner = $('setupBanner');
  if (!auth.firebaseConfigured) {
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <div><strong>Step 1:</strong> Configure your Firebase Project in Settings so VelaSpool can sign in with Gmail and sync your PCs.</div>
      <button id="goSettingsBtn" class="btn btn-primary btn-sm" type="button">Open Firebase Setup</button>
    `;
    $('goSettingsBtn').addEventListener('click', () => switchTab('settings'));
  } else if (!auth.signedIn) {
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <div><strong>Free Gmail Sync:</strong> Sign in with the <strong>same Gmail account</strong> on your printer PC and remote PCs to print from anywhere (100% free, files auto-deleted after printing).</div>
      <button id="bannerSignInBtn" class="btn btn-google btn-sm" type="button">${GOOGLE_LOGO_SVG}<span>Sign in with Gmail</span></button>
    `;
    $('bannerSignInBtn').addEventListener('click', openGoogleSignIn);
  } else if (auth.lastSyncError) {
    banner.classList.remove('hidden');
    banner.innerHTML = `<div><strong>Sync warning:</strong> ${escapeHtml(auth.lastSyncError)}</div>`;
  } else {
    banner.classList.add('hidden');
  }
}

function renderVirtualPrinter(vp) {
  const dot = $('vpDot');
  const txt = $('vpBtnText');
  const installBtn = $('installVpBtn');
  const uninstallBtn = $('uninstallVpBtn');

  if (vp?.installed) {
    dot.classList.add('on');
    txt.textContent = 'Virtual Printer Ready';
    installBtn.textContent = 'Reinstall Virtual Printer';
    uninstallBtn.classList.remove('hidden');
  } else {
    dot.classList.remove('on');
    txt.textContent = 'Install Virtual Printer';
    installBtn.textContent = 'Install Virtual Printer';
    uninstallBtn.classList.add('hidden');
  }
}

function selectRemotePrinter(device, printer) {
  selectedTarget = { deviceId: device.deviceId, deviceName: device.deviceName, printer };
  renderRemoteDevices();
  applySelectedPrinterCapabilities();
}

function applySelectedPrinterCapabilities() {
  const summary = $('selectedPrinterSummary');
  const colorSel = $('optColor');
  const duplexSel = $('optDuplex');

  if (!selectedTarget) {
    summary.textContent = 'Choose a printer on the left to configure options.';
    colorSel.disabled = false;
    duplexSel.disabled = false;
    return;
  }

  const { deviceName, printer } = selectedTarget;
  const colorLabel = printer.supportsColor ? 'Color & B&W' : 'B&W Only';
  const duplexLabel = printer.supportsDuplex ? '2-Sided Duplex' : 'Single-Sided';
  summary.innerHTML = `Target: <strong>${escapeHtml(deviceName)}</strong> &rarr; <strong>${escapeHtml(printer.name)}</strong> (${escapeHtml(printer.company)} ${escapeHtml(printer.model)} &bull; ${colorLabel} &bull; ${duplexLabel})`;

  if (!printer.supportsColor) {
    colorSel.value = 'bw';
    colorSel.disabled = true;
  } else {
    colorSel.disabled = false;
  }

  if (!printer.supportsDuplex) {
    duplexSel.value = 'none';
    duplexSel.disabled = true;
  } else {
    duplexSel.disabled = false;
  }
  updatePreview();
}

function renderRemoteDevices() {
  const container = $('remoteDevicesList');
  if (!appState?.auth?.signedIn) {
    container.innerHTML = `<div class="empty-state">Sign in with your Gmail account to see your Host PCs and printers.</div>`;
    return;
  }

  if (!remoteDevices.length) {
    container.innerHTML = `<div class="empty-state">No PCs found yet for this Gmail account. Keep VelaSpool open on your printer PC and click Refresh PCs.</div>`;
    return;
  }

  container.innerHTML = '';
  for (const dev of remoteDevices) {
    const card = document.createElement('div');
    card.className = 'device-card';

    const statusBadge = dev.online
      ? `<span class="badge badge-online">Online</span>`
      : `<span class="badge badge-offline">Offline</span>`;
    const selfTag = dev.isSelf ? `<span class="badge">This PC</span>` : '';
    const sharingTag = dev.hostModeEnabled ? '' : `<span class="badge badge-offline">Sharing Off</span>`;

    card.innerHTML = `
      <div class="device-head">
        <div class="device-title">
          <span>${escapeHtml(dev.deviceName)}</span>
          ${selfTag}
        </div>
        <div style="display:flex;gap:6px;">${statusBadge}${sharingTag}</div>
      </div>
      <div class="printers-stack"></div>
    `;

    const stack = card.querySelector('.printers-stack');
    if (!dev.hostModeEnabled || !dev.printers.length) {
      stack.innerHTML = `<div class="muted">${dev.hostModeEnabled ? 'No shared printers detected on this PC.' : 'Printer sharing is turned off on this PC.'}</div>`;
    } else {
      for (const p of dev.printers) {
        const isSel = selectedTarget &&
          selectedTarget.deviceId === dev.deviceId &&
          selectedTarget.printer.name === p.name;

        const pEl = document.createElement('div');
        pEl.className = `printer-card${isSel ? ' selected' : ''}`;
        pEl.innerHTML = `
          <div class="printer-top">
            <div class="printer-name">${escapeHtml(p.name)}</div>
            <span class="badge ${p.online ? 'badge-online' : 'badge-offline'}">${p.online ? 'Ready' : escapeHtml(p.status)}</span>
          </div>
          <div class="printer-sub">${escapeHtml(p.company)} &bull; ${escapeHtml(p.model)}</div>
          <div class="badges">
            <span class="badge badge-brand">${escapeHtml(p.company)}</span>
            <span class="badge ${p.supportsColor ? 'badge-color' : 'badge-bw'}">${p.supportsColor ? 'Color + B&W' : 'B&W Only'}</span>
            <span class="badge ${p.supportsDuplex ? 'badge-duplex' : ''}">${p.supportsDuplex ? 'Duplex (2-Sided)' : 'Single-Sided'}</span>
            <span class="badge">${escapeHtml(p.connectionLabel || 'Local')}</span>
          </div>
        `;
        pEl.addEventListener('click', () => selectRemotePrinter(dev, p));
        stack.appendChild(pEl);
      }
    }
    container.appendChild(card);
  }
}

function renderLocalPrinters(printers) {
  const container = $('localPrintersList');
  if (!printers || !printers.length) {
    container.innerHTML = `<div class="empty-state">No printers detected on this PC.</div>`;
    return;
  }

  container.innerHTML = '';
  for (const p of printers) {
    const row = document.createElement('div');
    row.className = 'local-printer-row';
    row.innerHTML = `
      <div>
        <div class="printer-name">${escapeHtml(p.name)} ${p.isDefault ? '<span class="badge badge-brand">Default</span>' : ''}</div>
        <div class="printer-sub">Company: <strong>${escapeHtml(p.company)}</strong> &bull; Model: <strong>${escapeHtml(p.model)}</strong> &bull; Port: ${escapeHtml(p.portName)}</div>
        <div class="badges">
          <span class="badge ${p.online ? 'badge-online' : 'badge-offline'}">${p.online ? 'Online' : escapeHtml(p.status)}</span>
          <span class="badge ${p.supportsColor ? 'badge-color' : 'badge-bw'}">${p.supportsColor ? 'Color + B&W' : 'B&W Only'}</span>
          <span class="badge ${p.supportsDuplex ? 'badge-duplex' : ''}">${p.supportsDuplex ? 'Duplex (2-Sided)' : 'Single-Sided'}</span>
          <span class="badge">${escapeHtml(p.connectionLabel)}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${p.isVelaSpoolVirtual ? '<span class="muted">Client Virtual Printer</span>' : `
          <label class="host-switch">
            <input type="checkbox" class="share-toggle" ${p.sharedEnabled ? 'checked' : ''} />
            <span class="switch-track"></span>
            <span class="switch-label">Share</span>
          </label>
          <button class="btn btn-ghost btn-sm set-def-btn" type="button">Set Default</button>
        `}
      </div>
    `;

    const toggle = row.querySelector('.share-toggle');
    if (toggle) {
      toggle.addEventListener('change', async () => {
        await api('/api/local/printers/sharing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ printer_name: p.name, shared_enabled: toggle.checked })
        });
        await refreshAll();
      });
    }

    const defBtn = row.querySelector('.set-def-btn');
    if (defBtn) {
      defBtn.addEventListener('click', async () => {
        await api('/api/local/printers/sharing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ printer_name: p.name, is_default: true })
        });
        await refreshAll();
      });
    }

    container.appendChild(row);
  }
}

function renderTunnelInfo(tunnel, settings) {
  const box = $('tunnelInfoBox');
  const lanList = (tunnel?.lanUrls || []).map((u) => `<div>${escapeHtml(u)}</div>`).join('') || 'None';
  const pubUrl = tunnel?.publicUrl
    ? `<div class="mono-box">${escapeHtml(tunnel.publicUrl)}</div>`
    : `<div class="muted">${settings?.host_mode_enabled ? (tunnel?.lastError || 'Connecting tunnel...') : 'Host sharing is disabled.'}</div>`;

  box.innerHTML = `
    <div>
      <strong>Public Tunnel (${escapeHtml(tunnel?.provider || 'cloudflare_quick')}):</strong>
      ${pubUrl}
    </div>
    <div>
      <strong>Direct LAN Endpoints:</strong>
      <div class="mono-box">${lanList}</div>
    </div>
    <div style="display:flex;gap:8px;">
      <button id="restartTunnelBtn" class="btn btn-outline btn-sm" type="button">Restart Tunnel</button>
    </div>
  `;
  $('restartTunnelBtn').addEventListener('click', async () => {
    await api('/api/local/tunnel/restart', { method: 'POST' });
    setTimeout(refreshAll, 1500);
  });

  const eBtn = $('emergencyStopBtn');
  eBtn.classList.toggle('active', Boolean(settings?.emergency_stop));
  eBtn.textContent = settings?.emergency_stop ? 'Resume Printing (Stopped)' : 'Emergency Stop';
}

function renderJobsTable(containerId, jobs, isIncoming) {
  const el = $(containerId);
  if (!jobs || !jobs.length) {
    el.innerHTML = `<div class="empty-state">No print jobs yet.</div>`;
    return;
  }

  const rows = jobs.map((j) => `
    <tr>
      <td><strong>${escapeHtml(j.tracking_code)}</strong></td>
      <td>${escapeHtml(j.original_filename)}</td>
      <td>${escapeHtml(isIncoming ? (j.source_device_name || 'Remote PC') : (j.target_device_name || 'Host PC'))}</td>
      <td>${escapeHtml(j.printer_name || '-')}</td>
      <td>${j.copies}x &bull; ${escapeHtml(j.color_mode?.toUpperCase())} &bull; ${escapeHtml(j.paper_size)}</td>
      <td><span class="badge ${j.status === 'completed' ? 'badge-online' : j.status === 'failed' ? 'badge-offline' : ''}">${escapeHtml(j.status)}</span><div class="muted">${escapeHtml(j.status_detail || '')}</div></td>
      ${isIncoming ? `
        <td>
          ${j.status === 'failed' ? `<button class="btn btn-outline btn-sm retry-btn" data-id="${escapeHtml(j.id)}">Retry</button>` : ''}
          ${['queued', 'printing', 'spooling'].includes(j.status) ? `<button class="btn btn-danger btn-sm cancel-btn" data-id="${escapeHtml(j.id)}">Cancel</button>` : ''}
        </td>
      ` : ''}
    </tr>
  `).join('');

  el.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Code</th><th>Document</th><th>${isIncoming ? 'From PC' : 'To PC'}</th>
          <th>Printer</th><th>Specs</th><th>Status</th>${isIncoming ? '<th>Action</th>' : ''}
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  if (isIncoming) {
    el.querySelectorAll('.retry-btn').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/local/jobs/${b.dataset.id}/retry`, { method: 'POST' });
        refreshAll();
      });
    });
    el.querySelectorAll('.cancel-btn').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/local/jobs/${b.dataset.id}/cancel`, { method: 'POST' });
        refreshAll();
      });
    });
  }
}

function renderAuditLogs(logs) {
  const el = $('auditLogList');
  if (!logs || !logs.length) {
    el.innerHTML = `<div class="empty-state">No activity logged yet.</div>`;
    return;
  }
  el.innerHTML = logs.map((l) => `
    <div class="audit-item">
      <strong>${escapeHtml(l.event_type)}</strong> &bull; <span class="muted">${escapeHtml(new Date(l.created_at).toLocaleString())}</span>
      <div>${escapeHtml(l.message)}</div>
    </div>
  `).join('');
}

function updatePreview() {
  const preview = $('sheetPreview');
  const grid = $('sheetGrid');
  const wm = $('sheetWm');
  const meta = $('previewMeta');

  const isLandscape = $('optOrientation').value === 'landscape';
  const isBw = $('optColor').value === 'bw';
  const nup = $('optMultiplePage').value;
  const paper = $('optPaperSize').value;
  const duplex = $('optDuplex').value;

  preview.classList.toggle('landscape', isLandscape);
  preview.classList.toggle('bw', isBw);

  const grids = {
    normal: [1, 1],
    '2in1': isLandscape ? [2, 1] : [1, 2],
    '4in1': [2, 2],
    '6in1': isLandscape ? [3, 2] : [2, 3],
    '9in1': [3, 3],
    '16in1': [4, 4]
  };
  const [cols, rows] = grids[nup] || [1, 1];
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  grid.innerHTML = Array.from({ length: cols * rows }, () => `<div class="sheet-cell"></div>`).join('');
  wm.textContent = $('optWatermark').value.trim();

  meta.innerHTML = `
    <strong>${escapeHtml(paper)} ${isLandscape ? 'Landscape' : 'Portrait'} &bull; ${isBw ? 'B&W' : 'Color'}</strong>
    <span class="muted">${duplex === 'none' ? 'Single-Sided' : '2-Sided Duplex'} &bull; ${nup === 'normal' ? '1 page/sheet' : nup}</span>
  `;
}

['optOrientation', 'optColor', 'optMultiplePage', 'optPaperSize', 'optDuplex', 'optWatermark'].forEach((id) => {
  $(id).addEventListener('change', updatePreview);
  $(id).addEventListener('input', updatePreview);
});

// Drag & Drop File Upload
const dropZone = $('dropZone');
const fileInput = $('fileInput');

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files?.length) {
    fileInput.files = e.dataTransfer.files;
    updateSelectedFileDisplay();
  }
});
fileInput.addEventListener('change', updateSelectedFileDisplay);

function updateSelectedFileDisplay() {
  const f = fileInput.files?.[0];
  if (f) {
    $('dropFileName').textContent = f.name;
    $('dropFileMeta').textContent = `${(f.size / 1024).toFixed(1)} KB — Ready to send`;
  }
}

$('directPrintForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const statusEl = $('printFormStatus');
  if (!selectedTarget) {
    statusEl.className = 'status-msg err';
    statusEl.textContent = 'Please select a remote PC & printer first.';
    return;
  }
  const f = fileInput.files?.[0];
  if (!f) {
    statusEl.className = 'status-msg err';
    statusEl.textContent = 'Please select or drop a file to print.';
    return;
  }

  const btn = $('sendPrintBtn');
  btn.disabled = true;
  statusEl.className = 'status-msg';
  statusEl.textContent = `Sending ${f.name} to ${selectedTarget.deviceName}...`;

  try {
    const fd = new FormData();
    fd.append('document', f);
    fd.append('target_device_id', selectedTarget.deviceId);
    fd.append('printer_name', selectedTarget.printer.name);
    fd.append('copies', $('optCopies').value);
    fd.append('color_mode', $('optColor').value);
    fd.append('duplex', $('optDuplex').value);
    fd.append('paper_size', $('optPaperSize').value);
    fd.append('orientation', $('optOrientation').value);
    fd.append('multiple_page', $('optMultiplePage').value);
    fd.append('page_range', $('optPageRange').value);
    fd.append('scaling', $('optScaling').value);
    fd.append('watermark', $('optWatermark').value);

    const data = await api('/api/local/print/direct', { method: 'POST', body: fd });
    statusEl.className = 'status-msg ok';
    statusEl.textContent = `Sent! Tracking ${data.job.tracking_code} (${data.job.status_detail})`;
    fileInput.value = '';
    $('dropFileName').textContent = 'Drop a PDF, Word, Excel, Image, or TXT file here';
    $('dropFileMeta').textContent = 'or click to browse (max 35 MB)';
    await refreshAll();
  } catch (err) {
    statusEl.className = 'status-msg err';
    statusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// Captured Print Modal (Word / Excel / Photoshop / Chrome)
function renderCaptures(captures) {
  const banner = $('captureBanner');
  if (!captures || !captures.length) {
    banner.classList.add('hidden');
    return;
  }
  const latest = captures[0];
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div><strong>App Print Captured:</strong> ${escapeHtml(latest.filename)} (${(latest.fileSize / 1024).toFixed(1)} KB) from <code>VelaSpool Remote Printer</code></div>
    <button id="openCapBtn" class="btn btn-primary btn-sm" type="button">Choose Remote Printer</button>
  `;
  $('openCapBtn').addEventListener('click', () => openCaptureModal(latest));

  if (!activeCaptureId && $('captureModal').classList.contains('hidden')) {
    openCaptureModal(latest);
  }
}

function populateCapturePrinterOptions() {
  const sel = $('capPrinterSelect');
  sel.innerHTML = '';
  for (const dev of remoteDevices) {
    if (!dev.hostModeEnabled || !dev.printers.length) continue;
    for (const p of dev.printers) {
      const opt = document.createElement('option');
      opt.value = JSON.stringify({ deviceId: dev.deviceId, printerName: p.name, supportsColor: p.supportsColor, supportsDuplex: p.supportsDuplex });
      const tag = `${dev.deviceName} — ${p.name} [${p.company}, ${p.supportsColor ? 'Color' : 'B&W'}, ${p.supportsDuplex ? 'Duplex' : '1-Sided'}]${dev.online ? '' : ' (Offline)'}`;
      opt.textContent = tag;
      sel.appendChild(opt);
    }
  }
  syncCaptureCapLimits();
}

function syncCaptureCapLimits() {
  const sel = $('capPrinterSelect');
  if (!sel.value) return;
  try {
    const info = JSON.parse(sel.value);
    if (!info.supportsColor) {
      $('capColor').value = 'bw';
      $('capColor').disabled = true;
    } else {
      $('capColor').disabled = false;
    }
    if (!info.supportsDuplex) {
      $('capDuplex').value = 'none';
      $('capDuplex').disabled = true;
    } else {
      $('capDuplex').disabled = false;
    }
  } catch {}
}

$('capPrinterSelect').addEventListener('change', syncCaptureCapLimits);

function openCaptureModal(capture) {
  activeCaptureId = capture.id;
  $('capMetaText').textContent = `${capture.filename} (${(capture.fileSize / 1024).toFixed(1)} KB)`;
  $('capStatus').textContent = '';
  populateCapturePrinterOptions();
  $('captureModal').classList.remove('hidden');
}

function closeCaptureModal() {
  $('captureModal').classList.add('hidden');
  activeCaptureId = null;
}

$('closeCaptureModal').addEventListener('click', closeCaptureModal);
$('capCancelBtn').addEventListener('click', async () => {
  if (activeCaptureId) {
    await api(`/api/local/captures/${activeCaptureId}`, { method: 'DELETE' });
  }
  closeCaptureModal();
  refreshAll();
});

$('capSendBtn').addEventListener('click', async () => {
  if (!activeCaptureId) return;
  const selVal = $('capPrinterSelect').value;
  if (!selVal) {
    $('capStatus').className = 'status-msg err';
    $('capStatus').textContent = 'No online remote printers available.';
    return;
  }
  const target = JSON.parse(selVal);
  $('capSendBtn').disabled = true;
  $('capStatus').className = 'status-msg';
  $('capStatus').textContent = 'Sending to remote printer...';
  try {
    await api('/api/local/print/captured', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capture_id: activeCaptureId,
        target_device_id: target.deviceId,
        printer_name: target.printerName,
        copies: $('capCopies').value,
        color_mode: $('capColor').value,
        duplex: $('capDuplex').value,
        paper_size: $('capPaperSize').value
      })
    });
    closeCaptureModal();
    await refreshAll();
  } catch (err) {
    $('capStatus').className = 'status-msg err';
    $('capStatus').textContent = err.message;
  } finally {
    $('capSendBtn').disabled = false;
  }
});

// Virtual Printer Install / Uninstall
async function handleInstallVirtualPrinter() {
  try {
    const res = await api('/api/local/virtual-printer/install', { method: 'POST' });
    renderVirtualPrinter(res.virtualPrinter);
    alert(`Virtual Printer ready (${res.virtualPrinter.printerName})! You can now print from Word, Excel, Photoshop, LibreOffice, Preview, or Chrome.`);
  } catch (err) {
    alert('Virtual Printer install failed: ' + err.message);
  }
}
$('installVpBtn').addEventListener('click', handleInstallVirtualPrinter);
$('topVirtualPrinterBtn').addEventListener('click', () => {
  if (appState?.virtualPrinter?.installed) {
    alert(`Virtual Printer ready (${appState.virtualPrinter.printerName})! Select it from your app's Print dialog.`);
  } else {
    handleInstallVirtualPrinter();
  }
});
$('uninstallVpBtn').addEventListener('click', async () => {
  try {
    const res = await api('/api/local/virtual-printer/uninstall', { method: 'POST' });
    renderVirtualPrinter(res.virtualPrinter);
  } catch (err) {
    alert('Uninstall error: ' + err.message);
  }
});

// Host Mode & Emergency Stop
$('hostModeToggle').addEventListener('change', async () => {
  await api('/api/local/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host_mode_enabled: $('hostModeToggle').checked })
  });
  await refreshAll();
  await refreshRemoteDevices();
});

$('emergencyStopBtn').addEventListener('click', async () => {
  const next = !appState?.settings?.emergency_stop;
  await api('/api/local/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emergency_stop: next })
  });
  await refreshAll();
});

$('refreshLocalPrintersBtn').addEventListener('click', async () => {
  await api('/api/local/printers/refresh', { method: 'POST' });
  await refreshAll();
});

$('refreshDevicesBtn').addEventListener('click', refreshRemoteDevices);

// Settings & Firebase Forms
$('fbJsonPaste').addEventListener('input', () => {
  const raw = $('fbJsonPaste').value;
  const extract = (key) => {
    const m = raw.match(new RegExp(`${key}\\s*[:=]\\s*["']([^"']+)["']`));
    return m ? m[1] : '';
  };
  const apiKey = extract('apiKey');
  const projectId = extract('projectId');
  const authDomain = extract('authDomain');
  const databaseURL = extract('databaseURL');
  if (apiKey) $('fbApiKey').value = apiKey;
  if (projectId) $('fbProjectId').value = projectId;
  if (authDomain) $('fbAuthDomain').value = authDomain;
  if (databaseURL) $('fbDatabaseUrl').value = databaseURL;
});

$('firebaseConfigForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = $('fbSaveStatus');
  try {
    await api('/api/local/firebase-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: $('fbApiKey').value,
        projectId: $('fbProjectId').value,
        authDomain: $('fbAuthDomain').value,
        databaseURL: $('fbDatabaseUrl').value
      })
    });
    st.className = 'status-msg ok';
    st.textContent = 'Firebase config saved! Now click Sign in with Google.';
    await refreshAll();
  } catch (err) {
    st.className = 'status-msg err';
    st.textContent = err.message;
  }
});

$('copyRulesBtn').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('firestoreRulesPre').textContent);
  $('copyRulesBtn').textContent = 'Copied!';
  setTimeout(() => { $('copyRulesBtn').textContent = 'Copy Rules'; }, 1500);
});

$('setTunnelProvider').addEventListener('change', () => {
  $('ngrokFields').classList.toggle('hidden', $('setTunnelProvider').value !== 'ngrok_static');
});

$('appSettingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = $('settingsSaveStatus');
  try {
    await api('/api/local/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_name: $('setDeviceName').value,
        virtual_printer_auto_popup: $('setAutoPopup').checked,
        auto_delete_on_success: $('setAutoDelete').checked,
        tunnel_provider: $('setTunnelProvider').value,
        ngrok_domain: $('setNgrokDomain').value,
        ngrok_authtoken: $('setNgrokToken').value
      })
    });
    st.className = 'status-msg ok';
    st.textContent = 'Settings saved.';
    await refreshAll();
  } catch (err) {
    st.className = 'status-msg err';
    st.textContent = err.message;
  }
});

$('wipeAllBtn').addEventListener('click', async () => {
  const confirmed = confirm(
    'This will sign out of Gmail, remove VelaSpool Remote Printer from Windows, delete all local databases/caches/logs, and close VelaSpool. Continue?'
  );
  if (!confirmed) return;

  const btn = $('wipeAllBtn');
  const st = $('wipeStatus');
  btn.disabled = true;
  st.className = 'status-msg';
  st.textContent = 'Removing printer and wiping all local VelaSpool data...';

  try {
    await api('/api/local/uninstall-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteExe: $('wipeDeleteExe').checked })
    });
    st.className = 'status-msg ok';
    st.textContent = 'All VelaSpool data wiped. Closing app...';
  } catch (err) {
    st.className = 'status-msg err';
    st.textContent = err.message;
    btn.disabled = false;
  }
});

let updatePollTimer = null;

function renderUpdateState(upd) {
  if (!upd) return;
  const banner = $('updateBanner');
  const summary = $('updateSettingsSummary');
  const progWrap = $('updateProgressWrap');
  const progBar = $('updateProgressBar');
  const statusMsg = $('updateStatusMsg');
  const installBtn = $('installUpdateBtn');

  const modeLabel = upd.isPortable
    ? (upd.platform === 'linux' ? 'Linux AppImage' : 'Portable EXE')
    : (upd.isPackaged ? (upd.platform === 'darwin' ? 'macOS App' : upd.platform === 'linux' ? 'Linux Package' : 'Windows Installer') : 'Dev Mode');
  if (summary) {
    summary.textContent = `Current Version: v${upd.currentVersion} (${modeLabel})${upd.latestVersion ? ` · Latest on GitHub: v${upd.latestVersion}` : ''}`;
  }

  if (upd.status === 'downloading' || upd.status === 'installing') {
    progWrap.classList.remove('hidden');
    progBar.style.width = `${upd.progress || 0}%`;
    statusMsg.className = 'status-msg';
    statusMsg.textContent = upd.status === 'installing'
      ? 'Installing update and restarting VelaSpool...'
      : `Downloading v${upd.latestVersion}: ${upd.progress || 0}% (${(upd.downloadedBytes / 1048576).toFixed(1)} MB)`;
    installBtn.classList.add('hidden');
    if (!updatePollTimer) {
      updatePollTimer = setInterval(refreshAll, 1000);
    }
  } else {
    if (updatePollTimer) {
      clearInterval(updatePollTimer);
      updatePollTimer = null;
    }
    progWrap.classList.add('hidden');
    if (upd.status === 'error') {
      statusMsg.className = 'status-msg err';
      statusMsg.textContent = upd.error || 'Update error';
    } else if (upd.updateAvailable) {
      statusMsg.className = 'status-msg ok';
      statusMsg.textContent = `v${upd.latestVersion} is ready to install!`;
      installBtn.classList.remove('hidden');
    } else if (upd.status === 'up_to_date') {
      statusMsg.className = 'status-msg ok';
      statusMsg.textContent = 'You are running the latest version.';
      installBtn.classList.add('hidden');
    } else {
      installBtn.classList.add('hidden');
    }
  }

  if (upd.updateAvailable || upd.status === 'downloading' || upd.status === 'installing') {
    banner.classList.remove('hidden');
    if (upd.status === 'downloading') {
      banner.innerHTML = `
        <div style="flex:1;">
          <strong>Downloading Update v${escapeHtml(upd.latestVersion)}... (${upd.progress || 0}%)</strong>
          <div class="progress-wrap"><div class="progress-bar" style="width:${upd.progress || 0}%"></div></div>
        </div>
      `;
    } else if (upd.status === 'installing') {
      banner.innerHTML = `<div><strong>Installing VelaSpool v${escapeHtml(upd.latestVersion)}...</strong> App will restart automatically.</div>`;
    } else {
      banner.innerHTML = `
        <div><strong>New Update Available: v${escapeHtml(upd.latestVersion)}</strong> (You are on v${escapeHtml(upd.currentVersion)})</div>
        <button id="bannerInstallUpdateBtn" class="btn btn-primary btn-sm" type="button">Download &amp; Update Now</button>
      `;
      $('bannerInstallUpdateBtn').addEventListener('click', triggerUpdateInstall);
    }
  } else {
    banner.classList.add('hidden');
  }
}

async function triggerUpdateInstall() {
  try {
    await api('/api/local/updates/install', { method: 'POST' });
    await refreshAll();
  } catch (err) {
    alert('Update failed: ' + err.message);
  }
}

$('checkUpdatesBtn').addEventListener('click', async () => {
  const btn = $('checkUpdatesBtn');
  btn.disabled = true;
  $('updateStatusMsg').className = 'status-msg';
  $('updateStatusMsg').textContent = 'Checking GitHub Releases...';
  try {
    const data = await api('/api/local/updates/check', { method: 'POST' });
    renderUpdateState(data.update);
  } catch (err) {
    $('updateStatusMsg').className = 'status-msg err';
    $('updateStatusMsg').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('installUpdateBtn').addEventListener('click', triggerUpdateInstall);

async function refreshRemoteDevices() {
  if (!appState?.auth?.signedIn) {
    remoteDevices = [];
    renderRemoteDevices();
    return;
  }
  try {
    const data = await api('/api/local/remote/devices');
    remoteDevices = data.devices || [];

    // Auto-select first online printer if nothing is selected yet
    if (!selectedTarget) {
      for (const d of remoteDevices) {
        if (d.online && d.hostModeEnabled && d.printers.length) {
          const def = d.printers.find((p) => p.isDefault) || d.printers[0];
          selectedTarget = { deviceId: d.deviceId, deviceName: d.deviceName, printer: def };
          break;
        }
      }
    }
    renderRemoteDevices();
    applySelectedPrinterCapabilities();
  } catch {
    renderRemoteDevices();
  }
}

let settingsHydrated = false;

async function refreshAll() {
  appState = await api('/api/local/state');
  $('deviceNameSubtitle').textContent = appState.settings.device_name;
  $('hostModeToggle').checked = Boolean(appState.settings.host_mode_enabled);

  renderAccountArea(appState.auth);
  renderBanner(appState.auth);
  renderVirtualPrinter(appState.virtualPrinter);
  renderLocalPrinters(appState.localPrinters);
  renderTunnelInfo(appState.tunnel, appState.settings);
  renderJobsTable('incomingQueueList', appState.incomingJobs, true);
  renderJobsTable('outgoingJobsList', appState.outgoingJobs, false);
  renderAuditLogs(appState.auditLogs);
  renderCaptures(appState.pendingCaptures);
  renderUpdateState(appState.update);

  if (!settingsHydrated) {
    settingsHydrated = true;
    $('setDeviceName').value = appState.settings.device_name || '';
    $('setAutoPopup').checked = Boolean(appState.settings.virtual_printer_auto_popup);
    $('setAutoDelete').checked = Boolean(appState.settings.auto_delete_on_success);
    $('setTunnelProvider').value = appState.settings.tunnel_provider || 'cloudflare_quick';
    $('setNgrokDomain').value = appState.settings.ngrok_domain || '';
    $('ngrokFields').classList.toggle('hidden', $('setTunnelProvider').value !== 'ngrok_static');

    if (appState.firebaseConfig) {
      $('fbApiKey').value = appState.firebaseConfig.apiKey || '';
      $('fbProjectId').value = appState.firebaseConfig.projectId || '';
      $('fbAuthDomain').value = appState.firebaseConfig.authDomain || '';
      $('fbDatabaseUrl').value = appState.firebaseConfig.databaseURL || '';
    }
  }

  // Sync any active outgoing jobs
  for (const job of appState.outgoingJobs || []) {
    if (!['completed', 'failed', 'expired'].includes(job.status)) {
      fetch(`/api/local/jobs/${job.id}/sync`).catch(() => {});
    }
  }
}

window.addEventListener('velaspool:capture', () => {
  refreshAll();
});

async function boot() {
  updatePreview();
  await refreshAll();
  await refreshRemoteDevices();
  setInterval(() => {
    if (document.visibilityState === 'visible') refreshAll();
  }, 5000);
  setInterval(() => {
    if (document.visibilityState === 'visible') refreshRemoteDevices();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshAll();
      refreshRemoteDevices();
    }
  });
}

boot();
