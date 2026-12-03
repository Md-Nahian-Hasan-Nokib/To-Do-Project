import { useState } from 'react';
import { CalendarRange, Check, CloudOff, Eye, EyeOff, ListChecks, Users } from 'lucide-react';
import { supabase } from '../supabaseClient';
import { Brand, ThemeToggle } from './Brand';
import { DayArcIllustration } from './DayArc';

const COPY = {
  signin: { title: 'Welcome back', subtitle: 'Sign in to pick up where you left off.', submit: 'Sign in', busy: 'Signing in…' },
  signup: { title: 'Create your account', subtitle: 'Free, private to you, and ready in a minute.', submit: 'Create account', busy: 'Creating account…' },
  forgot: { title: 'Reset your password', subtitle: 'Enter your account email and we’ll send a secure reset link.', submit: 'Send reset link', busy: 'Sending…' },
  reset: { title: 'Choose a new password', subtitle: 'Use at least 10 characters. You’ll sign in again afterwards.', submit: 'Update password', busy: 'Updating…' },
};

const FEATURES = [
  { icon: ListChecks, text: 'Tasks with due times, priorities, notes and smaller steps' },
  { icon: CalendarRange, text: 'Month and week calendars with drag-to-reschedule' },
  { icon: Users, text: 'Shared spaces for the people you plan with' },
  { icon: CloudOff, text: 'Keeps working offline and syncs when you reconnect' },
];

export default function AuthScreen({ onAuthenticated, initialMode = 'signin', onRecoveryComplete, theme, onToggleTheme }) {
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const chooseMode = (next) => { setMode(next); setError(''); setNotice(''); };
  const submit = async (event) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'signup') {
        if (password.length < 10) throw new Error('Use at least 10 characters for your password.');
        const { data, error: authError } = await supabase.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: window.location.origin } });
        if (authError) throw authError;
        if (data.session) onAuthenticated(data.session);
        else setNotice('Check your email for a confirmation link to finish creating your account.');
      } else if (mode === 'signin') {
        const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
        onAuthenticated(data.session);
      } else if (mode === 'forgot') {
        const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
        if (authError) throw authError;
        setNotice('If an account exists for that email, a password reset link is on its way.');
      } else {
        if (password.length < 10) throw new Error('Use at least 10 characters for your password.');
        const { error: authError } = await supabase.auth.updateUser({ password });
        if (authError) throw authError;
        setNotice('Password updated. You can now sign in with your new password.');
        setPassword(''); await supabase.auth.signOut(); onRecoveryComplete(); setMode('signin');
      }
    } catch (authError) { setError(authError.message || 'That request didn’t go through. Check your details and try again.'); }
    finally { setBusy(false); }
  };

  const copy = COPY[mode];
  const needsLength = mode === 'signup' || mode === 'reset';
  const lengthMet = password.length >= 10;

  return <main className="auth-page">
    <aside className="auth-aside">
      <Brand onDark />
      <div className="auth-aside-body">
        <DayArcIllustration />
        <h2>Plan the day you actually have.</h2>
        <p>Daylight puts your tasks on the clock, so you can see what fits before the evening does.</p>
        <ul className="auth-features">
          {FEATURES.map(({ icon: FeatureIcon, text }) => <li key={text}><FeatureIcon size={17} aria-hidden="true" />{text}</li>)}
        </ul>
      </div>
      <p className="auth-aside-foot">Personal tasks stay private to your account.</p>
    </aside>

    <section className="auth-main">
      <header className="auth-topbar">
        <span className="auth-mobile-brand"><Brand /></span>
        <ThemeToggle theme={theme} onToggle={onToggleTheme} />
      </header>

      <div className="auth-panel" key={mode}>
        <h1>{copy.title}</h1>
        <p className="auth-subtitle">{copy.subtitle}</p>
        <form className="auth-form" onSubmit={submit} noValidate={false}>
          {mode !== 'reset' && <div className="field">
            <label htmlFor="auth-email">Email address</label>
            <input id="auth-email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
          </div>}
          {mode !== 'forgot' && <div className="field">
            <div className="field-label-row">
              <label htmlFor="auth-password">{mode === 'reset' ? 'New password' : 'Password'}</label>
              {mode === 'signin' && <button type="button" className="text-button" onClick={() => chooseMode('forgot')}>Forgot password?</button>}
            </div>
            <div className="password-input">
              <input id="auth-password" type={showPassword ? 'text' : 'password'} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required minLength={mode === 'signin' ? 1 : 10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === 'signin' ? 'Enter your password' : 'At least 10 characters'} aria-describedby={needsLength ? 'password-rule' : undefined} />
              <button type="button" className="password-reveal" onClick={() => setShowPassword((current) => !current)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>
            {needsLength && <p id="password-rule" className={`field-hint ${lengthMet ? 'is-met' : ''}`}>
              <Check size={14} aria-hidden="true" />At least 10 characters{password.length > 0 && !lengthMet ? ` (${10 - password.length} to go)` : ''}
            </p>}
          </div>}
          {error && <p className="form-message is-error" role="alert">{error}</p>}
          {notice && <p className="form-message is-success" role="status">{notice}</p>}
          <button className="button button-primary button-block" type="submit" disabled={busy}>{busy ? copy.busy : copy.submit}</button>
        </form>
        <p className="auth-switch">
          {mode === 'signin' ? <>New to Daylight? <button type="button" className="text-button" onClick={() => chooseMode('signup')}>Create an account</button></>
            : mode === 'signup' ? <>Already have an account? <button type="button" className="text-button" onClick={() => chooseMode('signin')}>Sign in</button></>
            : <button type="button" className="text-button" onClick={() => chooseMode('signin')}>Back to sign in</button>}
        </p>
      </div>

      <footer className="auth-footer"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></footer>
    </section>
  </main>;
}
