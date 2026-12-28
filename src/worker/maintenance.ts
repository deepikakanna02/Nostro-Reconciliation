import { pool, withTx } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { ensurePartitions } from '../lib/migrate.js';
import { alertsRaised, openBreaks, overdueBreaks } from '../lib/metrics.js';

export const WARN_HOURS = 2;

/** One alert per break that is within two hours of its deadline, or past it. */
export async function raiseDeadlineAlerts(): Promise<number> {
  const { rows } = await pool.query<{ message: string }>(
    `INSERT INTO alerts (kind, subject, message)
     SELECT 'BREAK_NEAR_DEADLINE', b.id || '@' || extract(epoch FROM b.deadline)::bigint,
            b.type || ' ' || b.reference || ' on ' || a.code || ' is due ' || to_char(b.deadline AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC'
     FROM breaks b JOIN accounts a ON a.id = b.account_id
     WHERE b.state <> 'CLOSED' AND b.deadline < now() + $1 * interval '1 hour'
     ON CONFLICT (kind, subject) DO NOTHING RETURNING message`, [WARN_HOURS],
  );
  for (const r of rows) logger.warn({ alert: 'BREAK_NEAR_DEADLINE' }, r.message);
  alertsRaised.inc({ kind: 'BREAK_NEAR_DEADLINE' }, rows.length);
  return rows.length;
}

export async function runMaintenance(): Promise<{ alerts: number; purged: number }> {
  const alerts = await raiseDeadlineAlerts();
  await ensurePartitions();
  const purged = await withTx(async (db) => (await db.query("DELETE FROM outbox WHERE sent_at < now() - interval '1 day'")).rowCount ?? 0);
  const { rows: [g] } = await pool.query("SELECT count(*) AS open, count(*) FILTER (WHERE deadline < now()) AS overdue FROM breaks WHERE state <> 'CLOSED'");
  openBreaks.set(g.open);
  overdueBreaks.set(g.overdue);
  return { alerts, purged };
}
