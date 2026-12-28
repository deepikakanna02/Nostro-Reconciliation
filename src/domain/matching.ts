/**
 * The matching engine. Pure functions with no database, so every rule can be tested alone.
 * Rules run in order and an item used by one rule is never seen by the next.
 */
export interface Item { id: number; date: string; reference: string; amount: number }
export interface Tolerances { feeMinor: number; dateDays: number }

export type Rule = 'EXACT' | 'DATE_TOLERANCE' | 'ONE_TO_MANY' | 'FEE_TOLERANCE' | 'PARTIAL_REFERENCE';
export interface Match { rule: Rule; ledger: Item; statement: Item[] }

export type BreakType = 'MISSING_PAYMENT' | 'UNEXPECTED' | 'DUPLICATE' | 'UNRECORDED_FEE' | 'WRONG_AMOUNT' | 'DATE_SHIFT';
export interface Break { type: BreakType; ledger?: Item; statement?: Item; diff: number; cause: string }

const DAY_MS = 86_400_000;
const daysApart = (a: Item, b: Item) => Math.abs(Date.parse(a.date) - Date.parse(b.date)) / DAY_MS;

/** Banks change case and punctuation in references, so compare letters and digits only. */
export const normalise = (ref: string) => ref.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Marks an item that has been matched, to spot a second copy of it. */
export const duplicateKey = (i: Pick<Item, 'reference' | 'amount'>) => `${normalise(i.reference)}|${i.amount}`;

const MIN_PARTIAL_LENGTH = 6;
const MAX_SPLIT_CANDIDATES = 12; // keeps the split search small (at most 298 combinations)

interface Group { ledger: Item[]; statement: Item[] }

function groupByReference(ledger: Item[], statement: Item[]): Map<string, Group> {
  const groups = new Map<string, Group>();
  const add = (side: keyof Group, item: Item) => {
    const key = normalise(item.reference);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { ledger: [], statement: [] }));
    g[side].push(item);
  };
  for (const i of ledger) add('ledger', i);
  for (const i of statement) add('statement', i);
  return groups;
}

/** 2 or 3 lines that add up to the target exactly. */
function findSplit(target: number, lines: Item[]): Item[] | undefined {
  const c = lines.slice(0, MAX_SPLIT_CANDIDATES);
  for (let i = 0; i < c.length; i++) {
    for (let j = i + 1; j < c.length; j++) {
      const two = c[i]!.amount + c[j]!.amount;
      if (two === target) return [c[i]!, c[j]!];
      for (let k = j + 1; k < c.length; k++) {
        if (two + c[k]!.amount === target) return [c[i]!, c[j]!, c[k]!];
      }
    }
  }
  return undefined;
}

export function matchItems(ledger: Item[], statement: Item[], tol: Tolerances) {
  const matches: Match[] = [];
  const openL: Item[] = [];
  const openS: Item[] = [];

  for (const [ref, g] of groupByReference(ledger, statement)) {
    if (ref !== '' && g.ledger.length > 0 && g.statement.length > 0) {
      // Pairs each ledger entry with the best line the rule accepts (lowest score wins).
      const oneToOne = (rule: Rule, accepts: (l: Item, s: Item) => boolean, score: (l: Item, s: Item) => number) => {
        g.ledger = g.ledger.filter((l) => {
          let best: Item | undefined;
          for (const s of g.statement) {
            if (accepts(l, s) && (!best || score(l, s) < score(l, best))) best = s;
          }
          if (!best) return true;
          matches.push({ rule, ledger: l, statement: [best] });
          g.statement.splice(g.statement.indexOf(best), 1);
          return false;
        });
      };
      oneToOne('EXACT', (l, s) => l.amount === s.amount && l.date === s.date, () => 0);
      oneToOne('DATE_TOLERANCE', (l, s) => l.amount === s.amount && daysApart(l, s) <= tol.dateDays, daysApart);

      // A split sums to exactly zero difference; a fee is only "close enough". Stronger evidence first.
      g.ledger = g.ledger.filter((l) => {
        const parts = findSplit(l.amount, g.statement.filter((s) => daysApart(l, s) <= tol.dateDays && Math.sign(s.amount) === Math.sign(l.amount)));
        if (!parts) return true;
        matches.push({ rule: 'ONE_TO_MANY', ledger: l, statement: parts });
        g.statement = g.statement.filter((s) => !parts.includes(s));
        return false;
      });
      oneToOne('FEE_TOLERANCE',
        (l, s) => l.date === s.date && l.amount - s.amount > 0 && l.amount - s.amount <= tol.feeMinor,
        (l, s) => l.amount - s.amount);
    }
    openL.push(...g.ledger);
    openS.push(...g.statement);
  }

  // The bank cut the reference short. Only trust it when there is one candidate on each side.
  const byAmount = new Map<number, Item[]>();
  for (const l of openL) byAmount.set(l.amount, [...(byAmount.get(l.amount) ?? []), l]);
  const claims = new Map<Item, Item[]>();
  for (const s of openS) {
    const cut = normalise(s.reference);
    if (cut.length < MIN_PARTIAL_LENGTH) continue;
    const found = (byAmount.get(s.amount) ?? []).filter((l) => {
      const full = normalise(l.reference);
      return full.length > cut.length && full.startsWith(cut) && daysApart(l, s) <= tol.dateDays;
    });
    if (found.length === 1) claims.set(found[0]!, [...(claims.get(found[0]!) ?? []), s]);
  }
  const used = new Set<Item>();
  for (const [l, lines] of claims) {
    if (lines.length !== 1) continue;
    matches.push({ rule: 'PARTIAL_REFERENCE', ledger: l, statement: lines });
    used.add(l).add(lines[0]!);
  }
  return { matches, openLedger: openL.filter((i) => !used.has(i)), openStatement: openS.filter((i) => !used.has(i)) };
}

export interface Coverage { ledgerThrough: string; statementThrough: string }

/**
 * Explains what is left. `matchedKeys` holds duplicateKey() of lines already matched, now or earlier.
 * An item the other side hasn't been loaded far enough to cover is not a break yet.
 */
export function classify(openLedger: Item[], openStatement: Item[], matchedKeys: Set<string>, cover: Coverage): Break[] {
  const breaks: Break[] = [];
  for (const [ref, g] of groupByReference(openLedger, openStatement)) {
    const lines = [...g.statement];
    const paired = new Set<string>();
    for (const l of g.ledger) {
      // Closest amount first: an equal amount can only be here because its date is too far off.
      const s = ref === '' ? undefined : lines.sort((a, b) => Math.abs(a.amount - l.amount) - Math.abs(b.amount - l.amount))[0];
      if (s) {
        lines.splice(lines.indexOf(s), 1);
        paired.add(duplicateKey(s));
        const diff = s.amount - l.amount;
        breaks.push(diff === 0
          ? { type: 'DATE_SHIFT', ledger: l, statement: s, diff, cause: `Bank dated it ${daysApart(l, s)} days ${s.date > l.date ? 'later' : 'earlier'} than our ledger` }
          : { type: 'WRONG_AMOUNT', ledger: l, statement: s, diff, cause: `Same reference, but the bank's amount is ${diff > 0 ? 'higher' : 'lower'} than ours` });
      } else if (l.date <= cover.statementThrough) {
        breaks.push({ type: 'MISSING_PAYMENT', ledger: l, diff: -l.amount, cause: 'In our ledger but not on the bank statement' });
      }
    }
    for (const s of lines) {
      const key = duplicateKey(s);
      if (ref !== '' && (matchedKeys.has(key) || paired.has(key))) {
        breaks.push({ type: 'DUPLICATE', statement: s, diff: s.amount, cause: 'The bank reported this payment more than once' });
      } else if (s.date <= cover.ledgerThrough) {
        breaks.push({ type: 'UNEXPECTED', statement: s, diff: s.amount, cause: 'On the bank statement but not in our ledger' });
      }
    }
  }
  return breaks;
}

/** A fee match still needs someone to book the fee. */
export const feeBreaks = (matches: Match[]): Break[] =>
  matches.filter((m) => m.rule === 'FEE_TOLERANCE').map((m) => ({
    type: 'UNRECORDED_FEE', ledger: m.ledger, statement: m.statement[0]!, diff: m.statement[0]!.amount - m.ledger.amount,
    cause: 'The bank took a fee that our ledger does not show',
  }));
