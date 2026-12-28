import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { evaluate } from '../src/domain/evaluate.js';
import { generate, toCsv, type Answer } from '../src/domain/generator.js';
import { seedAccount } from '../src/lib/accounts.js';
import { pool } from '../src/lib/db.js';
import { readResults } from '../src/lib/results.js';
import { ingestFile } from '../src/worker/ingest.js';
import { reconcileAccount } from '../src/worker/reconcile.js';
import { api, count, setupUsers, upload } from './helpers.js';

let u: Awaited<ReturnType<typeof setupUsers>>;
let n = 0;
beforeAll(async () => { u = await setupUsers(); });

const load = async (kind: string, rows: string[]) => {
  const res = await upload(u.analyst, kind, rows).expect(202);
  await ingestFile(res.body.id);
  expect((await api().get(`/files/${res.body.id}`).set(u.analyst)).body).toMatchObject({ status: 'PARSED' });
};
const proof = async (id: number) => (await api().get(`/accounts/${id}/proof`).set(u.analyst).expect(200)).body;

describe('one account over several days', () => {
  // A fresh account each time, so tests don't see each other's rows.
  let code: string, id: number;
  const row = (day: string, ref: string, amount: string) => `${code},2026-12-${day},${ref},${amount},USD`;
  const breaks = async () => (await pool.query('SELECT type, state, diff_minor AS diff, close_reason AS why FROM breaks WHERE account_id = $1 ORDER BY id', [id])).rows;
  beforeEach(async () => {
    code = `TEST-${++n}`;
    const body = { code, bank: 'Test Bank', currency: 'USD', feeToleranceMinor: 5000, highValueMinor: 10_000_000 };
    id = (await api().post('/accounts').set(u.admin).send(body).expect(201)).body.id;
  });

  it('raises nothing until both sides are loaded', async () => {
    await load('ledger', [row('01', 'A', '10.00')]);
    expect(await reconcileAccount(id)).toMatchObject({ matches: 0, breaks: 0 });
  });

  it('closes a missing payment by itself when it turns up late', async () => {
    await load('ledger', [row('01', 'A', '10.00'), row('01', 'B', '20.00')]);
    await load('statement', [row('01', 'A', '10.00')]);
    await reconcileAccount(id);
    expect(await breaks()).toEqual([{ type: 'MISSING_PAYMENT', state: 'OPEN', diff: -2000, why: null }]);
    await load('statement', [row('02', 'B', '20.00')]);
    await reconcileAccount(id);
    expect(await breaks()).toEqual([{ type: 'MISSING_PAYMENT', state: 'CLOSED', diff: -2000, why: 'MATCHED_LATE' }]);
    expect(await proof(id)).toMatchObject({ proven: true, difference_minor: 0 });
  });

  it('changes the type of a break when new data explains it differently', async () => {
    await load('ledger', [row('01', 'A', '1000.00'), row('01', 'B', '1.00')]);
    await load('statement', [row('01', 'B', '1.00')]);
    await reconcileAccount(id);
    await load('statement', [row('01', 'A', '700.00')]);
    await reconcileAccount(id);
    expect(await breaks()).toEqual([{ type: 'WRONG_AMOUNT', state: 'OPEN', diff: -30000, why: null }]);
  });

  it('spots a duplicate that arrives after the original was matched', async () => {
    await load('ledger', [row('01', 'A', '10.00')]);
    await load('statement', [row('01', 'A', '10.00')]);
    await reconcileAccount(id);
    await load('statement', [row('03', 'A', '10.00')]);
    await reconcileAccount(id);
    expect(await breaks()).toEqual([{ type: 'DUPLICATE', state: 'OPEN', diff: 1000, why: null }]);
  });

  it('finds rows older than anything still open', async () => {
    await load('ledger', [row('20', 'A', '10.00')]);
    await load('statement', [row('20', 'A', '10.00')]);
    await reconcileAccount(id);
    await load('ledger', [row('05', 'OLD', '7.00')]);
    await load('statement', [row('05', 'OLD', '7.00')]);
    expect(await reconcileAccount(id)).toMatchObject({ matches: 1, breaks: 0 });
  });

  it('gives large breaks a high priority and a shorter deadline', async () => {
    await load('ledger', [row('01', 'BIG', '100000.00'), row('01', 'SMALL', '5.00'), row('01', 'OK', '1.00')]);
    await load('statement', [row('01', 'OK', '1.00')]);
    await reconcileAccount(id);
    const { rows } = await pool.query('SELECT reference, priority, round(extract(epoch FROM deadline - detected_at) / 3600)::int AS hours FROM breaks WHERE account_id = $1 ORDER BY reference', [id]);
    expect(rows).toEqual([{ reference: 'BIG', priority: 'HIGH', hours: 4 }, { reference: 'SMALL', priority: 'NORMAL', hours: 24 }]);
  });
});

describe('generated data with planted breaks', () => {
  const answers: Answer[] = [];
  const accountIds: number[] = [];
  beforeAll(async () => {
    const ledger: string[] = [], statement: string[] = [];
    const accounts = Array.from({ length: 8 }, (_, i) => seedAccount(i));
    for (const g of generate({ payments: 6000, accounts, days: 15, startDate: '2026-11-02', breakRate: 0.05, hard: false, seed: 42 })) {
      if (g.ledger) ledger.push(toCsv(g.ledger).trim());
      for (const l of g.statement) statement.push(toCsv(l).trim());
      if (g.answer) answers.push(g.answer);
    }
    await load('ledger', ledger);
    await load('statement', statement);
    accountIds.push(...(await pool.query('SELECT id FROM accounts WHERE code = ANY($1)', [accounts.map((a) => a.code)])).rows.map((r) => r.id));
    // Two workers on every account at once.
    await Promise.all([...accountIds, ...accountIds].map((a) => reconcileAccount(a)));
  });

  it('flags every planted break and raises no false alarm', async () => {
    const { breaks, matches } = await readResults();
    const report = evaluate(answers, breaks.filter((b) => b.account.startsWith('NOSTRO')), matches, 2);
    expect(answers.length).toBeGreaterThan(200);
    expect(report.breaks.missed).toBe(0);
    expect(report.falseAlarms).toBe(0);
    // The type can be wrong when a wrong amount happens to look like a fee, but rarely.
    expect(report.breaks.right / report.breaks.planted).toBeGreaterThan(0.95);
    expect(report.autoResolved.right / report.autoResolved.planted).toBeGreaterThan(0.95);
  });

  it('proves every account to the cent', async () => {
    for (const a of accountIds) expect(await proof(a)).toMatchObject({ unexplained_minor: 0, proven: true });
  });

  it('changes nothing when it runs again', async () => {
    const before = [await count('matches'), await count('match_items'), await count('breaks'), await count('audit_log')];
    for (const a of accountIds) await reconcileAccount(a);
    expect([await count('matches'), await count('match_items'), await count('breaks'), await count('audit_log')]).toEqual(before);
  });

  it('refuses a second match for the same item', async () => {
    await expect(pool.query('INSERT INTO match_items (side, item_id, match_id) SELECT side, item_id, match_id FROM match_items LIMIT 1')).rejects.toThrow(/duplicate key/);
  });

  it('refuses rows whose account, file or match does not exist, and keeps their parents', async () => {
    const insert = (sql: string) => expect(pool.query(sql)).rejects;
    await insert("INSERT INTO ledger_entries (account_id, value_date, reference, amount_minor) VALUES (999999, '2026-12-01', 'X', 1)").toThrow(/does not exist/);
    await insert("INSERT INTO statement_lines (account_id, value_date, reference, amount_minor, file_id) SELECT id, '2026-12-01', 'X', 1, gen_random_uuid() FROM accounts LIMIT 1").toThrow(/does not exist/);
    await insert("INSERT INTO match_items (side, item_id, match_id) VALUES ('S', 999999999, 999999999)").toThrow(/does not exist/);
    await insert('DELETE FROM accounts').toThrow(/never deleted/);
    await insert('DELETE FROM matches').toThrow(/never deleted/);
  });
});
