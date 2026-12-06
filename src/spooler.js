const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');

const execFileAsync = promisify(execFile);

function escapePsString(value) {
  return String(value || '').replace(/'/g, "''");
}

async function runPowerShell(script, timeoutMs = 18000) {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }
  );
  return (stdout || '').trim();
}

function normalizeJsonArray(raw) {
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

const KNOWN_BRANDS = [
  { regex: /\b(brother)\b/i, name: 'Brother' },
  { regex: /\b(hewlett[-\s]?packard|hp)\b/i, name: 'HP' },
  { regex: /\b(canon)\b/i, name: 'Canon' },
  { regex: /\b(epson|seiko epson)\b/i, name: 'Epson' },
  { regex: /\b(samsung)\b/i, name: 'Samsung' },
  { regex: /\b(xerox|fuji xerox)\b/i, name: 'Xerox' },
  { regex: /\b(ricoh)\b/i, name: 'Ricoh' },
  { regex: /\b(kyocera)\b/i, name: 'Kyocera' },
  { regex: /\b(lexmark)\b/i, name: 'Lexmark' },
  { regex: /\b(pantum)\b/i, name: 'Pantum' },
  { regex: /\b(konica\s*minolta)\b/i, name: 'Konica Minolta' },
  { regex: /\b(toshiba)\b/i, name: 'Toshiba' },
  { regex: /\b(sharp)\b/i, name: 'Sharp' },
  { regex: /\b(oki|okidata)\b/i, name: 'OKI' },
  { regex: /\b(zebra)\b/i, name: 'Zebra' },
  { regex: /\b(dymo)\b/i, name: 'Dymo' },
  { regex: /\b(rollo)\b/i, name: 'Rollo' },
  { regex: /\b(bixolon)\b/i, name: 'Bixolon' },
  { regex: /\b(star micronics)\b/i, name: 'Star' },
  { regex: /\b(microsoft)\b/i, name: 'Microsoft' }
];

function extractCompanyAndModel(name, driverName, driverManufacturer) {
  const rawMfg = String(driverManufacturer || '').trim();
  const combined = `${name || ''} ${driverName || ''} ${rawMfg}`;

  let company = '';
  for (const b of KNOWN_BRANDS) {
    if (b.regex.test(rawMfg)) {
      company = b.name;
      break;
    }
  }
  if (!company) {
    for (const b of KNOWN_BRANDS) {
      if (b.regex.test(combined)) {
        company = b.name;
        break;
      }
    }
  }
  if (!company && rawMfg && !/^(generic|local|unknown|standard)$/i.test(rawMfg)) {
    company = rawMfg;
  }
  if (!company) {
    company = 'Generic';
  }

  let model = String(driverName || name || '').trim();
  // Remove redundant company prefix or generic class suffix for cleaner model display
  if (company && company !== 'Generic') {
    const escapedCompany = company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    model = model.replace(new RegExp(`^${escapedCompany}\\s+`, 'i'), '').trim();
  }
  model = model
    .replace(/\s+(Class Driver|PCL6|PCL 6|PS|XPS|V4)$/i, '')
    .trim();

  if (!model) {
    model = String(name || driverName || 'Printer').trim();
  }

  return { company, model };
}

function classifyPrinter(p) {
  const port = String(p.portName || '');
  const name = String(p.name || '');
  const driver = String(p.driverName || '');
  const type = String(p.type || '');
  const offlineStates = new Set(['Offline', 'Error', 'PaperOut', 'NotAvailable', 'ServerUnknown']);
  const online = !p.workOffline && !offlineStates.has(p.status);

  const isVelaSpoolVirtual = name.toLowerCase() === config.VIRTUAL_PRINTER_NAME.toLowerCase();
  const isVirtualPort = /^(PORTPROMPT:|SHRFAX:|nul:|FILE:|Microsoft\.Office\.OneNote)/i.test(port) ||
    port.toLowerCase().includes('velaspool\\spool');
  const isVirtualName = isVelaSpoolVirtual ||
    /(Microsoft Print to PDF|Microsoft XPS Document Writer|OneNote|Fax|Adobe PDF|Foxit.*PDF|CutePDF|Bullzip|PDFCreator|Send To Microsoft OneNote|KB Print Public Printer)/i.test(`${name} ${driver}`);

  let connectionType = 'local';
  let connectionLabel = 'Local';
  let isVirtual = false;

  if (isVirtualPort || isVirtualName) {
    isVirtual = true;
    connectionType = 'virtual';
    connectionLabel = isVelaSpoolVirtual ? 'VelaSpool Virtual' : 'Virtual Printer';
  } else if (/^(USB\d+|DOT4_)/i.test(port)) {
    connectionType = 'usb';
    connectionLabel = 'USB';
  } else if (port.startsWith('\\\\')) {
    connectionType = 'shared';
    connectionLabel = 'Windows Shared';
  } else if (
    type === 'Connection' ||
    /^(WSD|IP_|TCP|HTTP|CNBJNP|BJNP|BRN|MFNP|192\.|10\.|172\.)/i.test(port) ||
    /\d+\.\d+\.\d+\.\d+/.test(port)
  ) {
    connectionType = 'wifi_network';
    connectionLabel = 'Wi-Fi / Network';
  }

  const { company, model } = extractCompanyAndModel(name, driver, p.manufacturer);

  return {
    name,
    company,
    model,
    driverName: driver,
    portName: port,
    status: p.status || 'Normal',
    workOffline: Boolean(p.workOffline),
    shared: Boolean(p.shared),
    jobCount: Number(p.jobCount || 0),
    type,
    isWindowsDefault: Boolean(p.isWindowsDefault),
    online,
    isVirtual,
    isVelaSpoolVirtual,
    connectionType,
    connectionLabel,
    supportsColor: Boolean(p.supportsColor),
    supportsDuplex: Boolean(p.supportsDuplex)
  };
}

let listPrintersCache = { at: 0, data: null };

async function listPrinters(forceRefresh = false) {
  if (!forceRefresh && listPrintersCache.data && Date.now() - listPrintersCache.at < 8000) {
    return listPrintersCache.data;
  }

  const script = `
    $def = (Get-CimInstance Win32_Printer -Filter "Default=True" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Name)
    $cimMap = @{}
    Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | ForEach-Object {
      $cimMap[$_.Name] = $_
    }
    $drvMap = @{}
    Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object {
      $drvMap[$_.Name] = $_
    }

    $printers = Get-Printer | ForEach-Object {
      $pName = $_.Name
      $drvName = $_.DriverName
      $mfg = ''
      if ($drvMap.ContainsKey($drvName) -and $drvMap[$drvName].Manufacturer) {
        $mfg = [string]$drvMap[$drvName].Manufacturer
      }

      $capDescs = ''
      if ($cimMap.ContainsKey($pName) -and $cimMap[$pName].CapabilityDescriptions) {
        $capDescs = ($cimMap[$pName].CapabilityDescriptions -join ',')
      }

      $supportsColor = $false
      $supportsDuplex = $false

      if ($capDescs -match 'Color') { $supportsColor = $true }
      if ($capDescs -match 'Duplex') { $supportsDuplex = $true }

      try {
        $cfg = Get-PrintConfiguration -PrinterName $pName -ErrorAction Stop
        if ($cfg.Color) { $supportsColor = $true }
        if ($cfg.PrintCapabilitiesXML) {
          [xml]$xml = $cfg.PrintCapabilitiesXML
          $ns = New-Object System.Xml.XmlNamespaceManager($xml.NameTable)
          $ns.AddNamespace('psf', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework')
          $ns.AddNamespace('psk', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords')

          $colorFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:PageOutputColor']", $ns)
          if ($colorFeat) {
            foreach ($opt in $colorFeat.SelectNodes("psf:Option", $ns)) {
              $optName = $opt.GetAttribute('name')
              if ($optName -match 'Color$' -and $optName -notmatch 'Monochrome|Grayscale') {
                $supportsColor = $true
              }
            }
          }

          $dupFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:JobDuplexAllDocumentsContiguously']", $ns)
          if (-not $dupFeat) {
            $dupFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:PageDuplex']", $ns)
          }
          if ($dupFeat) {
            foreach ($opt in $dupFeat.SelectNodes("psf:Option", $ns)) {
              $optName = $opt.GetAttribute('name')
              if ($optName -match 'TwoSided|Duplex') {
                $supportsDuplex = $true
              }
            }
          }
        }
      } catch {
        # Fallback to CIM CapabilityDescriptions only
      }

      [PSCustomObject]@{
        name = $pName
        driverName = $drvName
        manufacturer = $mfg
        portName = $_.PortName
        status = $_.PrinterStatus.ToString()
        workOffline = [bool]$_.WorkOffline
        shared = [bool]$_.Shared
        jobCount = [int]$_.JobCount
        type = $_.Type.ToString()
        isWindowsDefault = ($pName -eq $def)
        supportsColor = $supportsColor
        supportsDuplex = $supportsDuplex
      }
    }
    if ($null -eq $printers) { '[]' } else { $printers | ConvertTo-Json -Compress }
  `;

  const raw = await runPowerShell(script, 25000);
  const result = normalizeJsonArray(raw).map(classifyPrinter);
  listPrintersCache = { at: Date.now(), data: result };
  return result;
}

async function getPrinterStatus(printerName) {
  if (!printerName) {
    return {
      name: '',
      found: false,
      online: false,
      status: 'Unconfigured',
      workOffline: true,
      jobCount: 0
    };
  }
  const printers = await listPrinters();
  const match = printers.find(
    (p) => p.name.toLowerCase() === String(printerName).trim().toLowerCase()
  );
  if (!match) {
    return {
      name: printerName,
      found: false,
      online: false,
      status: 'NotFound',
      workOffline: true,
      jobCount: 0
    };
  }
  return { ...match, found: true };
}

async function getPrintJobs(printerName) {
  if (!printerName) return [];
  const escaped = escapePsString(printerName);
  const script = `
    try {
      $jobs = Get-PrintJob -PrinterName '${escaped}' -ErrorAction Stop | ForEach-Object {
        [PSCustomObject]@{
          id = [int]$_.Id
          documentName = $_.DocumentName
          jobStatus = $_.JobStatus.ToString()
          pagesPrinted = [int]$_.PagesPrinted
          totalPages = [int]$_.TotalPages
          size = [int64]$_.Size
          submittedTime = if ($_.SubmittedTime) { $_.SubmittedTime.ToString('o') } else { $null }
        }
      }
      if ($null -eq $jobs) { '[]' } else { $jobs | ConvertTo-Json -Compress }
    } catch {
      '[]'
    }
  `;
  const raw = await runPowerShell(script);
  return normalizeJsonArray(raw);
}

async function cancelSpoolerJob(printerName, jobId) {
  if (!printerName || !jobId) return false;
  const escaped = escapePsString(printerName);
  const numericId = Number(jobId);
  if (!Number.isInteger(numericId) || numericId <= 0) return false;
  const script = `
    try {
      Remove-PrintJob -PrinterName '${escaped}' -ID ${numericId} -ErrorAction Stop
      'ok'
    } catch {
      'err'
    }
  `;
  const raw = await runPowerShell(script);
  return raw === 'ok';
}

const capabilitiesCache = new Map();

async function getPrinterCapabilities(printerName) {
  const fallback = {
    supportsColor: false,
    supportsDuplex: false,
    duplexModes: ['OneSided'],
    paperSizes: [
      { id: 'A4', label: 'A4', widthMm: 210, heightMm: 297 },
      { id: 'Letter', label: 'Letter', widthMm: 215.9, heightMm: 279.4 },
      { id: 'Legal', label: 'Legal', widthMm: 215.9, heightMm: 355.6 },
      { id: 'Executive', label: 'Executive', widthMm: 184.15, heightMm: 266.7 },
      { id: 'A5', label: 'A5', widthMm: 148, heightMm: 210 },
      { id: 'A6', label: 'A6', widthMm: 105, heightMm: 148 }
    ],
    mediaTypes: ['Plain Paper', 'Thin Paper', 'Thick Paper', 'Recycled Paper', 'Envelope'],
    resolutions: ['300 dpi', '600 dpi', '1200 dpi'],
    inputBins: ['Auto Select', 'Tray 1', 'Manual Feed']
  };

  if (!printerName) return fallback;
  const cacheKey = printerName.toLowerCase();
  const cached = capabilitiesCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60000) {
    return cached.data;
  }

  const escaped = escapePsString(printerName);
  const script = `
    try {
      $cfg = Get-PrintConfiguration -PrinterName '${escaped}' -ErrorAction Stop
      [xml]$xml = $cfg.PrintCapabilitiesXML
      $ns = New-Object System.Xml.XmlNamespaceManager($xml.NameTable)
      $ns.AddNamespace('psf', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework')
      $ns.AddNamespace('psk', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords')

      function Get-FeatureOptions($featName) {
        $feat = $xml.SelectSingleNode("//psf:Feature[@name='$featName']", $ns)
        if ($null -eq $feat) { return @() }
        $opts = @()
        foreach ($opt in $feat.SelectNodes("psf:Option", $ns)) {
          $disp = $opt.SelectSingleNode("psf:Property[@name='psk:DisplayName']/psf:Value", $ns)
          $name = if ($disp -and $disp.InnerText) { $disp.InnerText } else { $opt.GetAttribute('name') }
          $opts += $name
        }
        return $opts
      }

      $sizes = @()
      $sizeFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:PageMediaSize']", $ns)
      if ($sizeFeat) {
        foreach ($opt in $sizeFeat.SelectNodes("psf:Option", $ns)) {
          $disp = $opt.SelectSingleNode("psf:Property[@name='psk:DisplayName']/psf:Value", $ns)
          $wNode = $opt.SelectSingleNode("psf:ScoredProperty[@name='psk:MediaSizeWidth']/psf:Value", $ns)
          $hNode = $opt.SelectSingleNode("psf:ScoredProperty[@name='psk:MediaSizeHeight']/psf:Value", $ns)
          $label = if ($disp -and $disp.InnerText) { $disp.InnerText } else { $opt.GetAttribute('name') }
          $wMm = if ($wNode) { [Math]::Round(([double]$wNode.InnerText) / 1000, 1) } else { 210 }
          $hMm = if ($hNode) { [Math]::Round(([double]$hNode.InnerText) / 1000, 1) } else { 297 }
          $sizes += [PSCustomObject]@{ id = $label; label = $label; widthMm = $wMm; heightMm = $hMm }
        }
      }

      $colorFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:PageOutputColor']", $ns)
      $hasColor = [bool]$cfg.Color
      if ($colorFeat) {
        foreach ($opt in $colorFeat.SelectNodes("psf:Option", $ns)) {
          $optName = $opt.GetAttribute('name')
          if ($optName -match 'Color$' -and $optName -notmatch 'Monochrome|Grayscale') {
            $hasColor = $true
          }
        }
      }

      $dupFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:JobDuplexAllDocumentsContiguously']", $ns)
      if (-not $dupFeat) { $dupFeat = $xml.SelectSingleNode("//psf:Feature[@name='psk:PageDuplex']", $ns) }
      $hasDuplex = $false
      if ($dupFeat) {
        foreach ($opt in $dupFeat.SelectNodes("psf:Option", $ns)) {
          if ($opt.GetAttribute('name') -match 'TwoSided|Duplex') { $hasDuplex = $true }
        }
      }

      $duplex = Get-FeatureOptions 'psk:JobDuplexAllDocumentsContiguously'
      $media = Get-FeatureOptions 'psk:PageMediaType'
      $res = Get-FeatureOptions 'psk:PageResolution'
      $bins = Get-FeatureOptions 'psk:JobInputBin'
      if ($bins.Count -eq 0) { $bins = Get-FeatureOptions 'psk:PageInputBin' }

      [PSCustomObject]@{
        supportsColor = $hasColor
        supportsDuplex = $hasDuplex
        duplexModes = $duplex
        paperSizes = $sizes
        mediaTypes = $media
        resolutions = $res
        inputBins = $bins
      } | ConvertTo-Json -Depth 4 -Compress
    } catch {
      'null'
    }
  `;

  try {
    const raw = await runPowerShell(script);
    if (!raw || raw === 'null') return fallback;
    const parsed = JSON.parse(raw);
    const data = {
      supportsColor: Boolean(parsed.supportsColor),
      supportsDuplex: Boolean(parsed.supportsDuplex),
      duplexModes: Array.isArray(parsed.duplexModes) && parsed.duplexModes.length > 0 ? parsed.duplexModes : fallback.duplexModes,
      paperSizes: Array.isArray(parsed.paperSizes) && parsed.paperSizes.length > 0 ? parsed.paperSizes : fallback.paperSizes,
      mediaTypes: Array.isArray(parsed.mediaTypes) && parsed.mediaTypes.length > 0 ? parsed.mediaTypes : fallback.mediaTypes,
      resolutions: Array.isArray(parsed.resolutions) && parsed.resolutions.length > 0 ? parsed.resolutions : fallback.resolutions,
      inputBins: Array.isArray(parsed.inputBins) && parsed.inputBins.length > 0 ? parsed.inputBins : fallback.inputBins
    };
    capabilitiesCache.set(cacheKey, { at: Date.now(), data });
    return data;
  } catch {
    return fallback;
  }
}

module.exports = {
  runPowerShell,
  escapePsString,
  listPrinters,
  getPrinterStatus,
  getPrinterCapabilities,
  clearCapabilitiesCache: () => {
    capabilitiesCache.clear();
    listPrintersCache = { at: 0, data: null };
  },
  getPrintJobs,
  cancelSpoolerJob
};
