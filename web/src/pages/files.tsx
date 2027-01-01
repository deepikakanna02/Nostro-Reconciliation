import { useState, type DragEvent } from 'react';
import { get, uploadFile, type FileRow, type Page, type User } from '../api';
import { Head, Trouble, Wait } from '../desk';
import { count, useLoad, when } from '../lib';

const STATUS: Record<string, string> = { RECEIVED: 'Loading', PARSED: 'Loaded', FAILED: 'Rejected' };

function Drop({ kind, title, done }: { kind: 'ledger' | 'statement'; title: string; done: () => void }) {
  const [share, setShare] = useState<number | null>(null), [message, setMessage] = useState(''), [error, setError] = useState(''), [over, setOver] = useState(false);
  async function take(file?: File) {
    if (!file) return;
    setError(''); setMessage(''); setShare(0);
    try { const f = await uploadFile(kind, file, setShare); setMessage(f.duplicate ? 'This exact file is already here, so nothing was loaded twice.' : `${file.name} was uploaded. It shows below as soon as it has loaded.`); done(); }
    catch (e) { setError((e as Error).message); }
    setShare(null);
  }
  const drag = (on: boolean) => (e: DragEvent) => { e.preventDefault(); setOver(on); };
  return (
    <div className={`drop ${over ? 'over' : ''}`} onDragOver={drag(true)} onDragLeave={drag(false)} onDrop={(e) => { drag(false)(e); void take(e.dataTransfer.files[0]); }}>
      <h2>{title}</h2><p>Drop a CSV here, or choose one.</p>
      <label className="button">{share === null ? 'Choose a file' : `Uploading ${Math.round(share * 100)}%`}<input id={`file-${kind}`} type="file" accept=".csv,text/csv" disabled={share !== null} onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} /></label>
      {share !== null && <i style={{ '--w': share } as React.CSSProperties} />}
      {message && <p className="said" role="status">{message}</p>}<Trouble error={error} />
    </div>
  );
}

export function Files({ user }: { user: User }) {
  const { data, error, reload } = useLoad(() => get<Page<FileRow>>('/files'), [], 4000);
  return (
    <>
      <Head title="Files" img="pairs"><p>One file from each side. One bad row rejects the whole file, so half a day’s payments are never loaded.</p></Head>
      {user.role === 'approver' ? <p className="hint pad">Approvers can’t upload. Switch to the analyst to add files.</p> : <><div className="drops"><Drop kind="ledger" title="Our ledger" done={reload} /><Drop kind="statement" title="Bank’s statement" done={reload} /></div>
        <p className="hint pad">Columns: account, value_date, reference, amount, currency.</p></>}
      <Trouble error={error} retry={reload} />
      {!data ? !error && <Wait /> : data.items.length ? <div className="scroll"><table><thead><tr><th>File</th><th>Side</th><th className="num">Rows</th><th>Status</th><th>Received</th></tr></thead>
        <tbody>{data.items.map((f) => <tr key={f.id}><td>{f.filename}</td><td>{f.kind === 'ledger' ? 'Our ledger' : 'Bank’s statement'}</td><td className="num">{f.row_count === null ? '' : count(f.row_count)}</td><td><span className={`state ${f.status}`}>{STATUS[f.status] ?? f.status}</span>{f.error && <small className="why">{f.error}</small>}</td><td>{when(f.created_at)}</td></tr>)}</tbody></table></div> : <p className="empty">No files yet.</p>}
    </>
  );
}
