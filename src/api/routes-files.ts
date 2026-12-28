import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { pool, withTx } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { saveUpload } from '../lib/file-store.js';
import { enqueue } from '../lib/outbox.js';
import { requireRole } from './auth.js';

export const fileRoutes = Router();
const COLUMNS = 'id, kind, filename, size_bytes, status, row_count, error, uploaded_by, created_at, parsed_at';

fileRoutes.post('/files', requireRole('analyst', 'admin'), async (req, res) => {
  const q = z.object({
    kind: z.enum(['ledger', 'statement']),
    filename: z.string().min(1).max(200).default('upload.csv'),
  }).parse(req.query);
  if (!req.is(['text/csv', 'application/octet-stream'])) {
    throw new AppError(415, 'UNSUPPORTED_TYPE', 'Send the CSV as the request body with Content-Type: text/csv');
  }
  const { sha256, size } = await saveUpload(req);

  const { file, created } = await withTx(async (db) => {
    // The unique hash decides the winner when two identical uploads arrive together.
    const inserted = await db.query(
      `INSERT INTO files (kind, sha256, filename, size_bytes, uploaded_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (sha256) DO NOTHING RETURNING ${COLUMNS}`,
      [q.kind, sha256, q.filename, size, req.user!.id],
    );
    if (inserted.rows[0]) {
      const id = inserted.rows[0].id as string;
      await enqueue(db, 'ingest', [{ fileId: id }]);
      await audit(db, { actorId: req.user!.id, action: 'FILE_UPLOADED', entity: 'file', entityId: id, details: { kind: q.kind, sha256 } });
      return { file: inserted.rows[0], created: true };
    }
    const existing = await db.query(`SELECT ${COLUMNS} FROM files WHERE sha256 = $1`, [sha256]);
    return { file: existing.rows[0], created: false };
  });
  if (file.kind !== q.kind) {
    throw new AppError(409, 'KIND_MISMATCH', `This file was already uploaded as a ${file.kind}`);
  }
  res.status(created ? 202 : 200).json({ ...file, duplicate: !created });
});

fileRoutes.get('/files', async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM files ORDER BY created_at DESC LIMIT 100`);
  res.json({ items: rows });
});

fileRoutes.get('/files/:id', async (req, res) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM files WHERE id = $1`, [z.uuid().parse(req.params.id)]);
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'No such file');
  res.json(rows[0]);
});
