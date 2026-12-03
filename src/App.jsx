import { useEffect, useState } from 'react';
import { supabase, isConfigured } from './supabaseClient';
import { THEME_KEY } from './lib/taskUtils';
import { BrandMark } from './components/Brand';
import AuthScreen from './components/AuthScreen';
import SetupRequired from './components/SetupRequired';
import TaskWorkspace from './TaskWorkspace';
import './App.css';

function readTheme() {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch { return 'light'; }
}

export default function App() {
  const [theme, setTheme] = useState(readTheme);
  const [session, setSession] = useState(null);
  const [checkingSession, setCheckingSession] = useState(isConfigured);
  const [recoveringPassword, setRecoveringPassword] = useState(false);
  useEffect(() => {
    const inviteToken = new URLSearchParams(window.location.search).get('invite') || new URLSearchParams(window.location.hash.slice(1)).get('invite');
    if (inviteToken && !session) {
      try { window.localStorage.setItem('daylight-pending-workspace-invite', inviteToken); } catch { /* The invite remains in the URL while this page is open. */ }
    }
  }, [session]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121714' : '#f2f3ee');
    try { window.localStorage.setItem(THEME_KEY, theme); } catch { /* Theme still works until the page is closed. */ }
  }, [theme]);
  const toggleTheme = () => setTheme((current) => current === 'light' ? 'dark' : 'light');
  useEffect(() => {
    if (!isConfigured) return undefined;
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => { if (mounted) { setSession(data.session); setCheckingSession(false); } });
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') setRecoveringPassword(true);
      setSession(nextSession);
    });
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);

  if (!isConfigured) return <SetupRequired theme={theme} onToggleTheme={toggleTheme} />;
  if (checkingSession) return <main className="session-loading" role="status"><span className="session-loading-mark"><BrandMark size={44} /></span><span>Opening Daylight…</span></main>;
  if (!session || recoveringPassword) return <AuthScreen onAuthenticated={setSession} initialMode={recoveringPassword ? 'reset' : 'signin'} onRecoveryComplete={() => { setSession(null); setRecoveringPassword(false); }} theme={theme} onToggleTheme={toggleTheme} />;
  return <TaskWorkspace key={session.user.id} session={session} onSignOut={() => supabase.auth.signOut()} theme={theme} onToggleTheme={toggleTheme} />;
}
