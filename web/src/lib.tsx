import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { getSession, onSession, type BreakState, type BreakType } from './api';

// --- money and dates -----------------------------------------------------------
const EXP: Record<string, number> = { JPY: 0, KWD: 3 };
export function money(minor: number, currency: string, sign = false): string {
  const e = EXP[currency] ?? 2;
  const digits = String(Math.abs(minor)).padStart(e + 1, '0'); // digits only, so no float is ever involved
  const whole = (e ? digits.slice(0, -e) : digits).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${minor < 0 ? '−' : sign && minor > 0 ? '+' : ''}${whole}${e ? `.${digits.slice(-e)}` : ''}`;
}
export const count = (n: number) => n.toLocaleString('en-US');
export const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function due(iso: string): string {
  const h = (new Date(iso).getTime() - Date.now()) / 3.6e6;
  const a = Math.abs(h); const t = a < 1 ? `${Math.max(1, Math.round(a * 60))} min` : a < 48 ? `${Math.round(a)} h` : `${Math.round(a / 24)} days`;
  return h < 0 ? `${t} late` : `in ${t}`;
}
export const person = (email: string) => { const name = email.split('@')[0]!; return name[0]!.toUpperCase() + name.slice(1); };

// --- words for the codes the API uses --------------------------------------------
export const TYPES: Record<BreakType, { name: string; many: string; art: string; what: string; fix: string }> = {
  MISSING_PAYMENT: { name: 'Missing payment', many: 'Missing payments', art: 'missing', what: 'Our ledger says the money moved. The bank’s statement has never heard of it.', fix: 'Ask the bank. The break stays open until the money arrives.' },
  UNEXPECTED: { name: 'Unexpected money', many: 'Unexpected money', art: 'unexpected', what: 'The bank shows an amount nobody on our side recorded.', fix: 'Hold it in unapplied cash until its owner is found.' },
  DUPLICATE: { name: 'Duplicate', many: 'Duplicates', art: 'duplicate', what: 'One payment in our books, taken twice at the bank. Same reference, same amount.', fix: 'Claim the second one back.' },
  UNRECORDED_FEE: { name: 'Unrecorded fee', many: 'Unrecorded fees', art: 'fee', what: 'The payment arrived a little short, because a bank on the way kept a slice.', fix: 'Book the slice as a fee expense.' },
  WRONG_AMOUNT: { name: 'Wrong amount', many: 'Wrong amounts', art: 'amount', what: 'Both sides know the payment. They disagree on how much it was.', fix: 'Park the difference in suspense while someone investigates.' },
  DATE_SHIFT: { name: 'Date shift', many: 'Date shifts', art: 'date', what: 'Right amount, right reference, but the bank booked it days later than we did.', fix: 'Accept the bank’s date once a second person agrees.' },
};
export const TYPE_ORDER = Object.keys(TYPES) as BreakType[];
export const STATES: Record<BreakState, string> = { OPEN: 'Open', FIX_PROPOSED: 'Awaiting approval', APPROVED: 'With the bank', CLOSED: 'Closed' };
export const ACTIONS: Record<string, string> = { BREAK_RAISED: 'found the break', FIX_PROPOSED: 'proposed a fix', FIX_APPROVED: 'approved the fix', FIX_REJECTED: 'rejected the fix', BREAK_CLOSED: 'closed the break' };
export const art = (name: string) => `./art/${name}.webp`;

// --- hooks -----------------------------------------------------------------------
export const useSession = () => useSyncExternalStore(onSession, getSession);
const onHash = (f: () => void) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); };
export const useRoute = () => useSyncExternalStore(onHash, () => location.hash.slice(1));
export const go = (route: string) => { location.hash = route; };

/** Loads data, keeps the old data on screen while reloading, and can poll. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], pollMs = 0) {
  const [state, set] = useState<{ data?: T; error?: string }>({});
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try { const data = await load(); if (mine === latest.current) set({ data }); }
    catch (e) { if (mine === latest.current) set((s) => ({ ...s, error: (e as Error).message })); }
  }, deps);
  useEffect(() => {
    void reload();
    if (!pollMs) return () => { latest.current++; };
    const t = setInterval(() => { if (!document.hidden) void reload(); }, pollMs);
    return () => { clearInterval(t); latest.current++; };
  }, [reload, pollMs]);
  return { ...state, reload };
}

export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Calls back with how far the element has been scrolled through: 0 when it reaches the top, 1 when its end reaches the bottom. */
export function useScrub(ref: RefObject<HTMLElement | null>, onProgress: (p: number) => void) {
  const cb = useRef(onProgress); cb.current = onProgress;
  useEffect(() => {
    let queued = 0;
    const read = () => {
      queued = 0; const el = ref.current; if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.bottom < -innerHeight || r.top > innerHeight * 2) return;
      cb.current(Math.max(0, Math.min(1, -r.top / Math.max(1, r.height - innerHeight))));
    };
    const ask = () => { queued ||= requestAnimationFrame(read); };
    ask(); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask);
    return () => { cancelAnimationFrame(queued); removeEventListener('scroll', ask); removeEventListener('resize', ask); };
  }, [ref]);
}
