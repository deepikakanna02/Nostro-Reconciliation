import { useEffect, useState } from 'react';
import { get, type Break, type BreakState, type BreakType, type Page } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { day, due, go, money, STATES, TYPE_ORDER, TYPES } from '../lib';

const remember = (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* not remembered */ } };
const recall = (k: string, other: string) => { try { return sessionStorage.getItem(k) ?? other; } catch { return other; } };

export function BreakTable({ items, hideAccount }: { items: Break[]; hideAccount?: boolean }) {
  return (
    <div className="scroll breaktable"><table>
      <thead><tr><th>Break</th>{!hideAccount && <th className="wide">Account</th>}<th className="wide">Reference</th><th className="wide">Value date</th><th className="num">Difference</th><th>Status</th><th className="wide">Due</th></tr></thead>
      <tbody>{items.map((b) => (
        <tr key={b.id} onClick={() => go(`break-${b.id}`)}>
          <td><a href={`#break-${b.id}`}>{TYPES[b.type].name}</a>{b.priority === 'HIGH' && <em>High value</em>}</td>
          {!hideAccount && <td className="wide">{b.account}</td>}<td className="ref wide">{b.reference}</td><td className="wide">{day(b.value_date)}</td>
          <td className="num">{b.diff_minor ? money(b.diff_minor, b.currency, true) : '0'} <small>{b.currency}</small></td>
          <td><span className={`state ${b.state}`}>{STATES[b.state]}</span></td>
          <td className="wide">{b.state === 'CLOSED' ? '' : <span className={new Date(b.deadline).getTime() < Date.now() ? 'late' : ''}>{due(b.deadline)}</span>}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

export function Breaks() {
  const [state, setState] = useState<BreakState | ''>(() => recall('nostro-state', 'OPEN') as BreakState);
  const [type, setType] = useState<BreakType | ''>(() => recall('nostro-type', '') as BreakType);
  const [high, setHigh] = useState(false);
  const [list, setList] = useState<{ items: Break[]; next: number | null } | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const url = (cursor?: number) => `/breaks?limit=50${state && `&state=${state}`}${type && `&type=${type}`}${high ? '&priority=HIGH' : ''}${cursor ? `&cursor=${cursor}` : ''}`;
  const load = () => {
    let live = true; setError('');
    get<Page<Break>>(url()).then((p) => { if (live) setList({ items: p.items, next: p.nextCursor ?? null }); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [state, type, high]);
  async function more() {
    setBusy(true);
    try { const p = await get<Page<Break>>(url(list!.next!)); setList((l) => ({ items: [...l!.items, ...p.items], next: p.nextCursor ?? null })); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <>
      <Head title={type ? TYPES[type].many : 'Breaks'} img={type ? TYPES[type].art : 'missing'}><p>{type ? TYPES[type].what : 'Every place where our ledger and the bank’s statement disagree.'}</p></Head>
      <div className="filters">
        <div role="group" aria-label="Status">{([['OPEN', 'Open'], ['FIX_PROPOSED', 'Awaiting approval'], ['APPROVED', 'With the bank'], ['CLOSED', 'Closed'], ['', 'All']] as const).map(([v, n]) => <button key={v} aria-pressed={state === v} onClick={() => { setState(v); remember('nostro-state', v); }}>{n}</button>)}</div>
        <select id="type" aria-label="Type of break" value={type} onChange={(e) => { setType(e.target.value as BreakType); remember('nostro-type', e.target.value); }}><option value="">All types</option>{TYPE_ORDER.map((t) => <option key={t} value={t}>{TYPES[t].many}</option>)}</select>
        <label className="check"><input id="high" type="checkbox" checked={high} onChange={(e) => setHigh(e.target.checked)} />High value only</label>
      </div>
      <Trouble error={error} retry={load} />
      {!list ? !error && <Wait /> : list.items.length ? <><BreakTable items={list.items} />{list.next && <button className="more" disabled={busy} onClick={more}>{busy ? 'Loading…' : 'Show more'}</button>}</> : <p className="empty">No breaks match these filters.</p>}
    </>
  );
}
