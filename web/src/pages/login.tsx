import { useEffect, useState } from 'react';
import { demoLogin, signIn } from '../desk';
import { Mark } from '../landing';
import { art, go } from '../lib';

export function Login() {
  const [demo, setDemo] = useState<string | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { void demoLogin().then(setDemo); }, []);
  async function enter(email: string, password: string) {
    setBusy(true); setError('');
    try { await signIn(email, password); if (['login', ''].includes(location.hash.slice(1))) go('overview'); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <div className="login">
      <main>
        <a className="mark" href="#"><Mark />Nostro</a>
        <div>
          <h1>Every Fix Takes<br />Two People</h1>
          {demo && <>
            <p>The analyst proposes fixes. The approver decides them. Pick one to look around, and swap whenever you like.</p>
            <div className="keys">
              <button className="solid" disabled={busy} onClick={() => enter('analyst@nostro.example', demo)}>Enter as analyst</button>
              <button disabled={busy} onClick={() => enter('approver@nostro.example', demo)}>Enter as approver</button>
            </div>
            <p className="or">Or sign in with your own account</p>
          </>}
          <form onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void enter(String(f.get('email')), String(f.get('password'))); }}>
            <label>Email<input id="email" name="email" type="email" autoComplete="username" required /></label>
            <label>Password<input id="password" name="password" type="password" autoComplete="current-password" required /></label>
            {error && <p className="trouble" role="alert">{error}</p>}
            <button className={demo ? '' : 'solid'} disabled={busy}>Sign in</button>
          </form>
        </div>
      </main>
      <img src={art('keys')} alt="Two keys, one steel and one red, in one lock" />
    </div>
  );
}
