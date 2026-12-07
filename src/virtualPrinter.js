const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const { listPrinters, clearCapabilitiesCache, escapePsString } = require('./spooler');

const execFileAsync = promisify(execFile);

let pollTimer = null;
let handlingSpool = false;
let onCaptureCallback = null;
const pendingCaptures = new Map();

function getMacPdfServicePath() {
  return path.join(os.homedir(), 'Library', 'PDF Services', config.VIRTUAL_PRINTER_NAME);
}

function getLinuxCupsBackendPath() {
  if (fs.existsSync('/usr/lib/cups/backend')) return '/usr/lib/cups/backend/velaspool';
  if (fs.existsSync('/usr/libexec/cups/backend')) return '/usr/libexec/cups/backend/velaspool';
  return '/usr/lib/cups/backend/velaspool';
}

async function getVirtualPrinterStatus() {
  if (config.IS_MAC) {
    const installed = fs.existsSync(getMacPdfServicePath());
    return {
      installed,
      printerName: `PDF -> ${config.VIRTUAL_PRINTER_NAME}`,
      spoolFile: config.VIRTUAL_SPOOL_DIR,
      status: installed ? 'Ready (macOS PDF Services)' : 'Not Installed'
    };
  }

  const printers = await listPrinters();
  const found = printers.find(
    (p) => p.name.toLowerCase() === config.VIRTUAL_PRINTER_NAME.toLowerCase()
  );
  return {
    installed: Boolean(found),
    printerName: config.VIRTUAL_PRINTER_NAME,
    spoolFile: config.VIRTUAL_SPOOL_DIR,
    status: found ? found.status : 'Not Installed'
  };
}

async function runElevatedPowerShell(scriptContent) {
  const tmpScript = path.join(config.TEMP_PDF_DIR, `vp-${crypto.randomUUID()}.ps1`);
  fs.writeFileSync(tmpScript, scriptContent, 'utf8');
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpScript],
      { timeout: 30000, windowsHide: true }
    );
  } catch {
    const escapedPath = escapePsString(tmpScript);
    const launcher = `
      $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedPath}'
      if ($p.ExitCode -ne 0) { exit $p.ExitCode }
    `;
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
      { timeout: 60000, windowsHide: true }
    );
  } finally {
    try { fs.unlinkSync(tmpScript); } catch {}
  }
}

async function runLinuxPrivilegedScript(scriptContent) {
  const tmpScript = path.join(config.TEMP_PDF_DIR, `vp-${crypto.randomUUID()}.sh`);
  fs.writeFileSync(tmpScript, scriptContent, { mode: 0o755 });
  try {
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      await execFileAsync('sh', [tmpScript], { timeout: 30000 });
      return;
    }
    try {
      await execFileAsync('pkexec', ['sh', tmpScript], { timeout: 60000 });
    } catch {
      await execFileAsync('sudo', ['-n', 'sh', tmpScript], { timeout: 30000 });
    }
  } finally {
    try { fs.unlinkSync(tmpScript); } catch {}
  }
}

function buildMinimalCupsPpd() {
  return `*PPD-Adobe: "4.3"
*FormatVersion: "4.3"
*FileVersion: "1.0"
*LanguageVersion: English
*LanguageEncoding: ISOLatin1
*PCFileName: "VELASPOOL.PPD"
*Manufacturer: "VelaSpool"
*Product: "(VelaSpool Remote Printer)"
*ModelName: "VelaSpool Remote Printer"
*ShortNickName: "VelaSpool Remote"
*NickName: "VelaSpool Remote Printer"
*PSVersion: "(3010.000) 0"
*LanguageLevel: "3"
*ColorDevice: True
*DefaultColorSpace: RGB
*FileSystem: False
*Throughput: "1"
*cupsManualCopies: True
*cupsFilter2: "application/pdf application/pdf 0 -"
*cupsFilter2: "application/postscript application/postscript 0 -"
*OpenUI *PageSize/Media Size: PickOne
*OrderDependency: 10 AnySetup *PageSize
*DefaultPageSize: A4
*PageSize A4/A4: "<</PageSize[595 842]/ImagingBBox null>>setpagedevice"
*PageSize Letter/US Letter: "<</PageSize[612 792]/ImagingBBox null>>setpagedevice"
*PageSize Legal/US Legal: "<</PageSize[612 1008]/ImagingBBox null>>setpagedevice"
*CloseUI: *PageSize
*OpenUI *PageRegion/PageRegion: PickOne
*OrderDependency: 10 AnySetup *PageRegion
*DefaultPageRegion: A4
*PageRegion A4/A4: "<</PageSize[595 842]/ImagingBBox null>>setpagedevice"
*PageRegion Letter/US Letter: "<</PageSize[612 792]/ImagingBBox null>>setpagedevice"
*PageRegion Legal/US Legal: "<</PageSize[612 1008]/ImagingBBox null>>setpagedevice"
*CloseUI: *PageRegion
*DefaultImageableArea: A4
*ImageableArea A4/A4: "0 0 595 842"
*ImageableArea Letter/US Letter: "0 0 612 792"
*ImageableArea Legal/US Legal: "0 0 612 1008"
*DefaultPaperDimension: A4
*PaperDimension A4/A4: "595 842"
*PaperDimension Letter/US Letter: "612 792"
*PaperDimension Legal/US Legal: "612 1008"
`;
}

async function installVirtualPrinter() {
  if (config.IS_MAC) {
    fs.mkdirSync(config.VIRTUAL_SPOOL_DIR, { recursive: true });
    const servicePath = getMacPdfServicePath();
    fs.mkdirSync(path.dirname(servicePath), { recursive: true });
    const spoolEsc = config.VIRTUAL_SPOOL_DIR.replace(/"/g, '\\"');
    const script = `#!/bin/sh
SPOOL_DIR="${spoolEsc}"
mkdir -p "$SPOOL_DIR"
SRC_PDF="$3"
if [ -z "$SRC_PDF" ] || [ ! -f "$SRC_PDF" ]; then
  exit 1
fi
OUT_PDF="$SPOOL_DIR/job-$(date +%s)-$$.pdf"
cp "$SRC_PDF" "$OUT_PDF.part" && mv "$OUT_PDF.part" "$OUT_PDF"
`;
    fs.writeFileSync(servicePath, script, { mode: 0o755 });
    return getVirtualPrinterStatus();
  }

  if (config.IS_LINUX) {
    const backendPath = getLinuxCupsBackendPath();
    const ppdTmp = path.join(config.TEMP_PDF_DIR, `velaspool-${crypto.randomUUID()}.ppd`);
    fs.writeFileSync(ppdTmp, buildMinimalCupsPpd(), 'utf8');

    const backendScript = `#!/bin/sh
if [ "$#" -eq 0 ]; then
  echo 'direct velaspool:/ "VelaSpool" "VelaSpool Remote Printer"'
  exit 0
fi
SPOOL_DIR="/tmp/velaspool-spool"
mkdir -p "$SPOOL_DIR"
chmod 1777 "$SPOOL_DIR"
JOB_ID="$1"
INPUT_FILE="$6"
OUT_BASE="$SPOOL_DIR/cups-$JOB_ID-$(date +%s)-$$.pdf"
TMP_RAW="$OUT_BASE.raw"
if [ -n "$INPUT_FILE" ] && [ -f "$INPUT_FILE" ]; then
  cp "$INPUT_FILE" "$TMP_RAW"
else
  cat > "$TMP_RAW"
fi
HEADER=$(head -c 5 "$TMP_RAW" 2>/dev/null)
if [ "$HEADER" = "%PDF-" ]; then
  mv "$TMP_RAW" "$OUT_BASE.part"
else
  if command -v ps2pdf >/dev/null 2>&1; then
    ps2pdf "$TMP_RAW" "$OUT_BASE.part"
    rm -f "$TMP_RAW"
  else
    mv "$TMP_RAW" "$OUT_BASE.part"
  fi
fi
chmod 0666 "$OUT_BASE.part"
mv "$OUT_BASE.part" "$OUT_BASE"
exit 0
`;
    const backendTmp = path.join(config.TEMP_PDF_DIR, `backend-${crypto.randomUUID()}.sh`);
    fs.writeFileSync(backendTmp, backendScript, 'utf8');

    const installScript = `#!/bin/sh
set -e
mkdir -p /tmp/velaspool-spool
chmod 1777 /tmp/velaspool-spool
mkdir -p "$(dirname '${backendPath}')"
cp '${backendTmp}' '${backendPath}'
chown root:root '${backendPath}' 2>/dev/null || true
chmod 0700 '${backendPath}'
lpadmin -p '${config.VIRTUAL_PRINTER_NAME}' -E -v 'velaspool:/' -P '${ppdTmp}' -D 'VelaSpool Remote Printer'
`;
    try {
      await runLinuxPrivilegedScript(installScript);
    } finally {
      try { fs.unlinkSync(ppdTmp); } catch {}
      try { fs.unlinkSync(backendTmp); } catch {}
    }
    clearCapabilitiesCache();
    return getVirtualPrinterStatus();
  }

  // Windows
  const spoolDirEsc = escapePsString(config.VIRTUAL_SPOOL_DIR);
  const spoolFileEsc = escapePsString(config.VIRTUAL_SPOOL_FILE);
  const printerEsc = escapePsString(config.VIRTUAL_PRINTER_NAME);

  const script = `
    $ErrorActionPreference = 'Stop'
    $spoolDir = '${spoolDirEsc}'
    $spoolFile = '${spoolFileEsc}'
    $printerName = '${printerEsc}'

    New-Item -ItemType Directory -Force -Path $spoolDir | Out-Null
    $acl = Get-Acl $spoolDir
    $usersSid = New-Object System.Security.Principal.SecurityIdentifier([System.Security.Principal.WellKnownSidType]::BuiltinUsersSid, $null)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($usersSid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.SetAccessRule($rule)
    Set-Acl $spoolDir $acl

    if (-not (Get-PrinterPort -Name $spoolFile -ErrorAction SilentlyContinue)) {
      Add-PrinterPort -Name $spoolFile
    }
    if (-not (Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {
      Add-Printer -Name $printerName -DriverName 'Microsoft Print To PDF' -PortName $spoolFile
    }
  `;

  await runElevatedPowerShell(script);
  clearCapabilitiesCache();
  return getVirtualPrinterStatus();
}

async function uninstallVirtualPrinter() {
  if (config.IS_MAC) {
    const servicePath = getMacPdfServicePath();
    if (fs.existsSync(servicePath)) {
      try { fs.unlinkSync(servicePath); } catch {}
    }
    if (fs.existsSync(config.VIRTUAL_SPOOL_DIR)) {
      try { fs.rmSync(config.VIRTUAL_SPOOL_DIR, { recursive: true, force: true }); } catch {}
    }
    return getVirtualPrinterStatus();
  }

  if (config.IS_LINUX) {
    const backendPath = getLinuxCupsBackendPath();
    const script = `#!/bin/sh
lpadmin -x '${config.VIRTUAL_PRINTER_NAME}' 2>/dev/null || true
rm -f '${backendPath}'
rm -rf /tmp/velaspool-spool
`;
    await runLinuxPrivilegedScript(script);
    clearCapabilitiesCache();
    return getVirtualPrinterStatus();
  }

  // Windows
  const spoolFileEsc = escapePsString(config.VIRTUAL_SPOOL_FILE);
  const printerEsc = escapePsString(config.VIRTUAL_PRINTER_NAME);
  const baseDirEsc = escapePsString(path.dirname(config.VIRTUAL_SPOOL_DIR));

  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    Remove-Printer -Name '${printerEsc}'
    Remove-PrinterPort -Name '${spoolFileEsc}'
    if (Test-Path '${baseDirEsc}') {
      Remove-Item -Path '${baseDirEsc}' -Recurse -Force -ErrorAction SilentlyContinue
    }
  `;

  await runElevatedPowerShell(script);
  clearCapabilitiesCache();
  return getVirtualPrinterStatus();
}

async function cleanupProgramDataIfAny() {
  const vpStatus = await getVirtualPrinterStatus().catch(() => ({ installed: false }));
  if (!config.IS_WIN) {
    if (vpStatus.installed) {
      await uninstallVirtualPrinter().catch(() => {});
    }
    if (fs.existsSync(config.VIRTUAL_SPOOL_DIR)) {
      try { fs.rmSync(config.VIRTUAL_SPOOL_DIR, { recursive: true, force: true }); } catch {}
    }
    return;
  }

  const baseDir = path.dirname(config.VIRTUAL_SPOOL_DIR);
  if (vpStatus.installed) {
    await uninstallVirtualPrinter().catch(() => {});
  } else if (fs.existsSync(baseDir)) {
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch {
      await uninstallVirtualPrinter().catch(() => {});
    }
  }
}

function captureIncomingPdfFile(srcPath) {
  const stat = fs.statSync(srcPath);
  if (stat.size < 120) return false;

  // Attempt exclusive handle check to confirm spooler finished writing
  const fd = fs.openSync(srcPath, 'r+');
  fs.closeSync(fd);

  const captureId = 'cap-' + crypto.randomUUID().slice(0, 10);
  const destPath = path.join(config.TEMP_PDF_DIR, `${captureId}.pdf`);
  try {
    fs.renameSync(srcPath, destPath);
  } catch {
    fs.copyFileSync(srcPath, destPath);
    fs.unlinkSync(srcPath);
  }

  const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const capture = {
    id: captureId,
    filePath: destPath,
    filename: `App-Print-${stamp}.pdf`,
    fileSize: stat.size,
    createdAt: new Date().toISOString()
  };

  pendingCaptures.set(captureId, capture);
  if (typeof onCaptureCallback === 'function') {
    onCaptureCallback(capture);
  }
  return true;
}

function checkSpoolDir() {
  if (handlingSpool) return;
  if (!fs.existsSync(config.VIRTUAL_SPOOL_DIR)) return;

  handlingSpool = true;
  try {
    const entries = fs.readdirSync(config.VIRTUAL_SPOOL_DIR);
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.pdf')) continue;
      const full = path.join(config.VIRTUAL_SPOOL_DIR, entry);
      try {
        captureIncomingPdfFile(full);
      } catch {
        // Still locked by spooler; retry next tick
      }
    }
  } catch {
    // Ignore directory read glitches
  } finally {
    handlingSpool = false;
  }
}

function startVirtualSpoolWatcher(onCaptured) {
  onCaptureCallback = onCaptured;
  try {
    fs.mkdirSync(config.VIRTUAL_SPOOL_DIR, { recursive: true });
    if (config.IS_LINUX) {
      try { fs.chmodSync(config.VIRTUAL_SPOOL_DIR, 0o1777); } catch {}
    }
  } catch {}
  if (!pollTimer) {
    pollTimer = setInterval(checkSpoolDir, 850);
  }
}

function listPendingCaptures() {
  const list = [];
  for (const [id, cap] of pendingCaptures.entries()) {
    if (!fs.existsSync(cap.filePath)) {
      pendingCaptures.delete(id);
      continue;
    }
    list.push({
      id: cap.id,
      filename: cap.filename,
      fileSize: cap.fileSize,
      createdAt: cap.createdAt
    });
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function getPendingCapture(captureId) {
  const cap = pendingCaptures.get(captureId);
  if (!cap || !fs.existsSync(cap.filePath)) return null;
  return cap;
}

function consumePendingCapture(captureId, deleteFile = true) {
  const cap = pendingCaptures.get(captureId);
  pendingCaptures.delete(captureId);
  if (cap && deleteFile && fs.existsSync(cap.filePath)) {
    try { fs.unlinkSync(cap.filePath); } catch {}
  }
  return cap;
}

module.exports = {
  getVirtualPrinterStatus,
  installVirtualPrinter,
  uninstallVirtualPrinter,
  cleanupProgramDataIfAny,
  startVirtualSpoolWatcher,
  listPendingCaptures,
  getPendingCapture,
  consumePendingCapture
};
