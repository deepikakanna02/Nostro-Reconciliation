import { Router } from 'express';
import { z } from 'zod';
import { CURRENCIES } from '../domain/money.js';
import { audit } from '../lib/audit.js';
import { pool, withTx } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { requireRole } from './auth.js';

export const accountRoutes = Router();

accountRoutes.get('/accounts', async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT id, code, bank, currency, fee_tolerance_minor, date_tolerance_days FROM accounts ORDER BY code',
  );
  res.json({ items: rows });
});

accountRoutes.post('/accounts', requireRole('admin'), async (req, res) => {
  const body = z.object({
    code: z.string().regex(/^[A-Z0-9-]{3,40}$/),
    bank: z.string().min(1).max(100),
    currency: z.enum(CURRENCIES as [string, ...string[]]),
    feeToleranceMinor: z.number().int().min(0),
    dateToleranceDays: z.number().int().min(0).max(10).default(2),
  }).parse(req.body);
  const account = await withTx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO accounts (code, bank, currency, fee_tolerance_minor, date_tolerance_days) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (code) DO NOTHING RETURNING *`,
      [body.code, body.bank, body.currency, body.feeToleranceMinor, body.dateToleranceDays],
    );
    if (!rows[0]) throw new AppError(409, 'CODE_TAKEN', 'An account with this code exists');
    await audit(db, { actorId: req.user!.id, action: 'ACCOUNT_CREATED', entity: 'account', entityId: rows[0].id, details: body });
    return rows[0];
  });
  res.status(201).json(account);
});
