const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
const config = require('./config');
const { runPowerShell, escapePsString } = require('./spooler');

const execFileAsync = promisify(execFile);

const PAPER_DIMENSIONS = {
  A4: [595.28, 841.89],
  Letter: [612, 792],
  Legal: [612, 1008],
  Executive: [521.86, 756],
  A5: [419.53, 595.28],
  A6: [297.64, 419.53]
};

function getPageDims(paperSize) {
  return PAPER_DIMENSIONS[paperSize] || PAPER_DIMENSIONS.A4;
}

async function convertImageToPdf(inputPath, outputPdfPath, paperSize) {
  const bytes = fs.readFileSync(inputPath);
  const ext = path.extname(inputPath).toLowerCase();
  const pdfDoc = await PDFDocument.create();

  const image = ext === '.png'
    ? await pdfDoc.embedPng(bytes)
    : await pdfDoc.embedJpg(bytes);

  const [baseW, baseH] = getPageDims(paperSize);
  const isLandscapeImg = image.width > image.height * 1.15;
  const pageW = isLandscapeImg ? baseH : baseW;
  const pageH = isLandscapeImg ? baseW : baseH;

  const margin = 24;
  const maxW = pageW - margin * 2;
  const maxH = pageH - margin * 2;
  const scale = Math.min(maxW / image.width, maxH / image.height, 1);
  const drawW = image.width * scale;
  const drawH = image.height * scale;

  const page = pdfDoc.addPage([pageW, pageH]);
  page.drawImage(image, {
    x: (pageW - drawW) / 2,
    y: (pageH - drawH) / 2,
    width: drawW,
    height: drawH
  });

  const pdfBytes = await pdfDoc.save();
  fs.writeFileSync(outputPdfPath, pdfBytes);
  return outputPdfPath;
}

function wrapLine(text, maxChars) {
  const clean = text.replace(/\r/g, '').replace(/\t/g, '    ');
  if (clean.length <= maxChars) return [clean];
  const chunks = [];
  for (let i = 0; i < clean.length; i += maxChars) {
    chunks.push(clean.slice(i, i + maxChars));
  }
  return chunks;
}

async function convertTextToPdf(inputPath, outputPdfPath, paperSize) {
  const rawText = fs.readFileSync(inputPath, 'utf8');
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Courier);
  const [pageW, pageH] = getPageDims(paperSize);

  const fontSize = 10;
  const lineHeight = 14;
  const margin = 42;
  const usableWidth = pageW - margin * 2;
  const charWidth = font.widthOfTextAtSize('M', fontSize);
  const maxChars = Math.max(20, Math.floor(usableWidth / charWidth));
  const linesPerPage = Math.max(10, Math.floor((pageH - margin * 2) / lineHeight));

  const wrappedLines = [];
  for (const line of rawText.split('\n')) {
    wrappedLines.push(...wrapLine(line, maxChars));
  }
  if (wrappedLines.length === 0) wrappedLines.push('');

  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    const page = pdfDoc.addPage([pageW, pageH]);
    const slice = wrappedLines.slice(i, i + linesPerPage);
    let y = pageH - margin - fontSize;
    for (const line of slice) {
      const safeLine = line.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
      page.drawText(safeLine, {
        x: margin,
        y,
        size: fontSize,
        font,
        color: rgb(0.08, 0.08, 0.08)
      });
      y -= lineHeight;
    }
  }

  const pdfBytes = await pdfDoc.save();
  fs.writeFileSync(outputPdfPath, pdfBytes);
  return outputPdfPath;
}

async function convertViaLibreOffice(inputPath, outputPdfPath) {
  const candidates = [
    'soffice',
    'libreoffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe'
  ];

  const outDir = path.dirname(outputPdfPath);
  const expectedBase = path.basename(inputPath, path.extname(inputPath)) + '.pdf';
  const generatedPath = path.join(outDir, expectedBase);

  let lastErr = null;
  for (const bin of candidates) {
    try {
      await execFileAsync(
        bin,
        ['--headless', '--convert-to', 'pdf', '--outdir', outDir, path.resolve(inputPath)],
        { timeout: 60000, windowsHide: true }
      );
      if (fs.existsSync(generatedPath)) {
        if (path.resolve(generatedPath) !== path.resolve(outputPdfPath)) {
          fs.renameSync(generatedPath, outputPdfPath);
        }
        return outputPdfPath;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Failed to convert Office document to PDF. Install LibreOffice${config.IS_WIN ? ' or Microsoft Office' : ''} on the Host PC.` +
    (lastErr ? ` (${lastErr.message})` : '')
  );
}

async function convertWordToPdf(inputPath, outputPdfPath) {
  if (!config.IS_WIN) {
    return convertViaLibreOffice(inputPath, outputPdfPath);
  }
  const inEsc = escapePsString(path.resolve(inputPath));
  const outEsc = escapePsString(path.resolve(outputPdfPath));
  const script = `
    $word = $null
    $doc = $null
    try {
      $word = New-Object -ComObject Word.Application
      $word.Visible = $false
      $word.DisplayAlerts = 0
      $doc = $word.Documents.Open('${inEsc}', $false, $true)
      $doc.ExportAsFixedFormat('${outEsc}', 17)
      'ok'
    } finally {
      if ($null -ne $doc) {
        try { $doc.Close($false) } catch {}
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) | Out-Null
      }
      if ($null -ne $word) {
        try { $word.Quit() } catch {}
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
      }
    }
  `;
  try {
    const result = await runPowerShell(script, 60000);
    if (result === 'ok' && fs.existsSync(outputPdfPath)) {
      return outputPdfPath;
    }
  } catch {}
  return convertViaLibreOffice(inputPath, outputPdfPath);
}

async function convertExcelToPdf(inputPath, outputPdfPath) {
  if (!config.IS_WIN) {
    return convertViaLibreOffice(inputPath, outputPdfPath);
  }
  const inEsc = escapePsString(path.resolve(inputPath));
  const outEsc = escapePsString(path.resolve(outputPdfPath));
  const script = `
    $excel = $null
    $wb = $null
    try {
      $excel = New-Object -ComObject Excel.Application
      $excel.Visible = $false
      $excel.DisplayAlerts = $false
      $wb = $excel.Workbooks.Open('${inEsc}', 0, $true)
      $wb.ExportAsFixedFormat(0, '${outEsc}')
      'ok'
    } finally {
      if ($null -ne $wb) {
        try { $wb.Close($false) } catch {}
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null
      }
      if ($null -ne $excel) {
        try { $excel.Quit() } catch {}
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
      }
    }
  `;
  try {
    const result = await runPowerShell(script, 60000);
    if (result === 'ok' && fs.existsSync(outputPdfPath)) {
      return outputPdfPath;
    }
  } catch {}
  return convertViaLibreOffice(inputPath, outputPdfPath);
}

function getNupGrid(multiplePage, isLandscape) {
  const grids = {
    '2in1': isLandscape ? [2, 1] : [1, 2],
    '4in1': [2, 2],
    '6in1': isLandscape ? [3, 2] : [2, 3],
    '9in1': [3, 3],
    '16in1': [4, 4]
  };
  return grids[multiplePage] || null;
}

async function applyPdfLayoutAndWatermark(sourcePdfPath, job, outPdfPath) {
  const nup = job.multiple_page && job.multiple_page !== 'normal' ? job.multiple_page : null;
  const watermarkText = String(job.watermark || '').trim().slice(0, 48);
  if (!nup && !watermarkText) {
    return sourcePdfPath;
  }

  const srcBytes = fs.readFileSync(sourcePdfPath);
  const srcDoc = await PDFDocument.load(srcBytes);
  const outDoc = await PDFDocument.create();

  const [baseW, baseH] = getPageDims(job.paper_size);
  const isLandscape = job.orientation === 'landscape';
  const sheetW = isLandscape ? baseH : baseW;
  const sheetH = isLandscape ? baseW : baseH;

  if (nup) {
    const [cols, rows] = getNupGrid(nup, isLandscape) || [1, 1];
    const perSheet = cols * rows;
    const srcPages = srcDoc.getPages();
    const margin = 16;
    const cellW = (sheetW - margin * 2) / cols;
    const cellH = (sheetH - margin * 2) / rows;
    const pad = 6;

    for (let start = 0; start < srcPages.length; start += perSheet) {
      const sheet = outDoc.addPage([sheetW, sheetH]);
      const slice = srcPages.slice(start, start + perSheet);

      for (let idx = 0; idx < slice.length; idx++) {
        const embedded = await outDoc.embedPage(slice[idx]);
        let col;
        let row;
        if (job.page_order === 'down_right') {
          col = Math.floor(idx / rows);
          row = idx % rows;
        } else {
          col = idx % cols;
          row = Math.floor(idx / cols);
        }

        const cellX = margin + col * cellW;
        const cellY = sheetH - margin - (row + 1) * cellH;
        const availW = cellW - pad * 2;
        const availH = cellH - pad * 2;
        const scale = Math.min(availW / embedded.width, availH / embedded.height);
        const drawW = embedded.width * scale;
        const drawH = embedded.height * scale;

        sheet.drawPage(embedded, {
          x: cellX + (cellW - drawW) / 2,
          y: cellY + (cellH - drawH) / 2,
          width: drawW,
          height: drawH
        });

        if (job.border_line && job.border_line !== 'none') {
          sheet.drawRectangle({
            x: cellX + 2,
            y: cellY + 2,
            width: cellW - 4,
            height: cellH - 4,
            borderColor: rgb(0.35, 0.35, 0.35),
            borderWidth: 0.7,
            borderDashArray: job.border_line === 'dashed' ? [4, 3] : undefined
          });
        }
      }
    }
  } else {
    const copied = await outDoc.copyPages(srcDoc, srcDoc.getPageIndices());
    copied.forEach((p) => outDoc.addPage(p));
  }

  if (watermarkText) {
    const font = await outDoc.embedFont(StandardFonts.HelveticaBold);
    for (const page of outDoc.getPages()) {
      const { width, height } = page.getSize();
      const fontSize = Math.min(48, Math.max(24, width / 10));
      const textWidth = font.widthOfTextAtSize(watermarkText, fontSize);
      page.drawText(watermarkText.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?'), {
        x: (width - textWidth * 0.7) / 2,
        y: height / 2 - fontSize / 2,
        size: fontSize,
        font,
        color: rgb(0.75, 0.75, 0.75),
        opacity: 0.35,
        rotate: degrees(35)
      });
    }
  }

  const outBytes = await outDoc.save();
  fs.writeFileSync(outPdfPath, outBytes);
  return outPdfPath;
}

async function preparePrintablePdf(job) {
  const inputPath = path.join(config.UPLOADS_DIR, job.stored_filename);
  if (!fs.existsSync(inputPath)) {
    throw new Error('Uploaded source file is missing');
  }

  const ext = job.file_ext.toLowerCase();
  const rawPdfPath = path.join(config.TEMP_PDF_DIR, `${job.id}-raw.pdf`);
  const finalPdfPath = path.join(config.TEMP_PDF_DIR, `${job.id}.pdf`);
  let basePdfPath = inputPath;

  try {
    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') {
      basePdfPath = await convertImageToPdf(inputPath, rawPdfPath, job.paper_size);
    } else if (ext === '.txt') {
      basePdfPath = await convertTextToPdf(inputPath, rawPdfPath, job.paper_size);
    } else if (ext === '.docx' || ext === '.doc') {
      basePdfPath = await convertWordToPdf(inputPath, rawPdfPath);
    } else if (ext === '.xlsx' || ext === '.xls') {
      basePdfPath = await convertExcelToPdf(inputPath, rawPdfPath);
    } else if (ext !== '.pdf') {
      throw new Error(`Unsupported file extension: ${ext}`);
    }

    const processed = await applyPdfLayoutAndWatermark(basePdfPath, job, finalPdfPath);
    if (processed !== basePdfPath && basePdfPath === rawPdfPath && fs.existsSync(rawPdfPath)) {
      try { fs.unlinkSync(rawPdfPath); } catch {}
    }
    return processed;
  } catch (err) {
    for (const p of [rawPdfPath, finalPdfPath]) {
      if (fs.existsSync(p)) {
        try { fs.unlinkSync(p); } catch {}
      }
    }
    throw err;
  }
}

module.exports = {
  preparePrintablePdf
};
