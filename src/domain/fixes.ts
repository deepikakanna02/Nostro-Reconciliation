import type { BreakType } from './matching.js';
import { formatMoney } from './money.js';

export type FixKind = 'POST_ENTRY' | 'ACCEPT_MATCH' | 'QUERY_BANK';
export interface SuggestedFix { kind: FixKind; glAccount: string | null; narrative: string }

/** Where the other half of a correcting entry goes. */
const CONTRA: Partial<Record<BreakType, string>> = {
  UNRECORDED_FEE: 'FEE_EXPENSE',
  WRONG_AMOUNT: 'SUSPENSE',
  DUPLICATE: 'CLAIMS_RECEIVABLE',
  UNEXPECTED: 'UNAPPLIED_CASH',
};

export function suggestFix(b: { type: BreakType; reference: string; value_date: string; diff_minor: number; currency: string; bank: string }): SuggestedFix {
  const amount = `${formatMoney(Math.abs(b.diff_minor), b.currency)} ${b.currency}`;
  const post = (narrative: string): SuggestedFix => ({ kind: 'POST_ENTRY', glAccount: CONTRA[b.type]!, narrative });
  switch (b.type) {
    case 'UNRECORDED_FEE': return post(`Book the ${amount} fee taken on ${b.reference}`);
    case 'WRONG_AMOUNT': return post(`Post the ${amount} difference on ${b.reference} to suspense while it is investigated`);
    case 'DUPLICATE': return post(`Record the repeated ${amount} for ${b.reference} as a claim on ${b.bank}`);
    case 'UNEXPECTED': return post(`Hold ${amount} for ${b.reference} in unapplied cash until its owner is found`);
    case 'DATE_SHIFT': return { kind: 'ACCEPT_MATCH', glAccount: null, narrative: `Accept the bank's date for ${b.reference}` };
    case 'MISSING_PAYMENT': return {
      kind: 'QUERY_BANK', glAccount: null,
      narrative: `To ${b.bank}: we expected ${amount} with reference ${b.reference} on ${b.value_date}. It is not on your statement. Please confirm its status.`,
    };
  }
}
