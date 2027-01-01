import { useState } from 'react';
import { get, post, type Page } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { count, useLoad } from '../lib';

type Counts = Record<'waiting' | 'active' | 'delayed' | 'completed' | 'failed', number>;
interface Dead { id: string; queue: string; error?: string; payload: unknown }
const NAMES: Record<string, string> = { ingest: 'Loading files', reconcile: 'Matching accounts', 'dead-letter': 'Gave up' };

export function System() {
  const { data, error, reload } = useLoad(async () => { const [q, d] = await Promise.all([get<Record<string, Counts>>('/ops/queues'), get<Page<Dead>>('/ops/dead-letter')]); return { q, dead: d.items }; }, [], 5000);
  const [failed, setFailed] = useState('');
  return (
    <>
      <Head title="System" img="date"><p>What the workers are doing right now.</p></Head>
      <Trouble error={error ?? failed} retry={reload} />
      {!data ? !error && <Wait /> : <>
        <div className="scroll"><table><thead><tr><th>Queue</th><th className="num">Waiting</th><th className="num">Running</th><th className="num">Retrying soon</th></tr></thead><tbody>{Object.entries(data.q).map(([n, c]) => <tr key={n}><td>{NAMES[n] ?? n}</td><td className="num">{count(c.waiting)}</td><td className="num">{count(c.active)}</td><td className="num">{count(c.delayed)}</td></tr>)}</tbody></table></div>
        <section><h2>Jobs that ran out of retries</h2>{data.dead.length ? <ul className="alerts">{data.dead.map((j) => <li key={j.id}><span>{NAMES[j.queue] ?? j.queue}: {j.error}</span><button onClick={() => post(`/ops/dead-letter/${j.id}/retry`).then(reload, (e: Error) => setFailed(e.message))}>Run again</button></li>)}</ul> : <p className="empty">None.</p>}</section>
      </>}
    </>
  );
}
