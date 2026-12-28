import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rateLimit } from '../src/api/rate-limit.js';
import { pool } from '../src/lib/db.js';
import type { AppError } from '../src/lib/errors.js';
import { redis } from '../src/lib/redis.js';
import { ingestFile } from '../src/worker/ingest.js';
import { raiseDeadlineAlerts } from '../src/worker/maintenance.js';
import { reconcileAccount } from '../src/worker/reconcile.js';
import { startWorker, type Runtime } from '../src/worker/runtime.js';
import { api, count, setupUsers, upload, waitFor, type Auth } from './helpers.js';

let u: Awaited<ReturnType<typeof setupUsers>>;
let n = 0;
let worker: Runtime | undefined;
beforeAll(async () => { u = await setupUsers(); });
afterAll(async () => { await worker?.stop(); });

const row = (code: string, ref: string, amount: string, day = '01') => `${code},2026-12-${day},${ref},${amount},USD`;
async function load(id: number, ledger: string[], statement: string[]) {
  for (const [kind, rows] of [['ledger', ledger], ['statement', statement]] as const) {
    if (rows.length) await ingestFile((await upload(u.analyst, kind, rows).expect(202)).body.id);
  }
  await reconcileAccount(id);
}
/** A new account holding one break of the given kind. */
async function makeBreak(ledger: string[], statement: string[]) {
  const code = `WF-${++n}`;
  const { body: acc } = await api().post('/accounts').set(u.admin)
    .send({ code, bank: 'Test Bank', currency: 'USD', feeToleranceMinor: 5000, highValueMinor: 10_000_000 }).expect(201);
  const fill = (r: string) => row(code, ...(r.split(' ') as [string, string, string?]));
  await load(acc.id, ['ok 1.00', ...ledger].map(fill), ['ok 1.00', ...statement].map(fill));
  const { body } = await api().get(`/accounts/${acc.id}/breaks?state=OPEN`).set(u.analyst).expect(200);
  return { accountId: acc.id as number, code, id: body.items[0].id as number, type: body.items[0].type as string };
}
const get = async (path: string, who: Auth = u.analyst) => (await api().get(path).set(who).expect(200)).body;
const propose = async (id: number, body = {}) => (await api().post(`/breaks/${id}/fix`).set(u.analyst).send(body).expect(201)).body;
const approve = (fixId: number, who: Auth = u.approver) => api().post(`/fixes/${fixId}/approve`).set(who).send({});

describe('approving a fix', () => {
  it.each([
    ['UNRECORDED_FEE', ['A 100.00'], ['A 75.00'], 'FEE_EXPENSE', -2500],
    ['WRONG_AMOUNT', ['A 900.00'], ['A 980.00'], 'SUSPENSE', 8000],
    ['DUPLICATE', ['A -20.00'], ['A -20.00', 'A -20.00'], 'CLAIMS_RECEIVABLE', -2000],
    ['UNEXPECTED', [], ['A 33.00'], 'UNAPPLIED_CASH', 3300],
  ] as const)('%s posts a balanced entry and the account agrees again', async (type, ledger, statement, gl, diff) => {
    const b = await makeBreak([...ledger], [...statement]);
    expect(b.type).toBe(type);
    expect(await get(`/accounts/${b.accountId}/proof`)).toMatchObject({ difference_minor: diff, breaks_minor: diff, proven: true });

    const fix = await propose(b.id, { note: 'checked' });
    expect((await get('/fixes', u.approver)).items.map((f: { id: number }) => f.id)).toContain(fix.id);
    expect((await approve(fix.id).expect(200)).body).toMatchObject({ state: 'APPROVED', break_state: 'CLOSED' });

    const { rows } = await pool.query('SELECT gl_account, amount_minor FROM postings WHERE fix_id = $1 ORDER BY id', [fix.id]);
    expect(rows).toEqual([{ gl_account: 'NOSTRO', amount_minor: diff }, { gl_account: gl, amount_minor: -diff }]);
    expect(await get(`/accounts/${b.accountId}/proof`)).toMatchObject({ difference_minor: 0, open_breaks: 0, proven: true });

    expect(await reconcileAccount(b.accountId)).toMatchObject({ matches: 0, breaks: 0 }); // a rerun finds nothing new
    const detail = await get(`/breaks/${b.id}`);
    expect(detail.audit.map((a: { action: string }) => a.action)).toEqual(['BREAK_RAISED', 'FIX_PROPOSED', 'FIX_APPROVED', 'BREAK_CLOSED']);
    expect(detail.audit.map((a: { actor: string }) => a.actor)).toEqual(['system', 'ana@t.example', 'app@t.example', 'app@t.example']);
  });

  it('DATE_SHIFT accepts the match without posting anything', async () => {
    const b = await makeBreak(['A 10.00 01'], ['A 10.00 09']);
    const fix = await propose(b.id);
    await approve(fix.id).expect(200);
    expect(await count('postings WHERE fix_id = $1', [fix.id])).toBe(0);
    expect((await get(`/breaks/${b.id}`)).state).toBe('CLOSED');
  });

  it('MISSING_PAYMENT stays open after the query is approved, and closes when the money arrives', async () => {
    const b = await makeBreak(['A 10.00'], []);
    const fix = await propose(b.id);
    expect(fix.narrative).toMatch(/we expected 10.00 USD with reference A/);
    expect((await approve(fix.id).expect(200)).body.break_state).toBe('APPROVED');
    expect(await get(`/accounts/${b.accountId}/proof`)).toMatchObject({ difference_minor: -1000, proven: true });
    await load(b.accountId, [], [row(b.code, 'A', '10.00', '02')]);
    expect(await get(`/breaks/${b.id}`)).toMatchObject({ state: 'CLOSED', close_reason: 'MATCHED_LATE' });
  });
});

describe('maker-checker', () => {
  it('keeps the maker and checker apart in the API and in the database', async () => {
    const b = await makeBreak(['A 10.00'], ['A 10.00', 'A 10.00']);
    await api().post(`/breaks/${b.id}/fix`).set(u.approver).send({}).expect(403);
    const fix = await propose(b.id);
    await approve(fix.id, u.analyst).expect(403);
    // Someone whose role changed from analyst to approver still can't approve their own fix.
    await pool.query("UPDATE fixes SET proposed_by = (SELECT id FROM users WHERE email = 'app@t.example') WHERE id = $1", [fix.id]);
    expect((await approve(fix.id, u.approver).expect(403)).body.error.code).toBe('OWN_PROPOSAL');
    await expect(pool.query("UPDATE fixes SET state = 'APPROVED', decided_by = proposed_by WHERE id = $1", [fix.id])).rejects.toThrow(/maker_is_not_checker/);
    await approve(fix.id, u.approver2).expect(200);
  });

  it('posts once when two approvers click together', async () => {
    const b = await makeBreak(['A 100.00'], ['A 90.00']);
    const fix = await propose(b.id);
    const results = await Promise.all([approve(fix.id), approve(fix.id, u.approver2), approve(fix.id), approve(fix.id, u.approver2)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await count('postings WHERE fix_id = $1', [fix.id])).toBe(2);
    expect(await count("ledger_entries WHERE entry_type = 'CORRECTION' AND account_id = $1", [b.accountId])).toBe(1);
  });

  it('accepts one proposal when several arrive together', async () => {
    const b = await makeBreak(['A 100.00'], ['A 90.00']);
    const all = await Promise.all([1, 2, 3].map(() => api().post(`/breaks/${b.id}/fix`).set(u.analyst).send({})));
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('sends a rejected fix back to open, with a reason', async () => {
    const b = await makeBreak(['A 100.00'], ['A 90.00']);
    const fix = await propose(b.id);
    await api().post(`/fixes/${fix.id}/reject`).set(u.approver).send({}).expect(400);
    await api().post(`/fixes/${fix.id}/reject`).set(u.approver).send({ reason: 'Ask the bank first' }).expect(200);
    expect(await get(`/breaks/${b.id}`)).toMatchObject({ state: 'OPEN' });
    expect((await propose(b.id, { queryBank: true })).kind).toBe('QUERY_BANK');
  });

  it('cancels a proposal when new data changes the break', async () => {
    const b = await makeBreak(['A 900.00'], []);
    const fix = await propose(b.id);
    await load(b.accountId, [], [row(b.code, 'A', '500.00')]);
    await approve(fix.id).expect(409);
    expect(await get(`/breaks/${b.id}`)).toMatchObject({ state: 'OPEN', type: 'WRONG_AMOUNT', diff_minor: -40000 });
  });

  it('refuses postings that do not balance', async () => {
    const fix = (await pool.query('SELECT max(id) AS id FROM fixes')).rows[0].id;
    await expect(pool.query("INSERT INTO postings (fix_id, gl_account, amount_minor, currency) VALUES ($1, 'ONE_LEG', 5, 'USD')", [fix])).rejects.toThrow(/do not balance/);
  });
});

describe('lists, stats and limits', () => {
  it('pages through every break once', async () => {
    const seen: number[] = [];
    let cursor: number | null = null;
    do {
      const page: { items: Array<{ id: number }>; nextCursor: number | null } = await get(`/breaks?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(await count('breaks'));
    await api().get('/breaks?state=NOPE').set(u.analyst).expect(400);
  });

  it('serves stats from the cache and refreshes them after a change', async () => {
    const read = () => api().get('/stats').set(u.analyst).expect(200);
    await read();
    const hit = await read();
    expect(hit.headers['x-cache']).toBe('hit');
    const b = await makeBreak(['A 100.00'], ['A 90.00']);
    const fresh = await read();
    expect(fresh.headers['x-cache']).toBe('miss');
    const open = (s: { by_account: Array<{ open: number }> }) => s.by_account.reduce((t, a) => t + a.open, 0);
    expect(open(fresh.body)).toBe(open(hit.body) + 1);
    await propose(b.id);
    expect((await read()).body.awaiting_approval).toBe(fresh.body.awaiting_approval + 1);
  });

  it('limits each caller separately, even when requests arrive together', async () => {
    const limit = rateLimit('test', 5, (req) => String(req.headers['x-who']));
    const small = express().get('/', limit, (_req, res) => { res.send('ok'); });
    small.use(((err, _req, res, _next) => { res.sendStatus((err as AppError).status); }) as ErrorRequestHandler);
    const hit = (who: string) => request(small).get('/').set('x-who', who);
    const burst = await Promise.all(Array.from({ length: 12 }, () => hit('a')));
    expect(burst.filter((r) => r.status === 200)).toHaveLength(5);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(7);
    expect(Number(burst.find((r) => r.status === 429)!.headers['retry-after'])).toBeGreaterThan(0);
    await hit('b').expect(200);
  });
});

describe('alerts and failed jobs', () => {
  it('alerts once per deadline', async () => {
    const b = await makeBreak(['A 100.00'], ['A 90.00']);
    await raiseDeadlineAlerts();
    expect(await count('alerts WHERE subject LIKE $1', [`${b.id}@%`])).toBe(0); // 24 hours left
    await pool.query("UPDATE breaks SET deadline = now() + interval '90 minutes' WHERE id = $1", [b.id]);
    await raiseDeadlineAlerts();
    await raiseDeadlineAlerts();
    expect(await count('alerts WHERE subject LIKE $1', [`${b.id}@%`])).toBe(1);
  });

  it('parks a job that keeps failing, alerts, and lets an admin retry it', async () => {
    worker = startWorker();
    await pool.query(`INSERT INTO outbox (queue, payload) VALUES ('reconcile', '{"accountId":"not-a-number"}')`);
    const dead = await waitFor(async () => (await get('/ops/dead-letter', u.admin)).items[0], 'dead job', 30_000);
    expect(dead).toMatchObject({ queue: 'reconcile', payload: { accountId: 'not-a-number' } });
    await waitFor(async () => (await get('/alerts')).items.some((a: { kind: string }) => a.kind === 'JOB_FAILED'), 'alert');
    await api().post(`/ops/dead-letter/${dead.id}/retry`).set(u.analyst).expect(403);
    await api().post(`/ops/dead-letter/${dead.id}/retry`).set(u.admin).expect(202);
    expect((await get('/ops/dead-letter', u.admin)).items).toEqual([]);
  });

  it('keeps serving when Redis is gone', async () => {
    redis.disconnect();
    const res = await api().get('/stats').set(u.analyst).expect(200);
    expect(res.headers['x-cache']).toBe('off');
    expect(res.body.by_type.length).toBeGreaterThan(0);
  });
});
