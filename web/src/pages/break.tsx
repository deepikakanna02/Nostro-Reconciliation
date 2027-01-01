import { useState } from 'react';
import { get, post, type BreakDetail, type Fix, type Item, type User } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { ACTIONS, day, due, money, person, STATES, TYPES, useLoad, when } from '../lib';

const GL: Record<string, string> = { FEE_EXPENSE: 'fee expense', SUSPENSE: 'suspense', CLAIMS_RECEIVABLE: 'claims receivable', UNAPPLIED_CASH: 'unapplied cash' };

function Side({ name, item, currency }: { name: string; item: Item | null; currency: string }) {
  return <div className={item ? '' : 'absent'}><h3>{name}</h3>{item ? <><b>{money(item.amount_minor, currency)}</b><p className="ref">{item.reference}</p><p>{day(item.value_date)}</p></> : <><b>Nothing</b><p>No entry on this side</p></>}</div>;
}

/** Approve or reject a proposal. Used here and in the approvals queue. */
export function Decide({ fix, user, done }: { fix: Fix; user: User; done: (message: string) => void }) {
  const [rejecting, setRejecting] = useState(false), [reason, setReason] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  if (user.role !== 'approver') return <p className="hint">{fix.proposed_by === user.email ? 'You proposed this, so an approver has to decide it.' : 'Waiting for an approver.'}</p>;
  async function decide(what: 'approve' | 'reject') {
    setBusy(true); setError('');
    try {
      const r = await post<{ break_state: string }>(`/fixes/${fix.id}/${what}`, reason ? { reason } : {});
      done(what === 'reject' ? 'Rejected. The break is open again.' : r.break_state === 'CLOSED' ? 'Approved. The break is closed.' : 'Approved. The question is with the bank, and the break stays open until the money arrives.');
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <form className="decide" onSubmit={(e) => { e.preventDefault(); void decide('reject'); }}>
      {rejecting && <label>Why not?<input id={`why-${fix.id}`} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required autoFocus /></label>}
      <div>{rejecting ? <><button className="solid" disabled={busy}>Reject the fix</button><button type="button" onClick={() => { setRejecting(false); setReason(''); }}>Cancel</button></>
        : <><button type="button" className="solid" disabled={busy} onClick={() => decide('approve')}>Approve</button><button type="button" disabled={busy} onClick={() => setRejecting(true)}>Reject</button></>}</div>
      <Trouble error={error} />
    </form>
  );
}

export function BreakPage({ id, user }: { id: number; user: User }) {
  const { data: b, error, reload } = useLoad(() => get<BreakDetail>(`/breaks/${id}`), [id]);
  const [note, setNote] = useState(''), [failed, setFailed] = useState(''), [busy, setBusy] = useState(false), [said, setSaid] = useState('');
  if (!b) return error ? <Trouble error={error} retry={reload} /> : <Wait />;
  const t = TYPES[b.type], pending = b.fixes.find((f) => f.state === 'PROPOSED');
  async function propose(queryBank: boolean) {
    setBusy(true); setFailed('');
    try { await post(`/breaks/${id}/fix`, { ...(note.trim() && { note: note.trim() }), ...(queryBank && { queryBank }) }); setNote(''); setSaid('Proposed. An approver has to agree before anything is posted.'); await reload(); }
    catch (e) { setFailed((e as Error).message); }
    setBusy(false);
  }
  return (
    <>
      <Head title={t.name} img={t.art}><p>{t.what}</p><p className="tags"><span className={`state ${b.state}`}>{STATES[b.state]}</span>{b.priority === 'HIGH' && <em>High value</em>}{b.state !== 'CLOSED' && <span>Due {due(b.deadline)}</span>}<a href={`#account-${b.account_id}`}>{b.account}, {b.bank}</a></p></Head>
      <section className="sides" aria-label="Ledger against statement">
        <Side name="Our ledger" item={b.ledger} currency={b.currency} />
        <div className="gap"><h3>Difference</h3><b>{b.diff_minor ? money(b.diff_minor, b.currency, true) : 'None'}</b><p>{b.diff_minor ? b.currency : 'Only the dates differ'}</p></div>
        <Side name="Bank’s statement" item={b.statement} currency={b.currency} />
      </section>
      <div className="two">
        <section>
          <h2>{pending ? 'Waiting for a decision' : b.state === 'CLOSED' ? 'How it was settled' : b.state === 'APPROVED' ? 'The bank has been asked' : 'The suggested fix'}</h2>
          {said && <p className="said" role="status">{said}</p>}
          {b.suggested_fix && <><p className="narrative">{b.suggested_fix.narrative}</p>{b.suggested_fix.glAccount && <p className="hint">Posts a balanced pair: the nostro account and {GL[b.suggested_fix.glAccount] ?? b.suggested_fix.glAccount}.</p>}
            {user.role === 'analyst' ? <form className="propose" onSubmit={(e) => { e.preventDefault(); void propose(false); }}>
              <label><span>Note for the approver <small>(optional)</small></span><input id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
              <div><button className="solid" disabled={busy}>Propose this fix</button>{b.type !== 'MISSING_PAYMENT' && <button type="button" disabled={busy} onClick={() => propose(true)}>Ask the bank instead</button>}</div>
              <Trouble error={failed} /></form> : <p className="hint">Only an analyst can propose a fix.</p>}</>}
          {[...b.fixes].reverse().map((f) => <div className="past" key={f.id}><p className="narrative">{f.narrative}</p><p className="hint">{person(f.proposed_by)} proposed this{f.note && <>: “{f.note}”</>}.{f.decided_by && <> {person(f.decided_by)} {f.state === 'REJECTED' ? 'rejected' : 'approved'} it{f.reason && <>: “{f.reason}”</>}.</>}</p>
            {f.state === 'PROPOSED' && <Decide fix={f} user={user} done={(m) => { setSaid(m); void reload(); }} />}</div>)}
          {!b.suggested_fix && !b.fixes.length && <p className="hint">It settled itself: the other side of the payment turned up later.</p>}
        </section>
        <section><h2>Everything that happened</h2><ol className="trail">{b.audit.map((a, i) => <li key={i}><b>{a.actor === 'system' ? 'The system' : person(a.actor)}</b> {ACTIONS[a.action] ?? a.action.toLowerCase().replaceAll('_', ' ')}<small>{when(a.at)}</small></li>)}</ol></section>
      </div>
    </>
  );
}
