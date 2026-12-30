import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { randomBytes } from 'crypto';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  createBackup,
  listBackups,
  deleteBackup,
  downloadBackup,
  restoreBackup,
  uploadAndRestore,
  getBackupStats,
  cleanupOldBackups,
} from '../controllers/databaseBackup.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';

const router = Router();
// An uploaded dump holds password hashes. Multer has no option for the file mode, so the file is created here, readable
// by the service account only, before multer writes to it. Synchronously: a request that breaks off between the two
// steps would leave the file behind.
const storage = multer.diskStorage({
  destination: tmpdir(),
  filename: (_req, _file, cb) => {
    const name = randomBytes(16).toString('hex');
    try {
      writeFileSync(join(tmpdir(), name), '', { mode: 0o600, flag: 'wx' });
    } catch (err) {
      cb(err as Error, '');
      return;
    }
    cb(null, name);
  },
});
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } }); // 100 MB max

// Multer errors carry no HTTP status, so the global handler would answer 500.
// Limits and malformed multipart are the client's fault; disk errors (with a
// syscall, e.g. ENOSPC) stay 500.
const uploadBackup = (req: Request, res: Response, next: NextFunction) => {
  upload.single('backup')(req, res, (err: any) => {
    if (err instanceof multer.MulterError) (err as any).status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    else if (err && !err.syscall) err.status = 400;
    next(err);
  });
};

// All database backup routes require authentication; writes/restores require admin
// (uploading a crafted dump would let any user overwrite app_users and self-promote).
router.use(authenticate);

router.post('/create', requireAdmin, createBackup);
router.get('/list', requireAdmin, listBackups);
router.get('/:filename/download', requireAdmin, downloadBackup);
router.post('/:filename/restore', requireAdmin, restoreBackup);
router.post('/upload-restore', requireAdmin, uploadBackup, uploadAndRestore);
router.delete('/:filename', requireAdmin, deleteBackup);
router.get('/stats', requireAdmin, getBackupStats);
router.post('/cleanup', requireAdmin, cleanupOldBackups);

export default router;
