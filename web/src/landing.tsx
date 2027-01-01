import { useEffect, useRef, useState, type ReactNode } from 'react';
import { art, calm, TYPE_ORDER, TYPES, useScrub, useSession } from './lib';

const FRAMES = 77;
const frame = (i: number, tall = false) => `./art/hero${tall ? '-tall' : ''}/${String(tall ? i - (i % 2) : i).padStart(3, '0')}.webp`; // phones get every other frame
const between = (p: number, a: number, b: number) => Math.max(0, Math.min(1, (p - a) / (b - a)));

/** Text whose words light up one after another. --p on any parent drives it from 0 to 1. */
function Words({ children, from = 0, to = 1 }: { children: string; from?: number; to?: number }) {
  const words = children.split(' ');
  return <>{words.map((w, i) => <span key={i} className="word" style={{ '--a': from + ((to - from) * i) / words.length, '--n': words.length / (to - from) } as React.CSSProperties}>{w} </span>)}</>;
}

/** A camera move between our ledger and the bank's statement, stopping at the pair that disagrees: pre-rendered frames, drawn on a canvas as the page scrolls. */
function Aisle() {
  const section = useRef<HTMLElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const aim = useRef(0);
  useEffect(() => {
    const c = canvas.current!, g = c.getContext('2d')!;
    const images: (HTMLImageElement | undefined)[] = [];
    let shown = -1, at = 0, raf = 0, stopped = false;
    const draw = (i: number) => {
      // Until a frame has loaded, show the nearest one that has.
      for (let d = 0; d < FRAMES; d++) {
        const im = images[i - d] ?? images[i + d];
        if (!im) continue;
        if (shown === i - d && !d) return;
        shown = i;
        const s = Math.max(c.width / im.width, c.height / im.height), w = im.width * s, h = im.height * s;
        g.imageSmoothingQuality = 'high';
        g.drawImage(im, (c.width - w) / 2, (c.height - h) / 2, w, h); return;
      }
    };
    const size = () => { const r = Math.min(devicePixelRatio, 2); c.width = c.clientWidth * r; c.height = c.clientHeight * r; shown = -1; draw(Math.round(at * (FRAMES - 1))); };
    const tick = () => { at += (aim.current - at) * 0.14; draw(Math.round(at * (FRAMES - 1))); raf = requestAnimationFrame(tick); };
    size(); addEventListener('resize', size);
    // Every 8th frame first, so scrolling works early; then fill the gaps.
    const tall = innerHeight > innerWidth;
    const order = calm() ? [0] : [8, 4, 2, 1].flatMap((step) => Array.from({ length: Math.ceil(FRAMES / step) }, (_, i) => i * step)).filter((v, i, a) => a.indexOf(v) === i && !(tall && v % 2));
    let next = 0;
    const pull = () => {
      if (stopped || next >= order.length) return;
      const i = order[next++]!, im = new Image(); im.src = frame(i, tall);
      im.decode().then(() => { images[i] = im; shown = -1; if (calm()) draw(0); }, () => {}).finally(pull);
    };
    for (let k = 0; k < 6; k++) pull();
    if (!calm()) raf = requestAnimationFrame(tick);
    return () => { stopped = true; cancelAnimationFrame(raf); removeEventListener('resize', size); };
  }, []);
  useScrub(section, (p) => {
    aim.current = between(p, 0, 0.62);
    const s = section.current!.style;
    s.setProperty('--title', String(1 - between(p, 0.06, 0.18)));
    s.setProperty('--dim', String(between(p, 0.8, 0.88) * 0.84));
    s.setProperty('--sides', String(between(p, 0.5, 0.6) - between(p, 0.78, 0.83)));
    s.setProperty('--p', String(between(p, 0.83, 0.98)));
  });
  return (
    <section className="aisle" ref={section}>
      <div className="stage">
        <canvas ref={canvas} aria-hidden="true" />
        <div className="veil" />
        <header className="headline">
          <h1>Every Cent,<br />Accounted For</h1>
        </header>
        <p className="sub">We check a bank’s own books against its statements, explain every difference, and prove the rest.</p>
        <p className="label ours">Our ledger</p>
        <p className="label theirs">The bank’s statement</p>
        <p className="tag">Missing from the statement</p>
        <h2 className="inside"><Words to={0.5}>We Don’t Chase Differences.</Words><br /><Words from={0.5}>We Explain Them.</Words></h2>
      </div>
    </section>
  );
}

const STEPS = [
  { img: 'pairs', name: 'Match', text: 'Every line in our ledger looks for its twin on the bank’s statement. Split payments, late dates and cut-off references are paired too. What’s left over is a break.' },
  { img: 'keys', name: 'Approve', text: 'Like a lock that needs two keys, a fix needs two people. One person proposes it, a different person approves it, and the system refuses anyone who tries to be both.' },
  { img: 'scale', name: 'Prove', text: 'For each account, statement minus ledger has to equal the open breaks, to the cent. If anything is left unexplained, the account doesn’t balance and everyone can see it.' },
];

function Approach() {
  const ref = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  useScrub(ref, (p) => { setStep(Math.min(STEPS.length - 1, Math.floor(p * STEPS.length))); ref.current!.style.setProperty('--p', String(p)); });
  return (
    <section className="approach" ref={ref}>
      <div className="stage">
        {STEPS.map((s, i) => <img key={s.img} className={`wash ${i === step ? 'on' : ''}`} src={art(s.img)} alt="" />)}
        <div className="card">{STEPS.map((s, i) => <img key={s.img} className={i <= step ? 'on' : ''} src={art(s.img)} alt="" />)}</div>
        <div className="copy">
          {STEPS.map((s, i) => <div key={s.name} className={i === step ? 'on' : ''}><h2>{s.name}</h2><p>{s.text}</p></div>)}
        </div>
      </div>
    </section>
  );
}

const ALT = ['An empty space outlined in red in a row of banknotes', 'One red-strapped bundle of notes lying on top of a neat grid', 'Two banknotes with the same red serial number', 'A gold coin with a red slice cut away', 'Two stacks of coins, one topped with red coins', 'A clock whose red hand has moved past the black one'];

/** Text scrolls on the left while the pictures on the right wipe over each other. */
function Breaks() {
  const ref = useRef<HTMLElement>(null);
  useScrub(ref, (p) => ref.current!.style.setProperty('--at', String(p * (TYPE_ORDER.length - 1))));
  return (
    <section className="breaks" ref={ref}>
      <div className="pictures" aria-hidden="true">{TYPE_ORDER.map((t, i) => <img key={t} src={art(TYPES[t].art)} alt={ALT[i]} style={{ '--i': i } as React.CSSProperties} />)}</div>
      <div className="chapters">
        {TYPE_ORDER.map((t) => (
          <article key={t}>
            <h2>{TYPES[t].name}</h2>
            <p>{TYPES[t].what}</p>
            <p className="fix">{TYPES[t].fix}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

function Manifesto() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const read = () => { const r = ref.current?.getBoundingClientRect(); if (r) ref.current!.style.setProperty('--p', String(between(innerHeight - r.top, innerHeight * 0.3, innerHeight * 0.55 + r.height * 0.7))); };
    read(); addEventListener('scroll', read, { passive: true }); return () => removeEventListener('scroll', read);
  }, []);
  return (
    <section className="manifesto" ref={ref}>
      <p><Words>Banks keep money at other banks. Each side writes its own version of what happened, and every day the two versions disagree. Somewhere in a million lines, six things go wrong.</Words></p>
    </section>
  );
}

const RESULTS: [string, string][] = [
  ['16,586', 'breaks planted in test data. All of them were caught, with no false alarms.'],
  ['98.3%', 'were also given the right name. On a harder set with overlapping problems, 60.9%.'],
  ['15.9 s', 'to load and match 1,001,501 rows across 200 accounts, with 4 workers.'],
  ['0 of 6,003', 'requests failed when one of the two API servers was killed under load.'],
];

export function Landing() {
  const session = useSession();
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const read = () => bar.current?.style.setProperty('transform', `scaleX(${scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight)})`);
    read(); addEventListener('scroll', read, { passive: true }); return () => removeEventListener('scroll', read);
  }, []);
  const enter: ReactNode = <a className="enter" href={session ? '#overview' : '#login'}>{session ? 'Back to the desk' : 'Open the desk'}</a>;
  return (
    <div className="landing">
      <nav className="topbar">
        <a href="https://github.com/deepikakanna02/Nostro-Reconciliation">Source</a>
        <a className="mark" href="#top" aria-label="Nostro, back to the top" onClick={(e) => { e.preventDefault(); scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' }); }}><Mark />Nostro</a>
        {enter}
      </nav>
      <main>
        <Aisle />
        <Manifesto />
        <Breaks />
        <Approach />
        <section className="results">
          <h2>Measured, Not Promised</h2>
          <dl>{RESULTS.map(([n, t]) => <div key={n}><dt>{n}</dt><dd>{t}</dd></div>)}</dl>
          <p>All data is made up, and every number comes from one 4-core test machine. <a href="https://github.com/deepikakanna02/Nostro-Reconciliation/blob/main/docs/RESULTS.md">How it was measured</a></p>
        </section>
        <section className="last">
          <picture><source media="(orientation: portrait)" srcSet={frame(FRAMES - 1, true)} /><img src={frame(FRAMES - 1)} alt="Two facing stacks of banknotes, equal except for a red part on the bank’s side" /></picture>
          <div><h2>Find the Difference</h2>{enter}</div>
        </section>
      </main>
      <div className="bar" ref={bar} aria-hidden="true" />
    </div>
  );
}

export const Mark = () => <svg className="n" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M11 22V10l10 12V10" fill="none" stroke="currentColor" strokeWidth="2" /></svg>;
