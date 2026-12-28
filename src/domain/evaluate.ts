import type { BreakType, Rule } from './matching.js';
import { normalise } from './matching.js';
import type { Answer, Planted } from './generator.js';

export interface FoundBreak { account: string; reference: string; type: BreakType }
export interface FoundMatch { account: string; reference: string; rule: Rule }

type Expected = { breakType: BreakType } | { rule: Rule };

/** What a correct system does with each planted problem. */
export function expected(a: Answer, dateToleranceDays: number): Expected {
  const byPlant: Record<Planted, Expected> = {
    missing: { breakType: 'MISSING_PAYMENT' },
    unexpected: { breakType: 'UNEXPECTED' },
    duplicate: { breakType: 'DUPLICATE' },
    fee: { breakType: 'UNRECORDED_FEE' },
    wrong_amount: { breakType: 'WRONG_AMOUNT' },
    date_shift: a.daysShifted <= dateToleranceDays ? { rule: 'DATE_TOLERANCE' } : { breakType: 'DATE_SHIFT' },
    split: { rule: 'ONE_TO_MANY' },
    cut_reference: { rule: 'PARTIAL_REFERENCE' },
    fee_and_date_shift: { breakType: 'UNRECORDED_FEE' },
    cut_reference_and_wrong_amount: { breakType: 'WRONG_AMOUNT' },
    split_and_fee: { breakType: 'UNRECORDED_FEE' },
    duplicate_and_date_shift: { breakType: 'DUPLICATE' },
    large_fee: { breakType: 'UNRECORDED_FEE' },
  };
  return byPlant[a.planted];
}

export interface Tally { planted: number; right: number; wrongType: number; missed: number }
export interface Report {
  /** Planted problems that a person has to act on. */
  breaks: Tally;
  /** Planted differences the rules should settle without a person. */
  autoResolved: Tally;
  byKind: Record<string, Tally & { seenAs: Record<string, number> }>;
  /** Breaks raised on payments with nothing planted. */
  falseAlarms: number;
}

/**
 * right     = raised with the correct type, or settled by the expected rule
 * wrongType = the payment was flagged, but called something else
 * missed    = nothing flagged and the expected rule didn't settle it either
 */
export function evaluate(answers: Answer[], breaks: FoundBreak[], matches: FoundMatch[], dateToleranceDays: number): Report {
  const key = (account: string, ref: string) => `${account}|${normalise(ref)}`;
  const index = <T extends { account: string; reference: string }>(xs: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of xs) { const k = key(x.account, x.reference); const list = m.get(k); if (list) list.push(x); else m.set(k, [x]); }
    return m;
  };
  const breaksBy = index(breaks);
  const matchesBy = index(matches);
  const blank = (): Tally => ({ planted: 0, right: 0, wrongType: 0, missed: 0 });
  const report: Report = { breaks: blank(), autoResolved: blank(), byKind: {}, falseAlarms: 0 };
  const explained = new Set<string>();

  for (const a of answers) {
    const k = key(a.account, a.reference);
    // A cut reference reaches the system in its short form, so look under both.
    const keys = a.planted.startsWith('cut_reference') ? [k, k.slice(0, -2)] : [k];
    keys.forEach((x) => explained.add(x));
    const found = keys.flatMap((x) => breaksBy.get(x) ?? []);
    const rules = (matchesBy.get(k) ?? []).map((m) => m.rule);
    const want = expected(a, dateToleranceDays);
    const right = 'breakType' in want ? found.some((b) => b.type === want.breakType) : rules.includes(want.rule) && found.length === 0;
    const outcome = right ? 'right' : found.length > 0 ? 'wrongType' : 'missed';
    const kind = (report.byKind[a.planted] ??= { ...blank(), seenAs: {} });
    for (const t of [kind, 'breakType' in want ? report.breaks : report.autoResolved]) { t.planted++; t[outcome]++; }
    const seen = found.length ? [...new Set(found.map((b) => b.type))].sort().join('+') : rules.length ? `matched:${rules[0]}` : 'nothing';
    kind.seenAs[seen] = (kind.seenAs[seen] ?? 0) + 1;
  }
  for (const [k, list] of breaksBy) if (!explained.has(k)) report.falseAlarms += list.length;
  return report;
}
