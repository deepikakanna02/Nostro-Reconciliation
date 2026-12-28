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
    'SELECT id, code, bank, currency, fee_tolerance_minor, date_tolerance_days, high_value_minor FROM accounts ORDER BY code',
  );
  res.json({ items: rows });
});

accountRoutes.post('/accounts', requireRole('admin'), async (req, res) => {
  const body = z.object({
    code: z.string().regex(/^[A-Z0-9-]{3,40}$/),
    bank: z.string().min(1).max(100),
    currency: z.enum(CURRENCIES as [string, ...string[]]),
    feeToleranceMinor: z.number().int().min(0),
    highValueMinor: z.number().int().min(1),
    dateToleranceDays: z.number().int().min(0).max(10).default(2),
  }).parse(req.body);
  const account = await withTx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO accounts (code, bank, currency, fee_tolerance_minor, date_tolerance_days, high_value_minor) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (code) DO NOTHING RETURNING *`,
      [body.code, body.bank, body.currency, body.feeToleranceMinor, body.dateToleranceDays, body.highValueMinor],
    );
    if (!rows[0]) throw new AppError(409, 'CODE_TAKEN', 'An account with this code exists');
    await audit(db, { actorId: req.user!.id, action: 'ACCOUNT_CREATED', entity: 'account', entityId: rows[0].id, details: body });
    return rows[0];
  });
  res.status(201).json(account);
});

/**
 * The control a bank cares about most: does the difference between the two balances equal the open breaks?
 * Anything unexplained means the reconciliation itself is wrong.
 */
accountRoutes.get('/accounts/:id/proof', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { rows } = await pool.query(
    `SELECT a.id, a.code, a.currency, l.total AS ledger_minor, s.total AS statement_minor, s.total - l.total AS difference_minor,
            b.total AS breaks_minor, s.pending - l.pending AS pending_minor,
            (s.total - l.total) - b.total - (s.pending - l.pending) AS unexplained_minor,
            b.open_breaks, l.items AS ledger_items, s.items AS statement_items, l.waiting + s.waiting AS pending_items
     FROM accounts a
     CROSS JOIN LATERAL (
       SELECT coalesce(sum(e.amount_minor), 0)::bigint AS total, count(*) AS items,
              coalesce(sum(e.amount_minor) FILTER (WHERE w.waiting), 0)::bigint AS pending, count(*) FILTER (WHERE w.waiting) AS waiting
       FROM ledger_entries e
       CROSS JOIN LATERAL (SELECT NOT EXISTS (SELECT 1 FROM match_items m WHERE m.side = 'L' AND m.item_id = e.id)
         AND NOT EXISTS (SELECT 1 FROM breaks k WHERE k.account_id = a.id AND k.state <> 'CLOSED' AND k.ledger_id = e.id) AS waiting) w
       WHERE e.account_id = a.id) l
     CROSS JOIN LATERAL (
       SELECT coalesce(sum(e.amount_minor), 0)::bigint AS total, count(*) AS items,
              coalesce(sum(e.amount_minor) FILTER (WHERE w.waiting), 0)::bigint AS pending, count(*) FILTER (WHERE w.waiting) AS waiting
       FROM statement_lines e
       CROSS JOIN LATERAL (SELECT NOT EXISTS (SELECT 1 FROM match_items m WHERE m.side = 'S' AND m.item_id = e.id)
         AND NOT EXISTS (SELECT 1 FROM breaks k WHERE k.account_id = a.id AND k.state <> 'CLOSED' AND k.statement_id = e.id) AS waiting) w
       WHERE e.account_id = a.id) s
     CROSS JOIN LATERAL (
       SELECT coalesce(sum(diff_minor), 0)::bigint AS total, count(*) AS open_breaks
       FROM breaks WHERE account_id = a.id AND state <> 'CLOSED') b
     WHERE a.id = $1`, [id],
  );
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'No such account');
  res.json({ ...rows[0], proven: rows[0].unexplained_minor === 0 });
});
