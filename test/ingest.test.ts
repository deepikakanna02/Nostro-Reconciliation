import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/lib/db.js';
import { relayOutbox } from '../src/lib/outbox.js';
import { ingestFile } from '../src/worker/ingest.js';
import { startWorker, type Runtime } from '../src/worker/runtime.js';
import { api, count, setupUsers, upload, USD, waitFor } from './helpers.js';

let u: Awaited<ReturnType<typeof setupUsers>>;
let worker: Runtime | undefined;
beforeAll(async () => { u = await setupUsers(); });
afterAll(async () => { await worker?.stop(); });

const settled = (id: string) => waitFor(async () => {
  const { body } = await api().get(`/files/${id}`).set(u.analyst);
  return body.status !== 'RECEIVED' && body;
}, 'file to finish');

describe('upload to parsed rows', () => {
  it('keeps the upload while no worker is running, then loads it', async () => {
    const res = await upload(u.analyst, 'ledger', [`${USD},2026-12-01,PAY-1,100.10,USD`, `${USD},2026-12-02,PAY-2,-5.00,USD`]).expect(202);
    expect(res.body.status).toBe('RECEIVED');
    worker = startWorker();
    expect(await settled(res.body.id)).toMatchObject({ status: 'PARSED', row_count: 2 });
    const { rows } = await pool.query('SELECT amount_minor, value_date FROM ledger_entries ORDER BY id');
    expect(rows).toEqual([{ amount_minor: 10010, value_date: '2026-12-01' }, { amount_minor: -500, value_date: '2026-12-02' }]);
  });

  it('ignores the same file uploaded again, even many at once', async () => {
    const rows = [`${USD},2026-12-03,DUP-1,1.00,USD`];
    const all = await Promise.all(Array.from({ length: 8 }, () => upload(u.analyst, 'ledger', rows)));
    expect(all.filter((r) => r.status === 202)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200)).toHaveLength(7);
    expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
    await settled(all[0]!.body.id);
    await ingestFile(all[0]!.body.id); // the job delivered twice
    expect(await count("ledger_entries WHERE reference = 'DUP-1'")).toBe(1);
    // On a day with no breaks, the statement can have exactly the same content as the ledger.
    await upload(u.analyst, 'statement', rows).expect(202);
  });

  it.each([
    ['unknown account', 'NOPE,2026-12-01,R,1.00,USD', /Row 2: unknown account/],
    ['wrong currency', `${USD},2026-12-01,R,1.00,EUR`, /Row 2: currency EUR/],
    ['impossible date', `${USD},2026-02-30,R,1.00,USD`, /Row 2: .* is not a date/],
    ['date with no partition', `${USD},1999-01-01,R,1.00,USD`, /Row 2: value date .* is outside/],
    ['bad amount', `${USD},2026-12-01,R,1.001,USD`, /Row 2: .*too many decimals/],
    ['short row', `${USD},2026-12-01`, /./],
  ])('rejects the whole file for a row with %s', async (name, bad, message) => {
    const ref = `GOOD-${name.replaceAll(' ', '-')}`;
    const res = await upload(u.analyst, 'ledger', [`${USD},2026-12-01,${ref},1.00,USD`, bad]).expect(202);
    const file = await settled(res.body.id);
    expect(file.status).toBe('FAILED');
    expect(file.error).toMatch(message);
    expect(await count('ledger_entries WHERE reference = $1', [ref])).toBe(0);
  });

  it('rejects a missing column, an empty file and the wrong content type', async () => {
    const res = await upload(u.analyst, 'ledger', ['a,b'], 'account,amount').expect(202);
    expect((await settled(res.body.id)).error).toMatch(/Missing column: value_date/);
    await api().post('/files?kind=ledger').set(u.analyst).set('Content-Type', 'text/csv').send('').expect(400);
    await api().post('/files?kind=ledger').set(u.analyst).send({ a: 1 }).expect(415);
  });

  it('stores text that looks like COPY control characters as plain text', async () => {
    const res = await upload(u.analyst, 'ledger', [`${USD},2026-12-01,"a\\N\tb\\.",1.00,USD`]).expect(202);
    expect((await settled(res.body.id)).status).toBe('PARSED');
    expect(await count("ledger_entries WHERE reference = E'a\\\\N\\tb\\\\.'")).toBe(1);
  });
});

describe('guarantees held by the database', () => {
  it('refuses to change or delete posted entries and audit records', async () => {
    for (const sql of ['UPDATE ledger_entries SET amount_minor = 1', 'DELETE FROM ledger_entries', 'UPDATE audit_log SET action = $$x$$', 'DELETE FROM audit_log']) {
      await expect(pool.query(sql)).rejects.toThrow(/append-only/);
    }
  });

  it('sends each outbox event once when relays compete', async () => {
    await worker!.stop();
    worker = undefined;
    await relayOutbox(); // anything the tests above left behind
    await pool.query(`INSERT INTO outbox (queue, payload) SELECT 'reconcile', '{"accountId":1}' FROM generate_series(1, 200)`);
    const sent = await Promise.all(Array.from({ length: 6 }, () => relayOutbox(50)));
    expect(sent.reduce((a, b) => a + b, 0)).toBe(200);
    expect(await count('outbox WHERE sent_at IS NULL')).toBe(0);
  });
});
