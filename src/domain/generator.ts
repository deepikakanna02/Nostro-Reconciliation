/**
 * Makes both sides of a reconciliation with known problems planted, plus the answer key.
 * The same seed always gives the same files. The matching engine never sees the answers.
 */
import { formatMoney } from './money.js';

export interface GeneratorOptions {
  payments: number;
  accounts: Array<{ code: string; currency: string; feeCap: number }>;
  days: number;
  startDate: string;
  breakRate: number;
  /** Also plant overlapping problems that no single rule was written for. */
  hard: boolean;
  seed: number;
}

export const PLANTED = ['missing', 'unexpected', 'duplicate', 'fee', 'wrong_amount', 'date_shift', 'split', 'cut_reference'] as const;
export const PLANTED_HARD = ['fee_and_date_shift', 'cut_reference_and_wrong_amount', 'split_and_fee', 'duplicate_and_date_shift', 'large_fee'] as const;
export type Planted = (typeof PLANTED)[number] | (typeof PLANTED_HARD)[number];

export interface Line { account: string; date: string; reference: string; amount: number; currency: string }
export interface Answer { account: string; reference: string; planted: Planted; daysShifted: number }
export interface Generated { ledger?: Line; statement: Line[]; answer?: Answer }

/** mulberry32: small, fast and repeatable. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10);

export function* generate(o: GeneratorOptions): Generator<Generated> {
  const rnd = random(o.seed);
  const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

  const businessDays: string[] = [];
  for (let d = o.startDate; businessDays.length < o.days; d = addDays(d, 1)) {
    if (![0, 6].includes(new Date(d).getUTCDay())) businessDays.push(d);
  }
  const kinds: readonly Planted[] = o.hard ? [...PLANTED, ...PLANTED_HARD] : PLANTED;

  for (let n = 0; n < o.payments; n++) {
    const acc = o.accounts[n % o.accounts.length]!;
    const date = businessDays[Math.floor((n / o.payments) * businessDays.length)]!;
    // Many small payments and a few very large ones, as in real payment traffic.
    const size = Math.round(10 ** (4 + rnd() * 2.2 + rnd() * 1.8));
    const amount = rnd() < 0.5 ? size : -size;
    const reference = `${pick(['PAY', 'INV', 'FXS', 'TRF'])}${date.slice(2).replaceAll('-', '')}-${String(n).padStart(8, '0')}`;
    const ledger: Line = { account: acc.code, date, reference, amount, currency: acc.currency };
    const s: Line = { ...ledger };
    // Some banks reformat references. This is noise, not a break.
    if (rnd() < 0.1) s.reference = pick([reference.toLowerCase(), reference.replace('-', ' '), `/${reference.replace('-', '/')}`]);
    if (rnd() >= o.breakRate) { yield { ledger, statement: [s] }; continue; }

    const planted = pick(kinds);
    const shifted = () => { const by = int(1, 3); s.date = addDays(date, by); return by; };
    const fee = () => int(Math.ceil(acc.feeCap * 0.05), acc.feeCap);
    const split = (total: number) => {
      const parts = int(2, 3);
      let left = total;
      return Array.from({ length: parts }, (_, i) => {
        const part = i === parts - 1 ? left : Math.trunc(left * (0.2 + rnd() * 0.5));
        left -= part;
        return { ...s, amount: part };
      });
    };
    const wrongAmount = () => { s.amount += (rnd() < 0.5 ? -1 : 1) * Math.max(1, Math.round(size * (0.005 + rnd() * 0.2))); };
    let daysShifted = 0;
    let out: Generated;
    switch (planted) {
      case 'missing': out = { ledger, statement: [] }; break;
      case 'unexpected': out = { statement: [s] }; break;
      case 'duplicate': out = { ledger, statement: [s, { ...s }] }; break;
      case 'fee': s.amount -= fee(); out = { ledger, statement: [s] }; break;
      case 'wrong_amount': wrongAmount(); out = { ledger, statement: [s] }; break;
      case 'date_shift': daysShifted = shifted(); out = { ledger, statement: [s] }; break;
      case 'split': out = { ledger, statement: split(amount) }; break;
      // Cutting the last 2 digits leaves up to 100 payments that share the shorter reference.
      case 'cut_reference': s.reference = reference.slice(0, -2); out = { ledger, statement: [s] }; break;
      case 'fee_and_date_shift': s.amount -= fee(); daysShifted = shifted(); out = { ledger, statement: [s] }; break;
      case 'cut_reference_and_wrong_amount': s.reference = reference.slice(0, -2); wrongAmount(); out = { ledger, statement: [s] }; break;
      case 'split_and_fee': out = { ledger, statement: split(amount - fee()) }; break;
      case 'duplicate_and_date_shift': { const first = { ...s }; daysShifted = shifted(); out = { ledger, statement: [first, s] }; break; }
      case 'large_fee': s.amount -= int(acc.feeCap + 1, acc.feeCap * 2); out = { ledger, statement: [s] }; break;
    }
    if (out.statement.some((l) => l.amount === 0)) { yield { ledger, statement: [{ ...ledger }] }; continue; }
    yield { ...out, answer: { account: acc.code, reference, planted, daysShifted } };
  }
}

export const toCsv = (l: Line) => `${l.account},${l.date},${l.reference},${formatMoney(l.amount, l.currency)},${l.currency}\n`;
export const CSV_HEADER = 'account,value_date,reference,amount,currency\n';
