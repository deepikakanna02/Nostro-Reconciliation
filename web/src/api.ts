export type Role = 'analyst' | 'approver' | 'admin';
export interface User { id: number; email: string; role: Role }
export type BreakType = 'MISSING_PAYMENT' | 'UNEXPECTED' | 'DUPLICATE' | 'UNRECORDED_FEE' | 'WRONG_AMOUNT' | 'DATE_SHIFT';
export type BreakState = 'OPEN' | 'FIX_PROPOSED' | 'APPROVED' | 'CLOSED';
export interface Break {
  id: number; account_id: number; account: string; currency: string; bank: string; type: BreakType; state: BreakState; priority: 'NORMAL' | 'HIGH';
  reference: string; value_date: string; diff_minor: number; cause: string | null; detected_at: string; deadline: string; closed_at: string | null;
}
export interface Item { id: number; value_date: string; reference: string; amount_minor: number }
export interface Fix {
  id: number; kind: string; gl_account: string | null; diff_minor: number; narrative: string; note: string | null; state: string;
  proposed_by: string; proposed_at: string; decided_by: string | null; decided_at: string | null; reason: string | null;
}
export interface BreakDetail extends Break {
  ledger: Item | null; statement: Item | null; fixes: Fix[];
  suggested_fix: { kind: string; glAccount: string | null; narrative: string } | null;
  audit: { at: string; actor: string; action: string; details: Record<string, unknown> | null }[];
}
export interface QueuedFix extends Fix { break_id: number; type: BreakType; priority: string; deadline: string; account: string; currency: string }
export interface AccountLoad { id: number; code: string; currency: string; open: number; high: number; overdue: number; net_diff_minor: number }
export interface Stats {
  rows_read: number; matches: number; awaiting_approval: number; last_run: string | null; computed_at: string;
  by_type: { type: BreakType; state: BreakState; count: number }[]; by_account: AccountLoad[];
}
export interface Account { id: number; code: string; bank: string; currency: string; fee_tolerance_minor: number; date_tolerance_days: number; high_value_minor: number }
export interface Proof {
  id: number; code: string; currency: string; ledger_minor: number; statement_minor: number; difference_minor: number; breaks_minor: number;
  pending_minor: number; unexplained_minor: number; open_breaks: number; ledger_items: number; statement_items: number; pending_items: number; proven: boolean;
}
export interface FileRow { id: string; kind: 'ledger' | 'statement'; filename: string; size_bytes: number; status: string; row_count: number | null; error: string | null; created_at: string; duplicate?: boolean }
export interface Alert { id: number; kind: string; subject: string; message: string; created_at: string }
export interface Page<T> { items: T[]; nextCursor?: number | null }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

// The session lasts as long as the tab. Storage can be blocked, so a copy in memory is the source of truth.
export interface Session { token: string; user: User }
const KEY = 'nostro-session';
let session: Session | null = (() => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null; } catch { return null; } })();
const listeners = new Set<() => void>();
export const getSession = () => session;
export const onSession = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export function setSession(s: Session | null) {
  session = s;
  try { if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY); } catch { /* memory only */ }
  listeners.forEach((f) => f());
}

type Send = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
const send: Send = async (method, path, body) => {
  const headers: Record<string, string> = {};
  if (session) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

function check<T>(status: number, body: unknown): T {
  if (status >= 200 && status < 300) return body as T;
  const e = (body as { error?: { code: string; message: string } } | null)?.error;
  if (status === 401 && session) setSession(null);
  throw new ApiError(status, e?.code ?? 'FAILED', e?.message ?? 'The server did not answer. Try again in a moment.');
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r;
  try { r = await send(method, path, body); } catch { throw new ApiError(0, 'OFFLINE', 'The server could not be reached. Check your connection and try again.'); }
  return check<T>(r.status, r.body);
}
export const get = <T,>(path: string) => call<T>('GET', path);
export const post = <T,>(path: string, body: unknown = {}) => call<T>('POST', path, body);

/** XMLHttpRequest, because fetch can't report upload progress. */
export function uploadFile(kind: 'ledger' | 'statement', file: File, onProgress: (share: number) => void): Promise<FileRow> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/files?kind=${kind}&filename=${encodeURIComponent(file.name.slice(0, 200))}`);
    x.setRequestHeader('Authorization', `Bearer ${session?.token}`);
    x.setRequestHeader('Content-Type', 'text/csv');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onerror = () => reject(new ApiError(0, 'OFFLINE', 'The upload was interrupted. Try again.'));
    x.onload = () => { let b: unknown = null; try { b = JSON.parse(x.responseText); } catch { /* handled below */ } try { resolve(check<FileRow>(x.status, b)); } catch (e) { reject(e); } };
    x.send(file);
  });
}
