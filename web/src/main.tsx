import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource-variable/hanken-grotesk/wght.css';
import './landing.css';
import './desk.css';
import { createRoot } from 'react-dom/client';
import { useEffect } from 'react';
import { Desk } from './desk';
import { Landing } from './landing';
import { useRoute, useSession } from './lib';
import { Login } from './pages/login';

const PUBLIC = new Set(['', 'top']);

function App() {
  const route = useRoute(), session = useSession();
  useEffect(() => { scrollTo(0, 0); }, [route]);
  if (PUBLIC.has(route)) return <Landing />;
  if (!session || route === 'login') return <Login />;
  return <Desk route={route} user={session.user} />;
}

createRoot(document.getElementById('root')!).render(<App />);
