const gh = window.VELASPOOL_GITHUB || {
  owner: 'YOUR_GITHUB_USERNAME',
  repo: 'velaspool',
  setupFilename: 'VelaSpool-Setup.exe',
  portableFilename: 'VelaSpool.exe'
};

function isConfigured() {
  return Boolean(gh.owner && gh.repo && gh.owner !== 'YOUR_GITHUB_USERNAME');
}

function getLatestDownloadUrl(filename) {
  return `https://github.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest/download/${encodeURIComponent(filename)}`;
}

function getReleasesPageUrl() {
  return `https://github.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function bindDownloadButtons(setupUrl, portableUrl, releasesUrl) {
  document.querySelectorAll('[data-dl="setup"]').forEach((el) => {
    el.setAttribute('href', setupUrl);
    if (isConfigured()) {
      el.setAttribute('download', gh.setupFilename);
    } else {
      el.addEventListener('click', openConfigModal);
    }
  });
  document.querySelectorAll('[data-dl="portable"]').forEach((el) => {
    el.setAttribute('href', portableUrl);
    if (isConfigured()) {
      el.setAttribute('download', gh.portableFilename);
    } else {
      el.addEventListener('click', openConfigModal);
    }
  });
  document.querySelectorAll('[data-dl="releases"]').forEach((el) => {
    el.setAttribute('href', releasesUrl);
    if (!isConfigured()) {
      el.addEventListener('click', openConfigModal);
    }
  });
}

function openConfigModal(e) {
  if (isConfigured()) return;
  e.preventDefault();
  const modal = document.getElementById('ghConfigModal');
  if (modal) modal.classList.remove('hidden');
}

async function hydrateGitHubRelease() {
  const statusEl = document.getElementById('ghReleaseStatus');
  const setupSizeEl = document.getElementById('setupSizeLabel');
  const portableSizeEl = document.getElementById('portableSizeLabel');
  const verBadgeEl = document.getElementById('releaseVersionBadge');

  if (!isConfigured()) {
    bindDownloadButtons('#downloads', '#downloads', '#downloads');
    if (statusEl) {
      statusEl.innerHTML = 'GitHub repository not linked yet — set <code>owner</code> &amp; <code>repo</code> in <code>website/public/config.js</code> to activate live GitHub downloads.';
    }
    return;
  }

  let setupUrl = getLatestDownloadUrl(gh.setupFilename);
  let portableUrl = getLatestDownloadUrl(gh.portableFilename);
  const releasesUrl = getReleasesPageUrl();

  bindDownloadButtons(setupUrl, portableUrl, releasesUrl);

  if (statusEl) {
    statusEl.innerHTML = `Connected to GitHub: <a href="${releasesUrl}" target="_blank" rel="noopener"><strong>${gh.owner}/${gh.repo}</strong></a> (checking latest release...)`;
  }

  try {
    const resp = await fetch(`https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const release = await resp.json();

    const assets = Array.isArray(release.assets) ? release.assets : [];
    const setupAsset = assets.find((a) => a.name.toLowerCase() === gh.setupFilename.toLowerCase()) ||
      assets.find((a) => /setup.*\.exe$/i.test(a.name));
    const portableAsset = assets.find((a) => a.name.toLowerCase() === gh.portableFilename.toLowerCase()) ||
      assets.find((a) => /\.exe$/i.test(a.name) && !/setup/i.test(a.name));

    if (setupAsset?.browser_download_url) setupUrl = setupAsset.browser_download_url;
    if (portableAsset?.browser_download_url) portableUrl = portableAsset.browser_download_url;

    bindDownloadButtons(setupUrl, portableUrl, release.html_url || releasesUrl);

    if (verBadgeEl && release.tag_name) {
      verBadgeEl.textContent = `Latest: ${release.tag_name}`;
    }
    if (setupSizeEl && setupAsset?.size) {
      setupSizeEl.textContent = `${gh.setupFilename} · ${formatBytes(setupAsset.size)}`;
    }
    if (portableSizeEl && portableAsset?.size) {
      portableSizeEl.textContent = `${gh.portableFilename} · ${formatBytes(portableAsset.size)}`;
    }
    if (statusEl) {
      statusEl.innerHTML = `Serving latest GitHub Release <strong>${release.tag_name || ''}</strong> from <a href="${release.html_url || releasesUrl}" target="_blank" rel="noopener">${gh.owner}/${gh.repo}</a>.`;
    }
  } catch {
    if (statusEl) {
      statusEl.innerHTML = `Direct downloads linked to <a href="${releasesUrl}" target="_blank" rel="noopener">${gh.owner}/${gh.repo}/releases/latest</a>.`;
    }
  }
}

document.querySelectorAll('.faq-q').forEach((btn) => {
  btn.addEventListener('click', () => {
    btn.closest('.faq-item').classList.toggle('open');
  });
});

const closeModalBtn = document.getElementById('closeGhModalBtn');
if (closeModalBtn) {
  closeModalBtn.addEventListener('click', () => {
    document.getElementById('ghConfigModal').classList.add('hidden');
  });
}

document.querySelectorAll('pre').forEach((pre) => {
  if (pre.id === 'readmePre') return;
  const btn = document.createElement('button');
  btn.className = 'copy-btn';
  btn.type = 'button';
  btn.textContent = 'Copy';
  btn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(pre.innerText.replace(/^Copy\s*/, ''));
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
  });
  pre.appendChild(btn);
});

const readmePre = document.getElementById('readmePre');
if (readmePre) {
  fetch('/README.md')
    .then((r) => (r.ok ? r.text() : 'README.md not found.'))
    .then((txt) => {
      readmePre.querySelector('code').textContent = txt;
    })
    .catch(() => {
      readmePre.querySelector('code').textContent = 'Could not load README.md.';
    });
}

hydrateGitHubRelease();
