import { describe, expect, it } from 'vitest';
import { classify, duplicateKey, feeBreaks, matchItems, type Item } from '../src/domain/matching.js';

const tol = { feeMinor: 5000, dateDays: 2 };
const all = { ledgerThrough: '2026-12-31', statementThrough: '2026-12-31' };
let id = 0;
const item = (reference: string, amount: number, date = '2026-12-10'): Item => ({ id: ++id, date, reference, amount });

function run(ledger: Item[], statement: Item[], cover = all) {
  const r = matchItems(ledger, statement, tol);
  const keys = new Set(r.matches.flatMap((m) => m.statement.map(duplicateKey)));
  const breaks = [...feeBreaks(r.matches), ...classify(r.openLedger, r.openStatement, keys, cover)];
  return { rules: r.matches.map((m) => m.rule), breaks: breaks.map((b) => [b.type, b.diff]), raw: r };
}

describe('matching rules', () => {
  it('exact', () => expect(run([item('A-1', 100)], [item('A-1', 100)])).toMatchObject({ rules: ['EXACT'], breaks: [] }));
  it('ignores case and punctuation in references', () => expect(run([item('PAY-001', 100)], [item('/pay 001', 100)]).rules).toEqual(['EXACT']));

  it('date tolerance: 2 days match, 3 days are a break', () => {
    expect(run([item('A', 100, '2026-12-10')], [item('A', 100, '2026-12-12')])).toMatchObject({ rules: ['DATE_TOLERANCE'], breaks: [] });
    expect(run([item('A', 100, '2026-12-10')], [item('A', 100, '2026-12-13')])).toMatchObject({ rules: [], breaks: [['DATE_SHIFT', 0]] });
  });

  it('prefers the nearest date', () => {
    const near = item('A', 100, '2026-12-11');
    const r = run([item('A', 100, '2026-12-10')], [item('A', 100, '2026-12-12'), near]);
    expect(r.raw.matches[0]!.statement).toEqual([near]);
  });

  it('fee tolerance matches and still raises the fee, for money in and out', () => {
    expect(run([item('A', 100_000)], [item('A', 97_500)])).toMatchObject({ rules: ['FEE_TOLERANCE'], breaks: [['UNRECORDED_FEE', -2500]] });
    expect(run([item('A', -100_000)], [item('A', -102_500)])).toMatchObject({ rules: ['FEE_TOLERANCE'], breaks: [['UNRECORDED_FEE', -2500]] });
  });

  it('a fee over the cap, or a difference in our favour, is a wrong amount', () => {
    expect(run([item('A', 100_000)], [item('A', 94_999)]).breaks).toEqual([['WRONG_AMOUNT', -5001]]);
    expect(run([item('A', 100_000)], [item('A', 100_001)]).breaks).toEqual([['WRONG_AMOUNT', 1]]);
  });

  it('one ledger entry against 2 or 3 lines, but not 4', () => {
    expect(run([item('A', 100)], [item('A', 60), item('A', 40)]).rules).toEqual(['ONE_TO_MANY']);
    expect(run([item('A', -100)], [item('A', -50), item('A', -30), item('A', -20)]).rules).toEqual(['ONE_TO_MANY']);
    expect(run([item('A', 100_000)], [1, 2, 3, 4].map(() => item('A', 25_000))).rules).toEqual([]);
  });

  it('tries a split before a fee, so a small last part is not booked as a fee', () => {
    expect(run([item('A', 100_000)], [item('A', 99_000), item('A', 1_000)])).toMatchObject({ rules: ['ONE_TO_MANY'], breaks: [] });
  });

  it('cut reference: only with one candidate on each side', () => {
    expect(run([item('PAY261210-00000101', 500)], [item('PAY261210-000001', 500)]).rules).toEqual(['PARTIAL_REFERENCE']);
    expect(run([item('PAY261210-00000101', 500), item('PAY261210-00000102', 500)], [item('PAY261210-000001', 500)]).rules).toEqual([]);
    expect(run([item('PAY261210-00000101', 500)], [item('PAY', 500)]).rules).toEqual([]);
  });

  it('never matches on a blank reference', () => {
    expect(run([item('', 100)], [item('--', 100)])).toMatchObject({ rules: [], breaks: [['MISSING_PAYMENT', -100], ['UNEXPECTED', 100]] });
  });
});

describe('breaks', () => {
  it('missing and unexpected', () => {
    expect(run([item('A', 100)], [item('B', 70)]).breaks).toEqual([['MISSING_PAYMENT', -100], ['UNEXPECTED', 70]]);
  });
  it('duplicate, after an exact match, a fee match or a wrong amount', () => {
    expect(run([item('A', 100)], [item('A', 100), item('A', 100)]).breaks).toEqual([['DUPLICATE', 100]]);
    expect(run([item('A', 9000)], [item('A', 8000), item('A', 8000)]).breaks).toEqual([['UNRECORDED_FEE', -1000], ['DUPLICATE', 8000]]);
    expect(run([item('A', 9000)], [item('A', 9500), item('A', 9500)]).breaks).toEqual([['WRONG_AMOUNT', 500], ['DUPLICATE', 9500]]);
  });
  it('waits until the other side has been loaded that far', () => {
    const cover = { ledgerThrough: '2026-12-09', statementThrough: '2026-12-09' };
    expect(run([item('A', 100)], [item('B', 70)], cover).breaks).toEqual([]);
  });
});

describe('for random inputs', () => {
  it('uses each item once and explains the whole difference', () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 500; round++) {
      const make = () => Array.from({ length: rnd(12) }, () => item(['A', 'B', 'PAY12345678', 'PAY123456', ''][rnd(5)]!, (rnd(9) + 1) * 1000 * (rnd(4) ? 1 : -1), `2026-12-${10 + rnd(6)}`));
      const [ledger, statement] = [make(), make()];
      const { raw } = run(ledger, statement);
      const seen = [...raw.matches.flatMap((m) => [m.ledger, ...m.statement]), ...raw.openLedger, ...raw.openStatement].map((i) => i.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBe(ledger.length + statement.length);

      const total = (xs: Item[]) => xs.reduce((n, i) => n + i.amount, 0);
      const keys = new Set(raw.matches.flatMap((m) => m.statement.map(duplicateKey)));
      const breaks = [...feeBreaks(raw.matches), ...classify(raw.openLedger, raw.openStatement, keys, all)];
      expect(breaks.reduce((n, b) => n + b.diff, 0)).toBe(total(statement) - total(ledger));
    }
  });
});
