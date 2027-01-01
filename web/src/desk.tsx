import { useEffect, useState, type ReactNode } from 'react';
import { get, post, setSession, type Session, type User } from './api';
import { Mark } from './landing';
import { art, count, go, useLoad } from './lib';
import { AccountPage, Accounts } from './pages/accounts';
import { Approvals } from './pages/approvals';
import { BreakPage } from './pages/break';
import { Breaks } from './pages/breaks';
import { Files } from './pages/files';
import { Overview } from './pages/overview';
import { System } from './pages/system';

export function Head({ title, img, children }: { title: ReactNode; img: string; children?: ReactNode }) {
  return <header className="head"><img src={img.startsWith('.') ? img : art(img)} alt="" /><div><h1>{title}</h1>{children}</div></header>;
}
export const Trouble = ({ error, retry }: { error?: string; retry?: () => void }) => error ? <p className="trouble" role="alert">{error} {retry && <button className="link" onClick={retry}>Try again</button>}</p> : null;
export const Wait = () => <p className="wait" role="status">Loading…</p>;

const demoLogin = () => get<{ password: string | null }>('/auth/demo').then((d) => d.password, () => null);
export async function signIn(email: string, password: string) { setSession(await post<Session>('/auth/login', { email, password })); }
export { demoLogin };

export function Desk({ route, user }: { route: string; user: User }) {
  const [page, id] = route.split(/-(?=\d+$)/);
  const fixes = useLoad(() => get<{ awaiting_approval: number }>('/stats'), [route], 20_000);
  const links: [string, string, number?][] = [['overview', 'Overview'], ['breaks', 'Breaks'], ['approvals', 'Approvals', fixes.data?.awaiting_approval], ['accounts', 'Accounts'], ['files', 'Files']];
  if (user.role === 'admin') links.push(['system', 'System']);
  useEffect(() => { if (route === 'login') go('overview'); }, [route]);
  return (
    <div className="desk">
      <nav className="deskbar">
        <a className="mark" href="#" aria-label="Nostro home page"><Mark /><span>Nostro</span></a>
        <div className="links">{links.map(([to, name, n]) => <a key={to} href={`#${to}`} aria-current={page === to || (to === 'breaks' && page === 'break') || (to === 'accounts' && page === 'account') ? 'page' : undefined}>{name}{n ? <b>{count(n)}</b> : null}</a>)}</div>
        <Who user={user} />
      </nav>
      <main key={user.id + route}>
        {page === 'overview' ? <Overview /> : page === 'breaks' ? <Breaks /> : page === 'break' && id ? <BreakPage id={Number(id)} user={user} />
          : page === 'approvals' ? <Approvals user={user} /> : page === 'accounts' ? <Accounts /> : page === 'account' && id ? <AccountPage id={Number(id)} />
          : page === 'files' ? <Files user={user} /> : page === 'system' && user.role === 'admin' ? <System />
          : <Head title="Nothing here" img="missing"><p>This page doesn’t exist. <a href="#overview">Go to the overview</a></p></Head>}
      </main>
    </div>
  );
}

/** Who is signed in. On a demo server one click swaps to the other person, so one visitor can play both roles. */
function Who({ user }: { user: User }) {
  const [password, setPassword] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { void demoLogin().then(setPassword); }, []);
  const other = user.role === 'analyst' ? 'approver' : 'analyst';
  return (
    <div className="who">
      <span>Signed in as <b>{user.role}</b></span>
      {password && <button disabled={busy} onClick={async () => { setBusy(true); try { await signIn(`${other}@nostro.example`, password); } catch { /* stay as we are */ } setBusy(false); }}>Switch to {other}</button>}
      <button onClick={() => { setSession(null); go(''); }}>Sign out</button>
    </div>
  );
}
