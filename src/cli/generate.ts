// npm run generate -- --payments 100000 --accounts 40 --days 20 --seed 1 --out data/demo [--hard]
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CSV_HEADER, generate, toCsv } from '../domain/generator.js';
import { seedAccount } from '../lib/accounts.js';

const { values: v } = parseArgs({
  options: {
    payments: { type: 'string', default: '10000' }, accounts: { type: 'string', default: '40' }, days: { type: 'string', default: '20' },
    start: { type: 'string', default: '2026-11-02' }, 'break-rate': { type: 'string', default: '0.05' },
    seed: { type: 'string', default: '1' }, hard: { type: 'boolean', default: false }, out: { type: 'string', default: 'data/generated' },
  },
});

await mkdir(v.out, { recursive: true });
const open = async (name: string, header: string) => {
  const s = createWriteStream(path.join(v.out, name));
  s.write(header);
  return { write: async (text: string) => { if (!s.write(text)) await new Promise((r) => s.once('drain', r)); }, end: () => new Promise<void>((r) => s.end(() => r())) };
};
const ledger = await open('ledger.csv', CSV_HEADER);
const statement = await open('statement.csv', CSV_HEADER);
const answers = await open('answers.csv', 'account,reference,planted,days_shifted\n');
const total = { ledger: 0, statement: 0, planted: 0 };

for (const g of generate({
  payments: Number(v.payments), accounts: Array.from({ length: Number(v.accounts) }, (_, n) => seedAccount(n)), days: Number(v.days),
  startDate: v.start, breakRate: Number(v['break-rate']), hard: v.hard, seed: Number(v.seed),
})) {
  if (g.ledger) { total.ledger++; await ledger.write(toCsv(g.ledger)); }
  for (const l of g.statement) { total.statement++; await statement.write(toCsv(l)); }
  if (g.answer) { total.planted++; await answers.write(`${g.answer.account},${g.answer.reference},${g.answer.planted},${g.answer.daysShifted}\n`); }
}
await Promise.all([ledger.end(), statement.end(), answers.end()]);
console.log(JSON.stringify({ out: v.out, ...total }));
