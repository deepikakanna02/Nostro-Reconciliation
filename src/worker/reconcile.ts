import type { PoolClient } from 'pg';
import { classify, duplicateKey, feeBreaks, matchItems, type Break, type Item, type Match } from '../domain/matching.js';
import { audit } from '../lib/audit.js';
import { statsChanged } from '../lib/cache.js';
import { withTx } from '../lib/db.js';
import { rowsProcessed } from '../lib/metrics.js';

const NORMAL_SLA_HOURS = 24;
const HIGH_SLA_HOURS = 4;

interface CoverageRow { kind: 'ledger' | 'statement'; through_date: string; open_since: string }

/** One lock per account, shared by reconciliation, loading and approvals. Held until the transaction ends. */
export async function lockAccount(db: PoolClient, accountId: number): Promise<CoverageRow[]> {
  return (await db.query<CoverageRow>(
    'SELECT kind, through_date, open_since FROM coverage WHERE account_id = $1 ORDER BY kind FOR UPDATE', [accountId],
  )).rows;
}

const openItems = async (db: PoolClient, table: 'ledger_entries' | 'statement_lines', side: 'L' | 'S', accountId: number, since: string) =>
  (await db.query<Item>(
    `SELECT e.id, e.value_date AS date, e.reference, e.amount_minor AS amount FROM ${table} e
     WHERE e.account_id = $1 AND e.value_date >= $2
       AND NOT EXISTS (SELECT 1 FROM match_items m WHERE m.side = '${side}' AND m.item_id = e.id)
     ORDER BY e.value_date, e.id`,
    [accountId, since],
  )).rows;

export interface ReconcileResult { ledger: number; statement: number; matches: number; breaks: number }

/** Matches everything still open on one account. Safe to repeat: finished items are not read again. */
export async function reconcileAccount(accountId: number): Promise<ReconcileResult> {
  const started = performance.now();
  const result = await withTx(async (db) => {
    const cover = await lockAccount(db, accountId);
    const ledgerCover = cover.find((c) => c.kind === 'ledger');
    const statementCover = cover.find((c) => c.kind === 'statement');
    if (!ledgerCover || !statementCover) return { ledger: 0, statement: 0, matches: 0, breaks: 0 }; // only one side is here

    const { rows: [account] } = await db.query<{ fee: number; days: number; high: number }>(
      'SELECT fee_tolerance_minor AS fee, date_tolerance_days AS days, high_value_minor AS high FROM accounts WHERE id = $1', [accountId],
    );
    const ledger = await openItems(db, 'ledger_entries', 'L', accountId, ledgerCover.open_since);
    const statement = await openItems(db, 'statement_lines', 'S', accountId, statementCover.open_since);

    const { matches, openLedger, openStatement } = matchItems(ledger, statement, { feeMinor: account!.fee, dateDays: account!.days });
    const matchedKeys = new Set(matches.flatMap((m) => m.statement.map(duplicateKey)));
    if (openStatement.length > 0) for (const k of await earlierMatches(db, accountId, openStatement)) matchedKeys.add(k);
    const breaks = [
      ...feeBreaks(matches),
      ...classify(openLedger, openStatement, matchedKeys, { ledgerThrough: ledgerCover.through_date, statementThrough: statementCover.through_date }),
    ];

    await saveMatches(db, accountId, matches);
    await saveBreaks(db, accountId, breaks, account!.high);

    const firstOpen = (items: Item[], fallback: string) => items[0]?.date ?? fallback; // still in date order
    const byDate = (items: Item[]) => items.sort((a, b) => a.date.localeCompare(b.date));
    await db.query('UPDATE coverage SET open_since = CASE kind WHEN \'ledger\' THEN $2::date ELSE $3::date END WHERE account_id = $1', [
      accountId, firstOpen(byDate(openLedger), ledgerCover.through_date), firstOpen(byDate(openStatement), statementCover.through_date),
    ]);
    await db.query(
      'INSERT INTO recon_runs (account_id, ledger_rows, statement_rows, matches, breaks, duration_ms) VALUES ($1,$2,$3,$4,$5,$6)',
      [accountId, ledger.length, statement.length, matches.length, breaks.length, Math.round(performance.now() - started)],
    );
    rowsProcessed.inc({ stage: 'reconcile' }, ledger.length + statement.length);
    return { ledger: ledger.length, statement: statement.length, matches: matches.length, breaks: breaks.length };
  });
  if (result.matches > 0 || result.breaks > 0) await statsChanged();
  return result;
}

/** Lines matched by earlier runs, so a copy that arrives days later is still seen as a duplicate. */
async function earlierMatches(db: PoolClient, accountId: number, open: Item[]): Promise<string[]> {
  const { rows } = await db.query<{ reference: string; amount: number }>(
    `SELECT s.reference, s.amount_minor AS amount FROM statement_lines s
     JOIN match_items m ON m.side = 'S' AND m.item_id = s.id
     WHERE s.account_id = $1 AND s.value_date BETWEEN $2::date - 10 AND $3::date + 10 AND s.amount_minor = ANY($4)`,
    [accountId, open.reduce((d, i) => (i.date < d ? i.date : d), open[0]!.date), open.reduce((d, i) => (i.date > d ? i.date : d), open[0]!.date),
      [...new Set(open.map((i) => i.amount))]],
  );
  return rows.map(duplicateKey);
}

async function saveMatches(db: PoolClient, accountId: number, matches: Match[]): Promise<void> {
  if (matches.length === 0) return;
  const { rows: ids } = await db.query<{ id: number }>(
    "SELECT nextval(pg_get_serial_sequence('matches', 'id')) AS id FROM generate_series(1, $1)", [matches.length],
  );
  const side: string[] = [], item: number[] = [], match: number[] = [];
  matches.forEach((m, n) => {
    side.push('L'); item.push(m.ledger.id); match.push(ids[n]!.id);
    for (const s of m.statement) { side.push('S'); item.push(s.id); match.push(ids[n]!.id); }
  });
  await db.query('INSERT INTO matches (id, account_id, rule) SELECT i, $1, r FROM unnest($2::bigint[], $3::text[]) AS t(i, r)', [
    accountId, ids.map((r) => r.id), matches.map((m) => m.rule),
  ]);
  await db.query('INSERT INTO match_items (side, item_id, match_id) SELECT * FROM unnest($1::text[], $2::bigint[], $3::bigint[])', [side, item, match]);
}

async function saveBreaks(db: PoolClient, accountId: number, breaks: Break[], highValue: number): Promise<void> {
  const rows = breaks.map((b) => {
    const about = b.ledger ?? b.statement!;
    const size = Math.max(Math.abs(b.diff), Math.abs(b.type === 'DATE_SHIFT' ? about.amount : 0));
    const high = size >= highValue;
    return {
      key: b.ledger ? `L:${b.ledger.id}` : `S:${b.statement!.id}`,
      type: b.type, priority: high ? 'HIGH' : 'NORMAL', hours: high ? HIGH_SLA_HOURS : NORMAL_SLA_HOURS,
      ledger_id: b.ledger?.id ?? null, statement_id: b.statement?.id ?? null,
      reference: about.reference, value_date: about.date, diff: b.diff, cause: b.cause,
    };
  });
  // A break seen before is left alone, unless new data changed what it is. Then it starts again as OPEN.
  const { rows: changed } = await db.query<{ id: number; type: string; reopened: boolean }>(
    `INSERT INTO breaks AS b (account_id, dedupe_key, type, priority, ledger_id, statement_id, reference, value_date, diff_minor, cause, deadline)
     SELECT $1, key, type, priority, ledger_id, statement_id, reference, value_date, diff, cause, now() + hours * interval '1 hour'
     FROM jsonb_to_recordset($2::jsonb) AS r(key text, type text, priority text, hours int, ledger_id bigint, statement_id bigint,
                                            reference text, value_date date, diff bigint, cause text)
     ON CONFLICT (dedupe_key) DO UPDATE SET
       type = excluded.type, priority = excluded.priority, statement_id = excluded.statement_id, diff_minor = excluded.diff_minor,
       cause = excluded.cause, deadline = excluded.deadline, detected_at = now(), state = 'OPEN', closed_at = NULL, close_reason = NULL
     WHERE b.state = 'CLOSED' OR (b.type, b.diff_minor, b.statement_id) IS DISTINCT FROM (excluded.type, excluded.diff_minor, excluded.statement_id)
     RETURNING id, type, (xmax <> 0) AS reopened`,
    [accountId, JSON.stringify(rows)],
  );

  // Open breaks this run no longer sees were resolved by data that arrived since.
  // Fee breaks are different: their items are matched, and they wait for someone to book the fee.
  const { rows: resolved } = await db.query<{ id: number }>(
    `UPDATE breaks SET state = 'CLOSED', closed_at = now(), close_reason = 'MATCHED_LATE'
     WHERE account_id = $1 AND state <> 'CLOSED' AND type <> 'UNRECORDED_FEE' AND NOT dedupe_key = ANY($2) RETURNING id`,
    [accountId, rows.map((r) => r.key)],
  );
  // A fix proposed for the old facts must not be approved against the new ones.
  await db.query(
    `UPDATE fixes SET state = 'VOID', reason = 'The break changed before a decision'
     WHERE state = 'PROPOSED' AND break_id = ANY($1)`, [[...changed.filter((c) => c.reopened), ...resolved].map((r) => r.id)],
  );
  await db.query(
    `INSERT INTO audit_log (action, entity, entity_id, details)
     SELECT CASE WHEN (e->>'reopened')::boolean THEN 'BREAK_CHANGED' ELSE 'BREAK_RAISED' END, 'break', e->>'id', jsonb_build_object('type', e->>'type')
     FROM jsonb_array_elements($1::jsonb) e`, [JSON.stringify(changed)],
  );
  for (const r of resolved) await audit(db, { actorId: null, action: 'BREAK_CLOSED', entity: 'break', entityId: r.id, details: { reason: 'MATCHED_LATE' } });
}
