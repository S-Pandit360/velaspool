const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const { db, getSetting, logAudit } = require('./db');
const { getPrinterStatus, getPrintJobs } = require('./spooler');
const { preparePrintablePdf } = require('./converter');

const execFileAsync = promisify(execFile);
let printPdfWindows = null;
if (config.IS_WIN) {
  printPdfWindows = require('pdf-to-printer').print;
}

let isProcessing = false;
let workerTimer = null;
let cleanupTimer = null;

function deleteJobFiles(job) {
  const deleted = [];
  const uploadPath = job.stored_filename
    ? path.join(config.UPLOADS_DIR, job.stored_filename)
    : null;
  const tempPath = job.temp_pdf_path || null;
  const rawTempPath = path.join(config.TEMP_PDF_DIR, `${job.id}-raw.pdf`);
  const finalTempPath = path.join(config.TEMP_PDF_DIR, `${job.id}.pdf`);

  for (const filePath of new Set([uploadPath, tempPath, rawTempPath, finalTempPath])) {
    if (filePath && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
        deleted.push(path.basename(filePath));
      } catch (err) {
        console.error(`Failed to delete file ${filePath}:`, err.message);
      }
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    'UPDATE print_jobs SET files_deleted = 1, deleted_at = ?, updated_at = ? WHERE id = ?'
  ).run(now, now, job.id);

  if (deleted.length > 0) {
    logAudit('files_deleted', 'system', job.id, `Auto-deleted: ${deleted.join(', ')}`);
  }
}

function updateJobStatus(jobId, status, extra = {}) {
  const now = new Date().toISOString();
  const fields = ['status = ?', 'updated_at = ?'];
  const values = [status, now];

  for (const [col, val] of Object.entries(extra)) {
    fields.push(`${col} = ?`);
    values.push(val);
  }
  values.push(jobId);

  db.prepare(`UPDATE print_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

function parseSpoolerError(jobStatusStr) {
  if (!jobStatusStr) return null;
  const badFlags = ['Error', 'Offline', 'PaperOut', 'Blocked', 'UserIntervention'];
  const matched = badFlags.filter((flag) => jobStatusStr.includes(flag));
  return matched.length > 0 ? matched.join(', ') : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function trackSpoolerUntilDone(jobId, printerName, baselineIds, printPromise) {
  let trackedSpoolerId = null;
  let printFinished = false;
  let printError = null;

  printPromise
    .then(() => { printFinished = true; })
    .catch((err) => {
      printError = err;
      printFinished = true;
    });

  const maxWaitMs = 5 * 60 * 1000;
  const startedAt = Date.now();
  let errorTicks = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    if (printError) throw printError;

    const activeSpoolJobs = await getPrintJobs(printerName);

    if (trackedSpoolerId === null) {
      const newlyAppeared = activeSpoolJobs.find((j) => !baselineIds.has(j.id));
      if (newlyAppeared) {
        trackedSpoolerId = newlyAppeared.id;
        updateJobStatus(jobId, 'spooling', {
          spooler_job_id: trackedSpoolerId,
          spooler_status: newlyAppeared.jobStatus || 'Spooling',
          status_detail: `Spooling job #${trackedSpoolerId} on ${printerName}`
        });
      } else if (printFinished) {
        return { spoolerJobId: null, spoolerStatus: 'Completed' };
      }
    } else {
      const current = activeSpoolJobs.find((j) => j.id === trackedSpoolerId);
      if (!current) {
        if (printFinished) {
          return { spoolerJobId: trackedSpoolerId, spoolerStatus: 'Completed' };
        }
      } else {
        updateJobStatus(jobId, 'spooling', {
          spooler_status: current.jobStatus,
          status_detail: `Spooler #${trackedSpoolerId}: ${current.jobStatus} (${current.pagesPrinted}/${current.totalPages || '?'} pages)`
        });

        const errFlag = parseSpoolerError(current.jobStatus);
        if (errFlag) {
          errorTicks += 1;
          if (errorTicks >= 10) {
            throw new Error(`Windows Print Spooler reported: ${errFlag}`);
          }
        } else {
          errorTicks = 0;
        }
      }
    }

    await sleep(1000);
  }

  throw new Error('Timed out waiting for Windows Print Spooler to finish');
}

async function executeJob(job) {
  const printerName = job.printer_name;
  const printerState = await getPrinterStatus(printerName);

  if (!printerState.found) {
    updateJobStatus(job.id, 'failed', {
      printer_name: printerName,
      status_detail: `Printer "${printerName}" was not found on this PC`
    });
    logAudit('job_failed', 'system', job.id, `Printer not found: ${printerName}`);
    return;
  }

  if (!printerState.online) {
    updateJobStatus(job.id, 'queued', {
      printer_name: printerName,
      status_detail: `Waiting: printer "${printerName}" is ${printerState.status}${printerState.workOffline ? ' (Offline)' : ''}`
    });
    return;
  }

  let pdfPath = null;
  try {
    updateJobStatus(job.id, 'converting', {
      printer_name: printerName,
      status_detail: 'Preparing document for printing...'
    });

    pdfPath = await preparePrintablePdf(job);
    const isConvertedTemp = path.dirname(pdfPath) === path.resolve(config.TEMP_PDF_DIR);
    if (isConvertedTemp) {
      db.prepare('UPDATE print_jobs SET temp_pdf_path = ? WHERE id = ?').run(pdfPath, job.id);
      job.temp_pdf_path = pdfPath;
    }

    updateJobStatus(job.id, 'printing', {
      printer_name: printerName,
      status_detail: `Sending to Windows Print Spooler (${printerName})...`
    });

    const baselineJobs = await getPrintJobs(printerName);
    const baselineIds = new Set(baselineJobs.map((j) => j.id));

    const effectiveColorMode = printerState.supportsColor ? job.color_mode : 'bw';
    const effectiveDuplex = printerState.supportsDuplex ? job.duplex : 'none';

    let result;
    if (config.IS_WIN) {
      const duplexMap = {
        none: 'simplex',
        long_edge: 'duplexlong',
        short_edge: 'duplexshort'
      };
      const printOptions = {
        printer: printerName,
        copies: Math.max(1, Number(job.copies) || 1),
        monochrome: effectiveColorMode !== 'color',
        paperSize: job.paper_size || 'A4',
        orientation: job.orientation === 'landscape' ? 'landscape' : 'portrait',
        side: duplexMap[effectiveDuplex] || 'simplex',
        scale: ['fit', 'shrink', 'noscale'].includes(job.scaling) ? job.scaling : 'fit',
        silent: true
      };
      if (config.SUMATRA_PDF_PATH) {
        printOptions.sumatraPdfPath = config.SUMATRA_PDF_PATH;
      }
      if (job.paper_source && job.paper_source !== 'Auto Select') {
        printOptions.bin = job.paper_source;
      }
      if (job.page_range && job.page_range.toLowerCase() !== 'all') {
        printOptions.pages = job.page_range;
      }

      const printPromise = printPdfWindows(pdfPath, printOptions);
      result = await trackSpoolerUntilDone(job.id, printerName, baselineIds, printPromise);
    } else {
      const cupsDuplexMap = {
        none: 'one-sided',
        long_edge: 'two-sided-long-edge',
        short_edge: 'two-sided-short-edge'
      };
      const lpArgs = [
        '-d', printerName,
        '-n', String(Math.max(1, Number(job.copies) || 1)),
        '-o', `media=${job.paper_size || 'A4'}`,
        '-o', `sides=${cupsDuplexMap[effectiveDuplex] || 'one-sided'}`
      ];
      if (job.orientation === 'landscape') lpArgs.push('-o', 'landscape');
      if (job.scaling === 'fit' || job.scaling === 'shrink') lpArgs.push('-o', 'fit-to-page');
      if (effectiveColorMode !== 'color') lpArgs.push('-o', 'ColorModel=Gray');
      if (job.page_range && job.page_range.toLowerCase() !== 'all') lpArgs.push('-P', job.page_range);
      lpArgs.push(pdfPath);

      const lpPromise = execFileAsync('lp', lpArgs, { timeout: 30000 }).then(({ stdout }) => stdout);
      result = await trackSpoolerUntilDone(job.id, printerName, baselineIds, lpPromise);
    }

    const printedAt = new Date().toISOString();
    updateJobStatus(job.id, 'completed', {
      spooler_job_id: result.spoolerJobId,
      spooler_status: result.spoolerStatus,
      printed_at: printedAt,
      status_detail: 'Printed successfully & uploaded files auto-deleted'
    });
    logAudit('job_completed', 'system', job.id, `Printed on ${printerName}`);

    // Always auto-delete uploaded and converted files as soon as printing finishes
    deleteJobFiles(job);
  } catch (err) {
    updateJobStatus(job.id, 'failed', {
      status_detail: err.message || 'Printing failed'
    });
    logAudit('job_failed', 'system', job.id, err.message);
  }
}

async function processNextJob() {
  if (isProcessing) return;
  if (getSetting('emergency_stop', 'false') === 'true') return;

  isProcessing = true;
  try {
    const nextJob = db.prepare(`
      SELECT * FROM print_jobs
      WHERE direction = 'incoming' AND status = 'queued'
      ORDER BY created_at ASC
      LIMIT 1
    `).get();

    if (nextJob) {
      await executeJob(nextJob);
    }
  } catch (err) {
    console.error('Print worker error:', err);
  } finally {
    isProcessing = false;
  }
}

function cleanupExpiredAndOrphanedJobs() {
  const now = new Date().toISOString();
  const expiredJobs = db.prepare(`
    SELECT * FROM print_jobs
    WHERE direction = 'incoming'
      AND status IN ('queued', 'failed')
      AND expires_at < ?
  `).all(now);

  for (const job of expiredJobs) {
    if (job.status !== 'failed') {
      updateJobStatus(job.id, 'expired', {
        status_detail: 'Job expired before printing and temporary files were removed'
      });
      logAudit('job_expired', 'system', job.id, 'Expired after retention period');
    }
    if (!job.files_deleted) {
      deleteJobFiles(job);
    }
  }

  const uncleanedTerminal = db.prepare(`
    SELECT * FROM print_jobs
    WHERE direction = 'incoming'
      AND status IN ('rejected', 'completed')
      AND files_deleted = 0
  `).all();

  for (const job of uncleanedTerminal) {
    deleteJobFiles(job);
  }

  // Sweep orphaned upload files not tied to any active job
  try {
    const activeRows = db.prepare(`
      SELECT stored_filename FROM print_jobs
      WHERE direction = 'incoming' AND status IN ('queued', 'converting', 'printing', 'spooling', 'failed')
    `).all();
    const activeFiles = new Set(activeRows.map((r) => r.stored_filename).filter(Boolean));
    for (const entry of fs.readdirSync(config.UPLOADS_DIR)) {
      if (!activeFiles.has(entry)) {
        const full = path.join(config.UPLOADS_DIR, entry);
        try { fs.unlinkSync(full); } catch {}
      }
    }
  } catch {
    // Ignore sweep errors
  }
}

function startWorker() {
  db.prepare(`
    UPDATE print_jobs
    SET status = 'failed', status_detail = 'Interrupted by VelaSpool restart', updated_at = ?
    WHERE direction = 'incoming' AND status IN ('converting', 'printing', 'spooling')
  `).run(new Date().toISOString());

  if (!workerTimer) {
    workerTimer = setInterval(() => {
      processNextJob();
    }, 2000);
  }

  const cleanupMs = Math.max(15, config.CLEANUP_INTERVAL_SECONDS) * 1000;
  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      cleanupExpiredAndOrphanedJobs();
    }, cleanupMs);
  }

  cleanupExpiredAndOrphanedJobs();
  processNextJob();
}

function triggerQueue() {
  setImmediate(() => processNextJob());
}

module.exports = {
  startWorker,
  triggerQueue,
  deleteJobFiles,
  cleanupExpiredAndOrphanedJobs
};
