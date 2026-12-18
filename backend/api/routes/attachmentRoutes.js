/**
 * Attachment Routes
 *
 * @module routes/attachmentRoutes
 */

import express from 'express';
import multer from 'multer';
import attachmentController, {
  MAX_ATTACHMENT_SIZE_BYTES,
  ALLOWED_MIME_TYPES,
} from '../controllers/attachmentController.js';
import requireUser from '../middleware/requireUser.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('attachmentRoutes');
const router = express.Router();

/**
 * Identifiers (attachment id, entity id) must be short, URL-safe tokens. `entityId` is
 * interpolated into the storage key, so anything else (slashes, dots, spaces) is rejected.
 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Request validation for attachment identifiers in params and in the upload body. */
function validateIds(req, res, next) {
  const candidates = { id: req.params?.id, entityId: req.params?.entityId ?? req.body?.entityId };
  for (const [field, value] of Object.entries(candidates)) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || !ID_RE.test(value)) {
      log.warn({
        message: 'attachment_request_rejected',
        reason: 'invalid_identifier',
        field,
        method: req.method,
        route: `${req.baseUrl}${req.route?.path ?? req.path}`,
        requestId: req.requestId ?? req.correlationId ?? req.id ?? null,
      });
      return res
        .status(400)
        .json({ error: `${field} must be 1-64 characters of letters, digits, '_' or '-'.` });
    }
  }
  return next();
}

/**
 * Failure telemetry: 4xx/5xx responses and aborted connections are logged with the route
 * pattern, request id and the acting address header (never file contents).
 */
function failureTelemetry(req, res, next) {
  const context = () => ({
    method: req.method,
    route: `${req.baseUrl}${req.route?.path ?? '(unmatched)'}`,
    requestId: req.requestId ?? req.correlationId ?? req.id ?? null,
    actor: req.headers['x-user-address'] ?? null,
  });
  res.on('finish', () => {
    if (res.statusCode >= 500) {
      log.error({ message: 'attachment_request_failed', statusCode: res.statusCode, ...context() });
    } else if (res.statusCode >= 400) {
      log.warn({ message: 'attachment_request_rejected', statusCode: res.statusCode, ...context() });
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) log.warn({ message: 'attachment_request_aborted', ...context() });
  });
  next();
}

router.use(failureTelemetry);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_SIZE_BYTES },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
    cb(null, true);
  },
});

/** Wraps multer so upload errors return the appropriate status: 413 for oversized
 * files, 422 for a disallowed MIME type, 400 for anything else multer rejects. */
function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res
          .status(413)
          .json({ error: `File size exceeds ${MAX_ATTACHMENT_SIZE_BYTES / (1024 * 1024)}MB limit` });
      }
      return res.status(400).json({ error: err.message });
    }
    return res.status(422).json({ error: err.message });
  });
}

/**
 * @route  POST /api/attachments
 * @desc   Multipart upload; max 25 MB; allowed types: PDF, JPEG, PNG, MP4, ZIP, DOCX
 * @header x-user-address
 * @body   file, entityType, entityId
 */
router.post(
  '/attachments',
  requireUser,
  handleUpload,
  validateIds,
  attachmentController.uploadAttachment,
);

/**
 * @route  GET /api/attachments/:id/download
 * @desc   Returns a signed S3 URL valid for 15 minutes
 */
router.get(
  '/attachments/:id/download',
  requireUser,
  validateIds,
  attachmentController.getDownloadUrl,
);

/**
 * @route  DELETE /api/attachments/:id
 * @desc   Soft-delete; only the uploader or an admin may delete
 */
router.delete('/attachments/:id', requireUser, validateIds, attachmentController.deleteAttachment);

/**
 * @route  GET /api/:entityType/:entityId/attachments
 * @desc   List all active attachments for a given entity
 * @param  entityType - escrow | milestone | dispute | note
 */
router.get('/:entityType/:entityId/attachments', validateIds, attachmentController.listAttachments);

export default router;
