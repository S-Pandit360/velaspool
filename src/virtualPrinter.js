const fs = require('fs');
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

async function getVirtualPrinterStatus() {
  const printers = await listPrinters();
  const found = printers.find(
    (p) => p.name.toLowerCase() === config.VIRTUAL_PRINTER_NAME.toLowerCase()
  );
  return {
    installed: Boolean(found),
    printerName: config.VIRTUAL_PRINTER_NAME,
    spoolFile: config.VIRTUAL_SPOOL_FILE,
    status: found ? found.status : 'Not Installed'
  };
}

async function runElevatedPowerShell(scriptContent) {
  const tmpScript = path.join(config.TEMP_PDF_DIR, `vp-${crypto.randomUUID()}.ps1`);
  fs.writeFileSync(tmpScript, scriptContent, 'utf8');
  try {
    // Try direct execution first (succeeds if VelaSpool runs elevated)
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpScript],
      { timeout: 30000, windowsHide: true }
    );
  } catch {
    // Request UAC elevation so Add-Printer / Add-PrinterPort succeeds for standard users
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

async function installVirtualPrinter() {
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

function checkSpoolFile() {
  if (handlingSpool) return;
  if (!fs.existsSync(config.VIRTUAL_SPOOL_FILE)) return;

  handlingSpool = true;
  try {
    const stat = fs.statSync(config.VIRTUAL_SPOOL_FILE);
    if (stat.size < 120) {
      handlingSpool = false;
      return;
    }

    // Attempt exclusive open to ensure Windows Print Spooler has finished writing
    const fd = fs.openSync(config.VIRTUAL_SPOOL_FILE, 'r+');
    fs.closeSync(fd);

    const captureId = 'cap-' + crypto.randomUUID().slice(0, 10);
    const destPath = path.join(config.TEMP_PDF_DIR, `${captureId}.pdf`);
    fs.renameSync(config.VIRTUAL_SPOOL_FILE, destPath);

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
  } catch {
    // File still locked by Windows spooler; retry on next tick
  } finally {
    handlingSpool = false;
  }
}

function startVirtualSpoolWatcher(onCaptured) {
  onCaptureCallback = onCaptured;
  try {
    fs.mkdirSync(config.VIRTUAL_SPOOL_DIR, { recursive: true });
  } catch {
    // Will be created on virtual printer install
  }
  if (!pollTimer) {
    pollTimer = setInterval(checkSpoolFile, 850);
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
