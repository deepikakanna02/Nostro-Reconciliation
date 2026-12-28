// npm run score -- --answers data/demo/answers.csv
// Compares what the system found (in DATABASE_URL) with the generator's answer key.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { evaluate } from '../domain/evaluate.js';
import type { Answer, Planted } from '../domain/generator.js';
import { pool } from '../lib/db.js';
import { readResults } from '../lib/results.js';

const { values } = parseArgs({ options: { answers: { type: 'string', default: 'data/generated/answers.csv' }, json: { type: 'boolean', default: false } } });
const answers: Answer[] = (await readFile(values.answers, 'utf8')).trim().split('\n').slice(1).map((line) => {
  const [account, reference, planted, days] = line.split(',') as [string, string, Planted, string];
  return { account, reference, planted, daysShifted: Number(days) };
});
const { breaks, matches } = await readResults();
const r = evaluate(answers, breaks, matches, 2);

if (values.json) console.log(JSON.stringify(r));
else {
  const pct = (n: number, of: number) => (of ? `${((100 * n) / of).toFixed(2)}%` : 'n/a');
  const { breaks: b, autoResolved: a } = r;
  console.log(`Breaks:        ${b.planted} planted, ${b.planted - b.missed} caught (${pct(b.planted - b.missed, b.planted)}), ${b.right} with the right type (${pct(b.right, b.planted)}), ${b.missed} missed`);
  console.log(`Auto-resolved: ${a.right} of ${a.planted} settled by the expected rule (${pct(a.right, a.planted)})`);
  console.log(`False alarms:  ${r.falseAlarms}\n`);
  console.table(Object.fromEntries(Object.entries(r.byKind).sort().map(([k, t]) => [k, {
    planted: t.planted, right: t.right, wrongType: t.wrongType, missed: t.missed,
    seenAs: Object.entries(t.seenAs).sort((x, y) => y[1] - x[1]).map(([n, c]) => `${n} ${c}`).join(', '),
  }])));
}
await pool.end();
