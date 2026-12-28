import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import pgCopy from 'pg-copy-streams';
import { parseMoney } from '../domain/money.js';
import { audit } from '../lib/audit.js';
import { withTx } from '../lib/db.js';
import { BadFileError } from '../lib/errors.js';
import { openUpload } from '../lib/file-store.js';
import { rowsProcessed } from '../lib/metrics.js';
import { enqueue } from '../lib/outbox.js';

const HEADER = ['account', 'value_date', 'reference', 'amount', 'currency'];
type Row = Record<(typeof HEADER)[number], string>;

const escapeCopy = (s: string) => s.replace(/[\\\t\n\r]/g, (c) => ({ '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' })[c]!);

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/**
 * Loads one uploaded file. Everything happens in one transaction: either every row, the coverage
 * dates and the reconcile events are saved, or none are.
 */
export async function ingestFile(fileId: string): Promise<number> {
  try {
    return await withTx(async (db) => {
      const { rows: [file] } = await db.query<{ kind: 'ledger' | 'statement'; sha256: string; status: string }>(
        'SELECT kind, sha256, status FROM files WHERE id = $1 FOR UPDATE', [fileId],
      );
      if (!file || file.status !== 'RECEIVED') return 0; // already handled by an earlier run of this job

      const accounts = new Map(
        (await db.query<{ id: number; code: string; currency: string }>('SELECT id, code, currency FROM accounts')).rows.map((a) => [a.code, a]),
      );
      const { rows: [window] } = await db.query<{ first: string; last: string }>(
        `SELECT min(to_date(right(c.relname, 7), 'YYYY_MM')) AS first,
                (max(to_date(right(c.relname, 7), 'YYYY_MM')) + interval '1 month' - interval '1 day')::date AS last
         FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'ledger_entries'::regclass`,
      );

      const touched = new Set<number>();
      let first = '9999-12-31';
      let through = '';
      let count = 0;
      let batch = ''; // rows go to PostgreSQL in 64 KB pieces, not one write each
      const toCopy = new Transform({
        writableObjectMode: true,
        transform(row: Row, _enc, cb) {
          count++;
          const fail = (why: string) => cb(new BadFileError(`Row ${count}: ${why}`));
          const account = accounts.get(row.account!);
          if (!account) return fail(`unknown account "${row.account}"`);
          if (row.currency !== account.currency) return fail(`currency ${row.currency} but ${account.code} is ${account.currency}`);
          const date = row.value_date!;
          if (!isRealDate(date)) return fail(`"${date}" is not a date (YYYY-MM-DD)`);
          if (date < window!.first || date > window!.last) return fail(`value date ${date} is outside ${window!.first} to ${window!.last}`);
          if (row.reference!.length > 140) return fail('reference is longer than 140 characters');
          let amount: number;
          try { amount = parseMoney(row.amount!, account.currency); } catch (e) { return fail((e as Error).message); }
          if (amount === 0) return fail('amount is zero');
          touched.add(account.id);
          if (date > through) through = date;
          if (date < first) first = date;
          batch += `${account.id}\t${date}\t${escapeCopy(row.reference!)}\t${amount}\t${fileId}\n`;
          if (batch.length < 65_536) return cb();
          cb(null, batch);
          batch = '';
        },
        flush(cb) { cb(null, batch); },
      });

      const parser = parse({
        bom: true, trim: true, skip_empty_lines: true,
        columns: (h: string[]) => {
          const missing = HEADER.filter((c) => !h.includes(c));
          if (missing.length) throw new BadFileError(`Missing column: ${missing.join(', ')}`);
          return h;
        },
      });
      const table = file.kind === 'ledger' ? 'ledger_entries' : 'statement_lines';
      await pipeline(
        openUpload(file.sha256), parser, toCopy,
        db.query(pgCopy.from(`COPY ${table} (account_id, value_date, reference, amount_minor, file_id) FROM STDIN`)),
      );
      if (count === 0) throw new BadFileError('The file has no rows');

      const ids = [...touched].sort((a, b) => a - b); // a fixed order, so two files can't deadlock here
      await db.query(
        `INSERT INTO coverage (account_id, kind, through_date, open_since) SELECT unnest($1::bigint[]), $2, $3, $4
         ON CONFLICT (account_id, kind) DO UPDATE SET through_date = greatest(coverage.through_date, excluded.through_date),
                                                      open_since = least(coverage.open_since, excluded.open_since)`,
        [ids, file.kind, through, first],
      );
      await db.query("UPDATE files SET status = 'PARSED', row_count = $2, parsed_at = clock_timestamp() WHERE id = $1", [fileId, count]);
      await audit(db, { actorId: null, action: 'FILE_PARSED', entity: 'file', entityId: fileId, details: { rows: count, accounts: ids.length } });
      await enqueue(db, 'reconcile', ids.map((accountId) => ({ accountId })));
      rowsProcessed.inc({ stage: 'ingest' }, count);
      return count;
    });
  } catch (err) {
    const bad = err instanceof BadFileError ? err.message
      : typeof (err as { code?: unknown }).code === 'string' && (err as { code: string }).code.startsWith('CSV_') ? (err as Error).message
      : null;
    if (bad === null) throw err; // something temporary: let the queue retry
    await withTx(async (db) => {
      const { rowCount } = await db.query("UPDATE files SET status = 'FAILED', error = $2 WHERE id = $1 AND status = 'RECEIVED'", [fileId, bad]);
      if (rowCount) await audit(db, { actorId: null, action: 'FILE_REJECTED', entity: 'file', entityId: fileId, details: { error: bad } });
    });
    return 0;
  }
}

