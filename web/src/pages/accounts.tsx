import { useState } from 'react';
import { get, type Account, type Break, type Page, type Proof, type Stats } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { count, go, money, useLoad } from '../lib';
import { BreakTable } from './breaks';

export function Accounts() {
  const { data, error, reload } = useLoad(async () => { const [a, s] = await Promise.all([get<Page<Account>>('/accounts'), get<Stats>('/stats')]); return { accounts: a.items, load: new Map(s.by_account.map((x) => [x.id, x])) }; }, []);
  const [q, setQ] = useState('');
  const shown = data?.accounts.filter((a) => `${a.code} ${a.bank}`.toLowerCase().includes(q.trim().toLowerCase())) ?? [];
  return (
    <>
      <Head title="Accounts" img="scale"><p>Our money at other banks. Open one to see whether it proves.</p></Head>
      <div className="filters"><input id="find" type="search" aria-label="Find an account" placeholder="Find an account or bank" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Trouble error={error} retry={reload} />
      {!data ? !error && <Wait /> : shown.length ? <div className="scroll"><table><thead><tr><th>Account</th><th>Bank</th><th>Currency</th><th className="num">Open breaks</th><th className="num">Net difference</th></tr></thead>
        <tbody>{shown.map((a) => { const l = data.load.get(a.id); return <tr key={a.id} onClick={() => go(`account-${a.id}`)}><td><a href={`#account-${a.id}`}>{a.code}</a></td><td>{a.bank}</td><td>{a.currency}</td><td className="num">{count(l?.open ?? 0)}</td><td className="num">{l ? money(l.net_diff_minor, a.currency, true) : '0'}</td></tr>; })}</tbody></table></div> : <p className="empty">No account matches “{q}”.</p>}
    </>
  );
}

export function AccountPage({ id }: { id: number }) {
  const { data, error, reload } = useLoad(async () => {
    const [p, a, b] = await Promise.all([get<Proof>(`/accounts/${id}/proof`), get<Page<Account>>('/accounts'), get<Page<Break>>(`/accounts/${id}/breaks?limit=50`)]);
    return { p, a: a.items.find((x) => x.id === id)!, breaks: b.items };
  }, [id], 20_000);
  if (!data) return error ? <Trouble error={error} retry={reload} /> : <Wait />;
  const { p, a, breaks } = data, m = (v: number) => money(v, p.currency);
  const lines: [string, number, string][] = [
    ['Bank’s statement', p.statement_minor, `${count(p.statement_items)} lines`], ['Less our ledger', p.ledger_minor, `${count(p.ledger_items)} entries`],
    ['Less open breaks', p.breaks_minor, `${count(p.open_breaks)} explained ${p.open_breaks === 1 ? 'difference' : 'differences'}`],
  ];
  if (p.pending_items) lines.push(['Less not matched yet', p.pending_minor, `${count(p.pending_items)} items in progress`]);
  return (
    <>
      <Head title={p.proven ? 'Proven to the cent' : 'Something is unexplained'} img="scale"><p>{a.code} at {a.bank}, in {a.currency}</p></Head>
      <section className={`proof ${p.proven ? 'ok' : 'bad'}`}>
        <dl>{lines.map(([name, v, note]) => <div key={name}><dt>{name}<small>{note}</small></dt><dd>{m(v)}</dd></div>)}
          <div className="total"><dt>Unexplained<small>{p.proven ? 'Every difference has a break that explains it' : 'The matching itself needs a look'}</small></dt><dd>{m(p.unexplained_minor)}</dd></div></dl>
      </section>
      <section><h2>Breaks on this account</h2>{breaks.length ? <BreakTable items={breaks} hideAccount /> : <p className="empty">None. Both sides agree completely.</p>}</section>
    </>
  );
}
