import { useState } from 'react';
import { get, type Page, type QueuedFix, type User } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { due, money, person, TYPES, useLoad } from '../lib';
import { Decide } from './break';

export function Approvals({ user }: { user: User }) {
  const { data, error, reload } = useLoad(() => get<Page<QueuedFix>>('/fixes'), [], 15_000);
  const [said, setSaid] = useState('');
  return (
    <>
      <Head title="Approvals" img="keys"><p>{user.role === 'approver' ? 'Fixes waiting for your key. Nothing is posted until you agree.' : 'Fixes waiting for the second key. An approver decides them.'}</p></Head>
      {said && <p className="said" role="status">{said}</p>}
      <Trouble error={error} retry={reload} />
      {!data ? !error && <Wait /> : data.items.length ? <ul className="queue">{data.items.map((f) => (
        <li key={f.id}>
          <div><h2><a href={`#break-${f.break_id}`}>{TYPES[f.type].name}</a></h2><p className="narrative">{f.narrative}</p><p className="hint">{person(f.proposed_by)} proposed this{f.note && <>: “{f.note}”</>}. {f.account}, due {due(f.deadline)}.</p></div>
          <b className="amount">{f.diff_minor ? money(f.diff_minor, f.currency, true) : 'Date only'} {f.diff_minor ? <small>{f.currency}</small> : null}</b>
          <Decide fix={f} user={user} done={(m) => { setSaid(m); void reload(); }} />
        </li>))}</ul> : <div className="empty"><p>Nothing is waiting.</p><p>{user.role === 'analyst' ? <>Open a <a href="#breaks">break</a> and propose a fix, and it will appear here.</> : 'When an analyst proposes a fix, it will appear here.'}</p></div>}
      {data?.nextCursor && <p className="hint">Showing the 50 oldest. The next ones appear as you decide these.</p>}
    </>
  );
}
