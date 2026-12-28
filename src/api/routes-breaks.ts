import { Router } from 'express';
import { z } from 'zod';
import { suggestFix } from '../domain/fixes.js';
import { cachedStats } from '../lib/cache.js';
import { pool } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { decideFix, proposeFix } from '../lib/workflow.js';
import { requireRole } from './auth.js';

export const breakRoutes = Router();
const id = z.coerce.number().int().positive();

const BREAK_COLUMNS = `b.id, b.account_id, a.code AS account, a.currency, a.bank, b.type, b.state, b.priority, b.reference, b.value_date,
  b.diff_minor, b.cause, b.ledger_id, b.statement_id, b.detected_at, b.deadline, b.closed_at, b.close_reason`;

const listQuery = z.object({
  state: z.enum(['OPEN', 'FIX_PROPOSED', 'APPROVED', 'CLOSED']).optional(),
  type: z.enum(['MISSING_PAYMENT', 'UNEXPECTED', 'DUPLICATE', 'UNRECORDED_FEE', 'WRONG_AMOUNT', 'DATE_SHIFT']).optional(),
  priority: z.enum(['NORMAL', 'HIGH']).optional(),
  minAgeHours: z.coerce.number().min(0).optional(),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

async function listBreaks(query: unknown, accountId?: number) {
  const q = listQuery.parse(query);
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, value: unknown) => { if (value !== undefined) { args.push(value); where.push(sql.replace('?', `$${args.length}`)); } };
  add('b.account_id = ?', accountId);
  add('b.state = ?', q.state);
  add('b.type = ?', q.type);
  add('b.priority = ?', q.priority);
  add("b.detected_at <= now() - ? * interval '1 hour'", q.minAgeHours);
  add('b.id < ?', q.cursor);
  args.push(q.limit + 1); // one extra row says whether there is another page
  const { rows } = await pool.query(
    `SELECT ${BREAK_COLUMNS} FROM breaks b JOIN accounts a ON a.id = b.account_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY b.id DESC LIMIT $${args.length}`, args,
  );
  const items = rows.slice(0, q.limit);
  return { items, nextCursor: rows.length > q.limit ? items.at(-1).id : null };
}

breakRoutes.get('/breaks', async (req, res) => { res.json(await listBreaks(req.query)); });
breakRoutes.get('/accounts/:id/breaks', async (req, res) => { res.json(await listBreaks(req.query, id.parse(req.params.id))); });

breakRoutes.get('/breaks/:id', async (req, res) => {
  const breakId = id.parse(req.params.id);
  const { rows: [b] } = await pool.query(`SELECT ${BREAK_COLUMNS} FROM breaks b JOIN accounts a ON a.id = b.account_id WHERE b.id = $1`, [breakId]);
  if (!b) throw new AppError(404, 'NOT_FOUND', 'No such break');
  const item = (table: string, itemId: number | null) => itemId === null ? null
    : pool.query(`SELECT id, value_date, reference, amount_minor FROM ${table} WHERE id = $1`, [itemId]).then((r) => r.rows[0]);
  const [ledger, statement, fixes, trail] = await Promise.all([
    item('ledger_entries', b.ledger_id),
    item('statement_lines', b.statement_id),
    pool.query(
      `SELECT f.id, f.kind, f.gl_account, f.diff_minor, f.narrative, f.note, f.state, p.email AS proposed_by, f.proposed_at, d.email AS decided_by, f.decided_at, f.reason
       FROM fixes f JOIN users p ON p.id = f.proposed_by LEFT JOIN users d ON d.id = f.decided_by WHERE f.break_id = $1 ORDER BY f.id`, [breakId]),
    pool.query(
      `SELECT l.at, coalesce(u.email, 'system') AS actor, l.action, l.details FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id
       WHERE l.entity = 'break' AND l.entity_id = $1 ORDER BY l.id`, [String(breakId)]),
  ]);
  res.json({ ...b, ledger, statement, suggested_fix: b.state === 'OPEN' ? suggestFix(b) : null, fixes: fixes.rows, audit: trail.rows });
});

breakRoutes.post('/breaks/:id/fix', requireRole('analyst'), async (req, res) => {
  const body = z.object({ note: z.string().max(500).optional(), queryBank: z.boolean().optional() }).parse(req.body ?? {});
  res.status(201).json(await proposeFix(id.parse(req.params.id), req.user!.id, body));
});

breakRoutes.get('/fixes', async (req, res) => {
  const q = z.object({
    state: z.enum(['PROPOSED', 'APPROVED', 'REJECTED', 'VOID']).default('PROPOSED'),
    cursor: id.optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
  }).parse(req.query);
  // Oldest first: this is a queue of work.
  const { rows } = await pool.query(
    `SELECT f.id, f.break_id, f.kind, f.gl_account, f.diff_minor, f.narrative, f.note, f.state, u.email AS proposed_by, f.proposed_at,
            b.type, b.priority, b.deadline, a.code AS account, a.currency
     FROM fixes f JOIN breaks b ON b.id = f.break_id JOIN accounts a ON a.id = b.account_id JOIN users u ON u.id = f.proposed_by
     WHERE f.state = $1 AND f.id > $2 ORDER BY f.id LIMIT $3`, [q.state, q.cursor ?? 0, q.limit + 1],
  );
  const items = rows.slice(0, q.limit);
  res.json({ items, nextCursor: rows.length > q.limit ? items.at(-1).id : null });
});

breakRoutes.post('/fixes/:id/approve', requireRole('approver'), async (req, res) => {
  const body = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
  res.json(await decideFix(id.parse(req.params.id), req.user!.id, true, body.reason));
});

breakRoutes.post('/fixes/:id/reject', requireRole('approver'), async (req, res) => {
  const body = z.object({ reason: z.string().min(3).max(500) }).parse(req.body ?? {});
  res.json(await decideFix(id.parse(req.params.id), req.user!.id, false, body.reason));
});

async function computeStats() {
  const [byType, byAccount, totals] = await Promise.all([
    pool.query('SELECT type, state, count(*)::int AS count FROM breaks GROUP BY type, state ORDER BY type, state'),
    pool.query(
      `SELECT a.id, a.code, a.currency, count(*)::int AS open, count(*) FILTER (WHERE b.priority = 'HIGH')::int AS high,
              count(*) FILTER (WHERE b.deadline < now())::int AS overdue,
              count(*) FILTER (WHERE b.detected_at > now() - interval '4 hours')::int AS under_4h,
              count(*) FILTER (WHERE b.detected_at BETWEEN now() - interval '24 hours' AND now() - interval '4 hours')::int AS under_24h,
              count(*) FILTER (WHERE b.detected_at < now() - interval '24 hours')::int AS over_24h,
              sum(b.diff_minor)::bigint AS net_diff_minor
       FROM breaks b JOIN accounts a ON a.id = b.account_id WHERE b.state <> 'CLOSED' GROUP BY a.id ORDER BY open DESC`),
    pool.query(
      `SELECT (SELECT coalesce(sum(ledger_rows + statement_rows), 0)::bigint FROM recon_runs) AS rows_read,
              (SELECT count(*) FROM matches) AS matches,
              (SELECT count(*) FROM fixes WHERE state = 'PROPOSED') AS awaiting_approval,
              (SELECT max(finished_at) FROM recon_runs) AS last_run`),
  ]);
  return { ...totals.rows[0], by_type: byType.rows, by_account: byAccount.rows, computed_at: new Date().toISOString() };
}

breakRoutes.get('/stats', async (_req, res) => {
  const { value, cache } = await cachedStats('overview', computeStats);
  res.setHeader('X-Cache', cache).json(value);
});

breakRoutes.get('/alerts', async (_req, res) => {
  const { rows } = await pool.query('SELECT id, kind, subject, message, created_at FROM alerts ORDER BY id DESC LIMIT 100');
  res.json({ items: rows });
});
