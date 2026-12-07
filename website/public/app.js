const gh = window.VELASPOOL_GITHUB || {
  owner: 'S-Pandit360',
  repo: 'velaspool',
  setupFilename: 'VelaSpool-Setup.exe',
  portableFilename: 'VelaSpool.exe',
  macArmFilename: 'VelaSpool-Mac-arm64.dmg',
  macX64Filename: 'VelaSpool-Mac-x64.dmg',
  linuxAppImageFilename: 'VelaSpool-Linux-x86_64.AppImage',
  linuxDebFilename: 'VelaSpool-Linux-amd64.deb'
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

function bindDownloadTarget(key, url, filename) {
  document.querySelectorAll(`[data-dl="${key}"]`).forEach((el) => {
    el.setAttribute('href', url);
    if (isConfigured() && filename) {
      el.setAttribute('download', filename);
    }
  });
}

function bindAllDownloads(urls, releasesUrl) {
  bindDownloadTarget('setup', urls.setup, gh.setupFilename);
  bindDownloadTarget('portable', urls.portable, gh.portableFilename);
  bindDownloadTarget('mac-arm64', urls.macArm, gh.macArmFilename);
  bindDownloadTarget('mac-x64', urls.macX64, gh.macX64Filename);
  bindDownloadTarget('linux-appimage', urls.linuxAppImage, gh.linuxAppImageFilename);
  bindDownloadTarget('linux-deb', urls.linuxDeb, gh.linuxDebFilename);
  bindDownloadTarget('releases', releasesUrl, null);
}

async function hydrateGitHubRelease() {
  const statusEl = document.getElementById('ghReleaseStatus');
  const verBadgeEl = document.getElementById('releaseVersionBadge');
  const releasesUrl = getReleasesPageUrl();

  const urls = {
    setup: getLatestDownloadUrl(gh.setupFilename),
    portable: getLatestDownloadUrl(gh.portableFilename),
    macArm: getLatestDownloadUrl(gh.macArmFilename),
    macX64: getLatestDownloadUrl(gh.macX64Filename),
    linuxAppImage: getLatestDownloadUrl(gh.linuxAppImageFilename),
    linuxDeb: getLatestDownloadUrl(gh.linuxDebFilename)
  };
  bindAllDownloads(urls, releasesUrl);

  if (statusEl) {
    statusEl.innerHTML = `Connected to GitHub: <a href="${releasesUrl}" target="_blank" rel="noopener"><strong>${gh.owner}/${gh.repo}</strong></a> (checking latest release...)`;
  }

  try {
    const resp = await fetch(`https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const release = await resp.json();

    const assets = Array.isArray(release.assets) ? release.assets : [];
    const findAsset = (exactName, regex) =>
      assets.find((a) => a.name.toLowerCase() === String(exactName || '').toLowerCase()) ||
      assets.find((a) => regex.test(a.name));

    const setupAsset = findAsset(gh.setupFilename, /setup.*\.exe$/i);
    const portableAsset = findAsset(gh.portableFilename, /\.exe$/i);
    const macArmAsset = findAsset(gh.macArmFilename, /arm64\.dmg$/i);
    const macX64Asset = findAsset(gh.macX64Filename, /(x64|x86_64)\.dmg$/i);
    const linuxAppAsset = findAsset(gh.linuxAppImageFilename, /\.AppImage$/i);
    const linuxDebAsset = findAsset(gh.linuxDebFilename, /\.deb$/i);

    if (setupAsset?.browser_download_url) urls.setup = setupAsset.browser_download_url;
    if (portableAsset?.browser_download_url) urls.portable = portableAsset.browser_download_url;
    if (macArmAsset?.browser_download_url) urls.macArm = macArmAsset.browser_download_url;
    if (macX64Asset?.browser_download_url) urls.macX64 = macX64Asset.browser_download_url;
    if (linuxAppAsset?.browser_download_url) urls.linuxAppImage = linuxAppAsset.browser_download_url;
    if (linuxDebAsset?.browser_download_url) urls.linuxDeb = linuxDebAsset.browser_download_url;

    bindAllDownloads(urls, release.html_url || releasesUrl);

    if (verBadgeEl && release.tag_name) {
      verBadgeEl.textContent = `Latest: ${release.tag_name} · Win / macOS / Linux`;
    }
    const setSizeText = (elId, fallbackName, asset) => {
      const el = document.getElementById(elId);
      if (!el) return;
      el.textContent = asset?.size
        ? `${asset.name} · ${formatBytes(asset.size)}`
        : `${fallbackName} · Direct GitHub Download`;
    };
    setSizeText('setupSizeLabel', gh.setupFilename, setupAsset);
    setSizeText('portableSizeLabel', gh.portableFilename, portableAsset);
    setSizeText('macSizeLabel', 'VelaSpool-Mac (arm64 & x64)', macArmAsset || macX64Asset);
    setSizeText('linuxSizeLabel', 'VelaSpool-Linux (AppImage & .deb)', linuxAppAsset || linuxDebAsset);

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
