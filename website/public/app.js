const gh = window.VELASPOOL_GITHUB || {
  owner: 'S-Pandit360',
  repo: 'velaspool',
  setupFilename: 'VelaSpool-Setup.exe',
  portableFilename: 'VelaSpool.exe',
  macArmFilename: 'VelaSpool-Mac-arm64.dmg',
  macX64Filename: 'VelaSpool-Mac-x64.dmg',
  linuxAppImageFilename: 'VelaSpool-Linux-x86_64.AppImage',
  linuxDebFilename: 'VelaSpool-Linux-amd64.deb',
  androidApkFilename: 'VelaSpool-Android.apk',
  iosIpaFilename: 'VelaSpool-iOS.ipa'
};

function getLatestDownloadUrl(filename) {
  return `https://github.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest/download/${encodeURIComponent(filename)}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function bindDownloadTarget(key, url, filename) {
  document.querySelectorAll(`[data-dl="${key}"]`).forEach((el) => {
    el.setAttribute('href', url);
    if (filename) {
      el.setAttribute('download', filename);
    }
  });
}

function bindAllDownloads(urls) {
  bindDownloadTarget('setup', urls.setup, gh.setupFilename);
  bindDownloadTarget('portable', urls.portable, gh.portableFilename);
  bindDownloadTarget('mac-arm64', urls.macArm, gh.macArmFilename);
  bindDownloadTarget('mac-x64', urls.macX64, gh.macX64Filename);
  bindDownloadTarget('linux-appimage', urls.linuxAppImage, gh.linuxAppImageFilename);
  bindDownloadTarget('linux-deb', urls.linuxDeb, gh.linuxDebFilename);
  bindDownloadTarget('android-apk', urls.androidApk, gh.androidApkFilename);
  bindDownloadTarget('ios-ipa', urls.iosIpa, gh.iosIpaFilename);
}

async function hydrateReleaseDownloads() {
  const statusEl = document.getElementById('downloadReadyStatus');
  const verBadgeEl = document.getElementById('releaseVersionBadge');

  const urls = {
    setup: getLatestDownloadUrl(gh.setupFilename),
    portable: getLatestDownloadUrl(gh.portableFilename),
    macArm: getLatestDownloadUrl(gh.macArmFilename),
    macX64: getLatestDownloadUrl(gh.macX64Filename),
    linuxAppImage: getLatestDownloadUrl(gh.linuxAppImageFilename),
    linuxDeb: getLatestDownloadUrl(gh.linuxDebFilename),
    androidApk: getLatestDownloadUrl(gh.androidApkFilename),
    iosIpa: getLatestDownloadUrl(gh.iosIpaFilename)
  };
  bindAllDownloads(urls);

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
    const androidAsset = findAsset(gh.androidApkFilename, /\.apk$/i);
    const iosAsset = findAsset(gh.iosIpaFilename, /\.ipa$/i);

    if (setupAsset?.browser_download_url) urls.setup = setupAsset.browser_download_url;
    if (portableAsset?.browser_download_url) urls.portable = portableAsset.browser_download_url;
    if (macArmAsset?.browser_download_url) urls.macArm = macArmAsset.browser_download_url;
    if (macX64Asset?.browser_download_url) urls.macX64 = macX64Asset.browser_download_url;
    if (linuxAppAsset?.browser_download_url) urls.linuxAppImage = linuxAppAsset.browser_download_url;
    if (linuxDebAsset?.browser_download_url) urls.linuxDeb = linuxDebAsset.browser_download_url;
    if (androidAsset?.browser_download_url) urls.androidApk = androidAsset.browser_download_url;
    if (iosAsset?.browser_download_url) urls.iosIpa = iosAsset.browser_download_url;

    bindAllDownloads(urls);

    if (verBadgeEl && release.tag_name) {
      verBadgeEl.textContent = `Version ${release.tag_name} · Windows, Linux, macOS, Android & iOS`;
    }
    const setSizeText = (elId, fallbackName, asset) => {
      const el = document.getElementById(elId);
      if (!el) return;
      el.textContent = asset?.size
        ? `${asset.name} · ${formatBytes(asset.size)}`
        : `${fallbackName} · Direct Download`;
    };
    setSizeText('setupSizeLabel', gh.setupFilename, setupAsset);
    setSizeText('portableSizeLabel', gh.portableFilename, portableAsset);
    setSizeText('macSizeLabel', 'VelaSpool-Mac (Apple Silicon & Intel)', macArmAsset || macX64Asset);
    setSizeText('linuxSizeLabel', 'AppImage & Debian (.deb)', linuxAppAsset || linuxDebAsset);
    setSizeText('mobileSizeLabel', 'Android (.apk) & iOS (.ipa)', androidAsset || iosAsset);

    if (statusEl) {
      statusEl.innerHTML = `Latest version <strong>${release.tag_name || ''}</strong> ready for direct download.`;
    }
  } catch {
    if (statusEl) {
      statusEl.textContent = 'Direct downloads ready.';
    }
  }
}

document.querySelectorAll('.faq-q').forEach((btn) => {
  btn.addEventListener('click', () => {
    btn.closest('.faq-item').classList.toggle('open');
  });
});

hydrateReleaseDownloads();
