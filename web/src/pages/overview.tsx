import { get, type Alert, type Page, type Stats } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { art, count, go, money, TYPE_ORDER, TYPES, useLoad, when } from '../lib';

export function Overview() {
  const { data: s, error, reload } = useLoad(() => get<Stats>('/stats'), [], 15_000);
  const alerts = useLoad(() => get<Page<Alert>>('/alerts'), [], 30_000);
  if (!s) return error ? <Trouble error={error} retry={reload} /> : <Wait />;
  const open = s.by_type.filter((t) => t.state !== 'CLOSED').reduce((n, t) => n + t.count, 0);
  const closed = s.by_type.reduce((n, t) => n + t.count, 0) - open;
  const sum = (k: 'high' | 'overdue') => s.by_account.reduce((n, a) => n + a[k], 0);
  const types = TYPE_ORDER.map((t) => ({ t, n: s.by_type.filter((x) => x.type === t && x.state !== 'CLOSED').reduce((n, x) => n + x.count, 0) }));
  const most = Math.max(1, ...types.map((x) => x.n));
  const facts: [string, number, string?][] = [['High value', sum('high'), '#breaks'], ['Past deadline', sum('overdue')], ['Awaiting approval', s.awaiting_approval, '#approvals'], ['Closed so far', closed]];
  return (
    <>
      <Head img="./art/hero/079.webp" title={<>{count(open)} open {open === 1 ? 'break' : 'breaks'}</>}>
        <p>{s.rows_read ? <>{count(s.matches)} matches were made from {count(s.rows_read)} rows. {s.last_run && <>Last run {when(s.last_run)}.</>}</> : <>Nothing has been loaded yet. <a href="#files">Upload a ledger and a statement</a> to begin.</>}</p>
      </Head>
      <Trouble error={error} retry={reload} />
      <ul className="facts">{facts.map(([name, n, to]) => <li key={name}>{to ? <a href={to}><b>{count(n)}</b>{name}</a> : <span><b>{count(n)}</b>{name}</span>}</li>)}</ul>
      <section>
        <h2>What went wrong</h2>
        <ul className="types">{types.map(({ t, n }) => (
          <li key={t}><a href="#breaks" onClick={() => { try { sessionStorage.setItem('nostro-type', t); } catch { /* opens unfiltered */ } }}>
            <img src={art(TYPES[t].art)} alt="" /><span>{TYPES[t].many}</span><i style={{ '--w': n / most } as React.CSSProperties} /><b>{count(n)}</b>
          </a></li>))}</ul>
      </section>
      <div className="two">
        <section>
          <h2>Accounts that need attention</h2>
          {s.by_account.length ? <div className="scroll"><table><thead><tr><th>Account</th><th className="num">Open</th><th className="num">High value</th><th className="num">Net difference</th></tr></thead>
            <tbody>{s.by_account.slice(0, 8).map((a) => <tr key={a.id} onClick={() => go(`account-${a.id}`)}><td><a href={`#account-${a.id}`}>{a.code}</a></td><td className="num">{count(a.open)}</td><td className="num">{count(a.high)}</td><td className="num">{money(a.net_diff_minor, a.currency, true)} <small>{a.currency}</small></td></tr>)}</tbody></table></div> : <p className="empty">Every account is clear.</p>}
        </section>
        <section>
          <h2>Alerts</h2>
          {alerts.data?.items.length ? <ul className="alerts">{alerts.data.items.slice(0, 6).map((a) => <li key={a.id}><span>{a.message}</span><small>{when(a.created_at)}</small></li>)}</ul> : <p className="empty">{alerts.error ?? 'No break is close to its deadline, and no job has failed.'}</p>}
        </section>
      </div>
    </>
  );
}
