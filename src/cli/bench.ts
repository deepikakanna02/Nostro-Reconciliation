// npm run bench -- --url http://localhost:8080 --dir data/generated --password <admin password>
// Uploads a generated ledger and statement to a fresh deployment and times each stage.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';

const { values: v } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:8080' }, dir: { type: 'string', default: 'data/generated' },
    user: { type: 'string', default: 'admin@nostro.example' }, password: { type: 'string' }, timeout: { type: 'string', default: '600' },
  },
});
const deadline = Date.now() + Number(v.timeout) * 1000;
const sleep = async (ms: number) => {
  if (Date.now() > deadline) throw new Error(`Not finished after ${v.timeout} s. Are the workers running?`);
  await new Promise((r) => setTimeout(r, ms));
};

async function call<T>(route: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(v.url + route, init);
  if (!res.ok) throw new Error(`${route}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const { token } = await call<{ token: string }>('/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: v.user, password: v.password ?? process.env.SEED_ADMIN_PASSWORD }),
});
const auth = { authorization: `Bearer ${token}` };
interface FileInfo { id: string; status: string; row_count: number; created_at: string; parsed_at: string; error: string | null }
interface Stats { rows_read: number; matches: number; last_run: string; by_type: Array<{ count: number }> }

const before = await call<Stats>('/stats', { headers: auth });
if (before.rows_read > 0) throw new Error('This deployment already has data. The timings need a fresh one.');

async function load(kind: string) {
  const file = path.join(v.dir, `${kind}.csv`);
  const start = performance.now();
  let info = await call<FileInfo>(`/files?kind=${kind}&filename=${kind}.csv`, {
    method: 'POST', headers: { ...auth, 'content-type': 'text/csv' }, body: Readable.toWeb(createReadStream(file)) as ReadableStream, duplex: 'half',
  } as RequestInit);
  const uploadS = (performance.now() - start) / 1000;
  while (info.status === 'RECEIVED') { await sleep(250); info = await call<FileInfo>(`/files/${info.id}`, { headers: auth }); }
  if (info.status === 'FAILED') throw new Error(`${kind}: ${info.error}`);
  const ingestS = (Date.parse(info.parsed_at) - Date.parse(info.created_at)) / 1000;
  return { rows: info.row_count, mb: (await stat(file)).size / 1e6, uploadS, ingestS, parsedAt: Date.parse(info.parsed_at), start };
}
const ledger = await load('ledger');
const statement = await load('statement');
const rows = ledger.rows + statement.rows;

let stats: Stats;
do { await sleep(250); stats = await call<Stats>('/stats', { headers: auth }); } while (stats.rows_read < rows);
const reconcileS = (Date.parse(stats.last_run) - statement.parsedAt) / 1000;
const totalS = (Date.parse(stats.last_run) - (performance.timeOrigin + ledger.start)) / 1000;
const round = (n: number, d = 1) => Number(n.toFixed(d));
console.log(JSON.stringify({
  rows, uploadSeconds: round(ledger.uploadS + statement.uploadS, 2), ingestSeconds: round(ledger.ingestS + statement.ingestS),
  ingestRowsPerSecond: Math.round(rows / (ledger.ingestS + statement.ingestS)),
  reconcileSeconds: round(reconcileS, 2), reconcileRowsPerSecond: Math.round(rows / reconcileS),
  endToEndSeconds: round(totalS), matches: stats.matches, breaks: stats.by_type.reduce((n, t) => n + t.count, 0),
}));
