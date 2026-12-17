import fs from 'fs';

import { validationResult } from 'express-validator';

import exportService from '../../services/exportService.js';

const LARGE_EXPORT_LIMIT_BYTES = 10 * 1024 * 1024;
const VALID_EXPORT_FORMATS = ['csv', 'xlsx'];
const VALID_ESCROW_STATUSES = ['Active', 'Completed', 'Disputed', 'Cancelled'];
const STELLAR_ADDRESS_REGEX = /^G[A-Z2-7]{55}$/;
const VALID_IMPORT_MODES = ['merge', 'replace'];
const MAX_PAGE_LIMIT = 100;
const MAX_EXPORT_RANGE_DAYS = 366;

/**
 * Structured failure telemetry for ledger-facing export operations.
 * Emits a structured log line and increments a metric counter so that
 * rejection, retry, and dependency failures are observable.
 */
const recordExportTelemetry = (event, context = {}, error) => {
  const payload = {
    event,
    requestId: context.requestId ?? null,
    tenantId: context.tenantId ?? null,
    address: context.address ?? null,
    route: context.route ?? null,
    ...(error ? { error: error.message ?? String(error) } : {}),
  };

  if (typeof exportService.recordMetric === 'function') {
    try {
      exportService.recordMetric(`export.${event}`, 1, payload);
    } catch (metricError) {
      console.error('Export telemetry metric error:', metricError);
    }
  }

  if (event.endsWith('_failure')) {
    console.error('Export telemetry:', payload);
  } else {
    console.warn('Export telemetry:', payload);
  }
};

const isValidStellarAddress = (address) =>
  typeof address === 'string' && STELLAR_ADDRESS_REGEX.test(address);

const parsePositiveInt = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return parsed;
};

const parseDateBound = (value) => {
  if (value === undefined || value === null || value === '') return { valid: true, date: null };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { valid: false, date: null };
  return { valid: true, date };
};

/**
 * Wraps an exportService call with retry + failure telemetry.
 * Retries transient dependency failures, records retry/rejection/failure
 * telemetry, and rethrows so callers surface a 500 instead of silent data loss.
 */
const callExportService = async (operation, context, fn, { retries = 1 } = {}) => {
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      return await fn();
    } catch (error) {
      const isTransient = error?.transient === true || error?.retryable === true;
      if (isTransient && attempt < retries) {
        attempt += 1;
        recordExportTelemetry('retry', { ...context, operation, attempt }, error);
        continue;
      }
      recordExportTelemetry('dependency_failure', { ...context, operation }, error);
      throw error;
    }
  }
};

const requestContext = (req, route) => ({
  requestId: req.id ?? req.requestId ?? req.headers?.['x-request-id'] ?? null,
  tenantId: req.tenant?.id ?? null,
  route,
});
=======

/**
 * Export Controller
 * Handles data export/import endpoints for user data portability
 */

/**
 * Export all user data
 * @route GET /api/users/:address/export
 */
const exportUserData = async (req, res) => {
  const context = requestContext(req, 'exportUserData');
  try {
    const { address } = req.params;

    // Validate address format (Stellar addresses start with G)
    if (!isValidStellarAddress(address)) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid Stellar address format',
      });
    }

    if (req.user?.address !== address && !req.isAdmin) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(403).json({ error: 'Forbidden' });
    }

    const tenantId = req.tenant?.id;
    const data = await callExportService('exportUserData', { ...context, address }, () =>
      exportService.exportUserData(address, { tenantId }),
    );
    if (!data) {
      recordExportTelemetry('dependency_failure', { ...context, address }, new Error('Empty export payload'));
      return res.status(500).json({ error: 'Failed to export user data' });
    }
    const fileContent = exportService.generateExportFile(data);

    if (req.isAdmin) {
      await callExportService('logAdminExport', { ...context, address }, () =>
        exportService.logAdminExport(address, {
          tenantId,
          performedBy: req.adminId ?? req.user?.address ?? 'admin',
        }),
      );
    }

    if (Buffer.byteLength(fileContent, 'utf8') > LARGE_EXPORT_LIMIT_BYTES) {
      const queued = await callExportService('queueLargeExport', { ...context, address }, () =>
        exportService.queueLargeExport(address, {
          tenantId,
          requestedBy: req.user?.address,
        }),
      );
      return res.status(202).json({
        status: 'queued',
        message: 'Export is larger than 10MB and will be delivered by email.',
        jobId: queued.jobId,
      });
    }

    res.json(data);
  } catch (error) {
    console.error('Export error:', error);
    res.status(500).json({
      error: 'Failed to export user data',
    });
  }
};

/**
 * Import user data
 * @route POST /api/users/:address/import
 */
const importUserData = async (req, res) => {
  const context = requestContext(req, 'importUserData');
  try {
    const { address } = req.params;
    const { data, mode = 'merge' } = req.body ?? {};

    // Validate address format
    if (!isValidStellarAddress(address)) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid Stellar address format',
      });
    }

    if (req.user?.address !== address) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Validate import data
    if (!data) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Missing data to import',
      });
    }

    if (!VALID_IMPORT_MODES.includes(mode)) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid import mode',
        details: [{ field: 'mode', message: `Must be one of: ${VALID_IMPORT_MODES.join(', ')}` }],
      });
    }

    // Validate the data structure
    const validation = exportService.validateImportData(data);
    if (!validation.isValid) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid data format',
        details: validation.errors,
      });
    }

    // Merge import data
    const results = await callExportService('mergeImportData', { ...context, address }, () =>
      exportService.mergeImportData(address, data, mode),
    );

    res.json({
      success: true,
      results,
    });
  } catch (error) {
    console.error('Import error:', error);
    res.status(500).json({
      error: 'Failed to import user data',
    });
  }
};

/**
 * Download export as file
 * @route GET /api/users/:address/export/file
 */
const downloadExportFile = async (req, res) => {
  const context = requestContext(req, 'downloadExportFile');
  try {
    const { address } = req.params;

    // Validate address format
    if (!isValidStellarAddress(address)) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid Stellar address format',
      });
    }

    if (req.user?.address !== address && !req.isAdmin) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(403).json({ error: 'Forbidden' });
    }

    const tenantId = req.tenant?.id;
    const data = await callExportService('exportUserData', { ...context, address }, () =>
      exportService.exportUserData(address, { tenantId }),
    );
    if (!data) {
      recordExportTelemetry('dependency_failure', { ...context, address }, new Error('Empty export payload'));
      return res.status(500).json({ error: 'Failed to generate export file' });
    }
    const fileContent = exportService.generateExportFile(data);

    if (req.isAdmin) {
      await callExportService('logAdminExport', { ...context, address }, () =>
        exportService.logAdminExport(address, {
          tenantId,
          performedBy: req.adminId ?? req.user?.address ?? 'admin',
        }),
      );
    }

    if (Buffer.byteLength(fileContent, 'utf8') > LARGE_EXPORT_LIMIT_BYTES) {
      const queued = await callExportService('queueLargeExport', { ...context, address }, () =>
        exportService.queueLargeExport(address, {
          tenantId,
          requestedBy: req.user?.address,
        }),
      );
      return res.status(202).json({
        status: 'queued',
        message: 'Export is larger than 10MB and will be delivered by email.',
        jobId: queued.jobId,
      });
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="stellar-trust-export-${address}.json"`,
    );
    res.send(fileContent);
  } catch (error) {
    console.error('Download export error:', error);
    res.status(500).json({
      error: 'Failed to generate export file',
    });
  }
};

/**
 * Pseudonymize user data
 * @route DELETE /api/users/:address/data
 */
const deleteUserData = async (req, res) => {
  const context = requestContext(req, 'deleteUserData');
  try {
    const { address } = req.params;

    if (!isValidStellarAddress(address)) {
      recordExportTelemetry('rejection', { ...context, address });
      return res.status(400).json({
        error: 'Invalid Stellar address format',
      });
    }

    const result = await callExportService('pseudonymizeUserData', { ...context, address }, () =>
      exportService.pseudonymizeUserData(address, {
        tenantId: req.tenant?.id,
        performedBy: req.adminId ?? 'admin',
      }),
    );

    res.json({ success: true, ...result });
  } catch (error) {
    console.error('GDPR deletion error:', error);
    res.status(500).json({
      error: 'Failed to pseudonymize user data',
    });
  }
};

/**
 * Create an async escrow-history export job.
 * @route POST /api/v1/escrows/export
 */
const createEscrowExport = async (req, res) => {
  const context = requestContext(req, 'createEscrowExport');
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    recordExportTelemetry('rejection', context);
    return res.status(400).json({ error: 'Invalid export request', details: errors.array() });
  }

  try {
    const { format, dateFrom, dateTo, status, limit, offset } = req.body ?? {};

    const details = [];

    if (!format || !VALID_EXPORT_FORMATS.includes(format)) {
      details.push({
        field: 'format',
        message: `Must be one of: ${VALID_EXPORT_FORMATS.join(', ')}`,
      });
    }

    if (status !== undefined && status !== null && status !== '' && !VALID_ESCROW_STATUSES.includes(status)) {
      details.push({
        field: 'status',
        message: `Must be one of: ${VALID_ESCROW_STATUSES.join(', ')}`,
      });
    }

    const from = parseDateBound(dateFrom);
    const to = parseDateBound(dateTo);
    if (!from.valid) details.push({ field: 'dateFrom', message: 'Invalid date' });
    if (!to.valid) details.push({ field: 'dateTo', message: 'Invalid date' });
    if (from.valid && to.valid && from.date && to.date) {
      if (from.date > to.date) {
        details.push({ field: 'dateFrom', message: 'dateFrom must be before dateTo' });
      } else {
        const rangeDays = (to.date.getTime() - from.date.getTime()) / (1000 * 60 * 60 * 24);
        if (rangeDays > MAX_EXPORT_RANGE_DAYS) {
          details.push({
            field: 'dateTo',
            message: `Date range must not exceed ${MAX_EXPORT_RANGE_DAYS} days`,
          });
        }
      }
    }

    const parsedLimit = parsePositiveInt(limit, undefined);
    if (parsedLimit === null || (parsedLimit !== undefined && parsedLimit > MAX_PAGE_LIMIT)) {
      details.push({ field: 'limit', message: `Must be an integer between 1 and ${MAX_PAGE_LIMIT}` });
    }
    const parsedOffset = parsePositiveInt(offset, undefined);
    if (offset !== undefined && offset !== null && offset !== '' && (parsedOffset === null || Number(offset) < 0)) {
      details.push({ field: 'offset', message: 'Must be a non-negative integer' });
    }

    if (details.length > 0) {
      recordExportTelemetry('rejection', context);
      return res.status(400).json({ error: 'Invalid export request', details });
    }

    const { jobId, estimatedSeconds } = await callExportService('createExportJob', context, () =>
      exportService.createExportJob({
        format,
        dateFrom,
        dateTo,
        status,
        limit: parsedLimit,
        offset: offset === undefined || offset === null || offset === '' ? undefined : Number(offset),
        tenantId: req.tenant?.id,
        requestedBy: req.user?.address,
      }),
    );

    return res.status(202).json({ jobId, estimatedSeconds });
  } catch (error) {
    console.error('Create escrow export error:', error);
    return res.status(500).json({ error: 'Failed to queue export job' });
  }
};

/**
 * Poll an escrow export job's status.
 * @route GET /api/v1/escrows/export/:jobId/status
 */
const getEscrowExportStatus = async (req, res) => {
  const context = requestContext(req, 'getEscrowExportStatus');
  try {
    const { jobId } = req.params;

    if (!jobId || typeof jobId !== 'string' || jobId.trim().length === 0) {
      recordExportTelemetry('rejection', context);
      return res.status(400).json({ error: 'Invalid export job id' });
    }

    const job = await callExportService('getJobStatus', context, () =>
      exportService.getJobStatus(jobId),
    );

    if (!job) {
      return res.status(404).json({ error: 'Export job not found or expired' });
    }

    return res.json({
      status: job.status,
      progress: job.progress ?? 0,
      ...(job.downloadUrl ? { downloadUrl: job.downloadUrl } : {}),
      ...(job.error ? { error: job.error } : {}),
    });
  } catch (error) {
    console.error('Get escrow export status error:', error);
    return res.status(500).json({ error: 'Failed to fetch export status' });
  }
};

/**
 * Download a completed export via a locally-signed, short-lived URL.
 * Auth is provided by the HMAC signature + expiry, so this route is public.
 * @route GET /api/v1/escrows/export/:jobId/download
 */
const downloadEscrowExport = async (req, res) => {
  const context = requestContext(req, 'downloadEscrowExport');
  try {
    const { jobId } = req.params;
    const { expires, signature } = req.query;

    if (!jobId || typeof jobId !== 'string' || jobId.trim().length === 0) {
      recordExportTelemetry('rejection', context);
      return res.status(400).json({ error: 'Invalid export job id' });
    }

    if (!expires || !signature) {
      recordExportTelemetry('rejection', context);
      return res.status(400).json({ error: 'Missing download signature or expiry' });
    }

    const check = exportService.verifyDownloadSignature(jobId, expires, signature);
    if (!check.valid) {
      recordExportTelemetry('rejection', context);
      const code = check.reason === 'expired' ? 410 : 403;
      return res.status(code).json({ error: `Download link ${check.reason}` });
    }

    const job = await callExportService('getJobStatus', context, () =>
      exportService.getJobStatus(jobId),
    );
    if (!job || job.status !== 'done' || !job.filePath) {
      return res.status(404).json({ error: 'Export not available' });
    }

    if (!fs.existsSync(job.filePath)) {
      return res.status(404).json({ error: 'Export file no longer available' });
    }

    res.setHeader('Content-Type', exportService.contentTypeFor(job.format));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${job.filename || `escrow-export-${jobId}.${job.format}`}"`,
    );

    const stream = fs.createReadStream(job.filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Failed to stream export file' });
    });
    stream.pipe(res);
  } catch (error) {
    console.error('Download escrow export error:', error);
    return res.status(500).json({ error: 'Failed to download export' });
  }
};

export {
  VALID_EXPORT_FORMATS,
  VALID_ESCROW_STATUSES,
  VALID_IMPORT_MODES,
  isValidStellarAddress,
  recordExportTelemetry,
  callExportService,
};

export default {
  exportUserData,
  importUserData,
  downloadExportFile,
  deleteUserData,
  createEscrowExport,
  getEscrowExportStatus,
  downloadEscrowExport,
};
