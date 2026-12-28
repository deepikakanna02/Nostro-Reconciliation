import type { PoolClient } from 'pg';
import { suggestFix, type FixKind } from '../domain/fixes.js';
import type { BreakType } from '../domain/matching.js';
import { lockAccount } from '../worker/reconcile.js';
import { audit } from './audit.js';
import { statsChanged } from './cache.js';
import { withTx } from './db.js';
import { AppError } from './errors.js';

interface BreakRow {
  id: number; account_id: number; type: BreakType; state: string; ledger_id: number | null; statement_id: number | null;
  reference: string; value_date: string; diff_minor: number; currency: string; bank: string;
}
interface FixRow { id: number; break_id: number; kind: FixKind; gl_account: string | null; state: string; proposed_by: number; diff_minor: number }

const breakById = async (db: PoolClient, id: number, lock: '' | 'FOR UPDATE OF b'): Promise<BreakRow> => {
  const { rows } = await db.query<BreakRow>(
    `SELECT b.*, a.currency, a.bank FROM breaks b JOIN accounts a ON a.id = b.account_id WHERE b.id = $1 ${lock}`, [id],
  );
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'No such break');
  return rows[0];
};

/** Maker step. The fix comes from the break's type; the maker can add a note, or query the bank instead. */
export async function proposeFix(breakId: number, makerId: number, opts: { note?: string; queryBank?: boolean }) {
  const fix = await withTx(async (db) => {
    const b = await breakById(db, breakId, 'FOR UPDATE OF b');
    // APPROVED means a query is with the bank. Its answer may call for a different fix.
    if (b.state !== 'OPEN' && b.state !== 'APPROVED') throw new AppError(409, 'WRONG_STATE', `This break is already ${b.state}`);
    const s = opts.queryBank ? { ...suggestFix({ ...b, type: 'MISSING_PAYMENT' }), narrative: `To ${b.bank}: please explain ${b.reference} on ${b.value_date}.` } : suggestFix(b);
    const { rows: [row] } = await db.query(
      `INSERT INTO fixes (break_id, kind, diff_minor, gl_account, narrative, note, proposed_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [b.id, s.kind, b.diff_minor, s.glAccount, s.narrative, opts.note ?? null, makerId],
    );
    await db.query("UPDATE breaks SET state = 'FIX_PROPOSED' WHERE id = $1", [b.id]);
    await audit(db, { actorId: makerId, action: 'FIX_PROPOSED', entity: 'break', entityId: b.id, details: { fix: row.id, kind: s.kind, note: opts.note } });
    return row;
  });
  await statsChanged();
  return fix;
}

/** Checker step. Either everything below happens or none of it does. */
export async function decideFix(fixId: number, checkerId: number, approve: boolean, reason: string | undefined) {
  const result = await withTx(async (db) => {
    // Find the account first, then lock account -> break -> fix, the same order reconciliation uses.
    const { rows: [where] } = await db.query<{ break_id: number; account_id: number }>(
      'SELECT f.break_id, b.account_id FROM fixes f JOIN breaks b ON b.id = f.break_id WHERE f.id = $1', [fixId],
    );
    if (!where) throw new AppError(404, 'NOT_FOUND', 'No such fix');
    await lockAccount(db, where.account_id);
    const b = await breakById(db, where.break_id, 'FOR UPDATE OF b');
    const { rows: [fix] } = await db.query<FixRow>('SELECT * FROM fixes WHERE id = $1 FOR UPDATE', [fixId]);

    if (fix!.state !== 'PROPOSED') throw new AppError(409, 'WRONG_STATE', `This fix is ${fix!.state}, not PROPOSED`);
    if (fix!.proposed_by === checkerId) throw new AppError(403, 'OWN_PROPOSAL', 'You proposed this fix, so someone else must decide it');

    await db.query('UPDATE fixes SET state = $2, decided_by = $3, decided_at = now(), reason = $4 WHERE id = $1', [
      fixId, approve ? 'APPROVED' : 'REJECTED', checkerId, reason ?? null,
    ]);
    if (!approve) {
      await db.query("UPDATE breaks SET state = 'OPEN' WHERE id = $1", [b.id]);
      await audit(db, { actorId: checkerId, action: 'FIX_REJECTED', entity: 'break', entityId: b.id, details: { fix: fixId, reason } });
      return { fix: fixId, state: 'REJECTED', break_state: 'OPEN' };
    }

    await db.query("UPDATE breaks SET state = 'APPROVED' WHERE id = $1", [b.id]);
    await audit(db, { actorId: checkerId, action: 'FIX_APPROVED', entity: 'break', entityId: b.id, details: { fix: fixId, reason } });
    // A query doesn't bring the money back, so the break stays open until the payment arrives.
    if (fix!.kind === 'QUERY_BANK') return { fix: fixId, state: 'APPROVED', break_state: 'APPROVED' };

    const correctionId = fix!.kind === 'POST_ENTRY' ? await postCorrection(db, b, fix!) : null;
    await matchTogether(db, b, correctionId);
    await db.query("UPDATE breaks SET state = 'CLOSED', closed_at = now(), close_reason = 'FIX_APPLIED' WHERE id = $1", [b.id]);
    await audit(db, { actorId: checkerId, action: 'BREAK_CLOSED', entity: 'break', entityId: b.id, details: { reason: 'FIX_APPLIED', ledger_entry: correctionId } });
    return { fix: fixId, state: 'APPROVED', break_state: 'CLOSED' };
  });
  await statsChanged();
  return result;
}

/** Adds the missing amount to our ledger as a new entry, with an equal and opposite contra leg. */
async function postCorrection(db: PoolClient, b: BreakRow, fix: FixRow): Promise<number> {
  const { rows: [entry] } = await db.query<{ id: number }>(
    `INSERT INTO ledger_entries (account_id, value_date, reference, amount_minor, entry_type) VALUES ($1,$2,$3,$4,'CORRECTION') RETURNING id`,
    [b.account_id, b.value_date, b.reference, fix.diff_minor],
  );
  await db.query(
    `INSERT INTO postings (fix_id, gl_account, amount_minor, currency, ledger_id) VALUES ($1,'NOSTRO',$2::bigint,$4,$5), ($1,$3,-$2::bigint,$4,NULL)`,
    [fix.id, fix.diff_minor, fix.gl_account, b.currency, entry!.id],
  );
  return entry!.id;
}

/** Ties the break's items and the correction into one match, so none of them can be matched again. */
async function matchTogether(db: PoolClient, b: BreakRow, correctionId: number | null): Promise<void> {
  const items: Array<['L' | 'S', number]> = [];
  if (correctionId) items.push(['L', correctionId]);
  let matchId: number | undefined;
  if (b.type === 'UNRECORDED_FEE') {
    // Its two items were matched when the fee was found. The fee entry joins them.
    matchId = (await db.query<{ match_id: number }>("SELECT match_id FROM match_items WHERE side = 'L' AND item_id = $1", [b.ledger_id])).rows[0]!.match_id;
  } else {
    if (b.ledger_id) items.push(['L', b.ledger_id]);
    if (b.statement_id) items.push(['S', b.statement_id]);
    matchId = items[0]![1]; // the correction, or the ledger entry when nothing was posted
    await db.query("INSERT INTO matches (id, account_id, rule) VALUES ($1, $2, 'APPROVED_FIX')", [matchId, b.account_id]);
  }
  await db.query('INSERT INTO match_items (side, item_id, match_id) SELECT s, i, $1 FROM unnest($2::text[], $3::bigint[]) AS t(s, i)', [
    matchId, items.map((i) => i[0]), items.map((i) => i[1]),
  ]);
}
