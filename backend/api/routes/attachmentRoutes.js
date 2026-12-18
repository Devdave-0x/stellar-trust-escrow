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

const router = express.Router();

export const DEFAULT_ATTACHMENT_PAGE_SIZE = 25;
export const MAX_ATTACHMENT_PAGE_SIZE = 100;
export const MAX_ATTACHMENT_PAGE = 10_000;

function parseBoundedPageValue(value, fallback, maximum) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : null;
}

/**
 * Bound attachment listing work before it reaches Prisma.  This avoids an
 * unbounded response or an arbitrarily large `skip` value being used against
 * the object metadata table.
 */
export function attachmentListPagination(req, res, next) {
  const page = parseBoundedPageValue(req.query?.page, 1, MAX_ATTACHMENT_PAGE);
  const limit = parseBoundedPageValue(
    req.query?.limit,
    DEFAULT_ATTACHMENT_PAGE_SIZE,
    MAX_ATTACHMENT_PAGE_SIZE,
  );
  if (page === null || limit === null) {
    return res.status(400).json({
      error: `page must be 1-${MAX_ATTACHMENT_PAGE} and limit must be 1-${MAX_ATTACHMENT_PAGE_SIZE}.`,
    });
  }
  req.attachmentPagination = { page, limit };
  return next();
}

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
router.post('/attachments', requireUser, handleUpload, attachmentController.uploadAttachment);

/**
 * @route  GET /api/attachments/:id/download
 * @desc   Returns a signed S3 URL valid for 15 minutes
 */
router.get('/attachments/:id/download', requireUser, attachmentController.getDownloadUrl);

/**
 * @route  DELETE /api/attachments/:id
 * @desc   Soft-delete; only the uploader or an admin may delete
 */
router.delete('/attachments/:id', requireUser, attachmentController.deleteAttachment);

/**
 * @route  GET /api/:entityType/:entityId/attachments
 * @desc   List active attachments for a given entity with bounded pagination
 * @param  entityType - escrow | milestone | dispute | note
 * @query  page (1-10000, default 1), limit (1-100, default 25)
 */
router.get(
  '/:entityType/:entityId/attachments',
  attachmentListPagination,
  attachmentController.listAttachments,
);

export default router;
