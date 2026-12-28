import request from 'supertest';
import { buildApp } from '../src/api/app.js';
import { pool } from '../src/lib/db.js';
import { seedAccounts, seedUser } from '../src/lib/seed.js';

export const app = buildApp();
export const api = () => request(app);
export const PASSWORD = 'correct-horse-1';
export const HEADER = 'account,value_date,reference,amount,currency';
/** Seeded account number 1. Its currency is USD. */
export const USD = 'NOSTRO-USD-0001';

export type Auth = { Authorization: string };

export async function login(email: string): Promise<Auth> {
  const res = await api().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { Authorization: `Bearer ${res.body.token}` };
}

export async function setupUsers() {
  await seedAccounts(8);
  for (const [email, role] of [
    ['admin@t.example', 'admin'], ['ana@t.example', 'analyst'], ['app@t.example', 'approver'], ['app2@t.example', 'approver'],
  ] as const) await seedUser(email, role, PASSWORD);
  return {
    admin: await login('admin@t.example'), analyst: await login('ana@t.example'),
    approver: await login('app@t.example'), approver2: await login('app2@t.example'),
  };
}

export const upload = (auth: Auth, kind: string, rows: string[], header = HEADER) =>
  api().post(`/files?kind=${kind}&filename=${kind}.csv`).set(auth).set('Content-Type', 'text/csv').send([header, ...rows].join('\n'));

export async function waitFor<T>(check: () => Promise<T | undefined | null | false>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const count = async (sql: string, args: unknown[] = []): Promise<number> =>
  Number((await pool.query(`SELECT count(*) AS n FROM ${sql}`, args)).rows[0].n);
