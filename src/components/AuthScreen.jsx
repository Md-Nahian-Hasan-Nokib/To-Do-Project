import { useEffect, useState } from 'react';
import { ArrowUp, CalendarRange, Check, CloudOff, Eye, EyeOff, ListChecks, MailCheck, Users } from 'lucide-react';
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

const RESEND_COOLDOWN_SECONDS = 60;

// Turns Supabase Auth errors into plain words a person can act on.
function friendlyAuthError(authError) {
  const code = authError?.code || '';
  const text = authError?.message || '';
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(text)) return 'Please confirm your email first. Open the link we sent you, or send a new one below.';
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(text)) return 'That email and password don’t match. Check them and try again, or reset your password.';
  if (code === 'user_already_exists' || code === 'email_exists' || /already (registered|exists)/i.test(text)) return 'An account with this email already exists. Sign in instead, or reset your password.';
  if (code === 'email_address_invalid' || /invalid.*email|email.*invalid/i.test(text)) return 'That email address doesn’t look right. Check it for typos.';
  if (code === 'weak_password' || /password should|weak password/i.test(text)) return 'Choose a stronger password: at least 10 characters, mixing letters and numbers.';
  if (/rate limit|too many/i.test(code + text)) return 'Too many attempts in a short time. Please wait a few minutes and try again.';
  if (code === 'signup_disabled' || /signups not allowed/i.test(text)) return 'New sign-ups are closed right now.';
  if (/error sending|sending.*email|smtp/i.test(text)) return 'We couldn’t send the email just now. Please try again in a few minutes. If it keeps happening, contact the site owner.';
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(text)) return 'Can’t reach the server. Check your internet connection and try again.';
  return text || 'That request didn’t go through. Check your details and try again.';
}

export default function AuthScreen({ onAuthenticated, initialMode = 'signin', onRecoveryComplete, theme, onToggleTheme }) {
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [capsLock, setCapsLock] = useState(false);
  const trackCapsLock = (event) => setCapsLock(Boolean(event.getModifierState?.('CapsLock')));

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const chooseMode = (next) => { setMode(next); setError(''); setNotice(''); setNeedsConfirmation(false); };

  const resendConfirmation = async () => {
    const address = sentTo || email.trim();
    if (!address || cooldown > 0) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      const { error: authError } = await supabase.auth.resend({ type: 'signup', email: address, options: { emailRedirectTo: window.location.origin } });
      if (authError) throw authError;
      setNotice(`A new confirmation link is on its way to ${address}.`);
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (authError) { setError(friendlyAuthError(authError)); }
    finally { setBusy(false); }
  };

  const submit = async (event) => {
    event.preventDefault(); setError(''); setNotice(''); setNeedsConfirmation(false); setBusy(true);
    try {
      if (mode === 'signup') {
        if (password.length < 10) throw new Error('Use at least 10 characters for your password.');
        const address = email.trim();
        const { data, error: authError } = await supabase.auth.signUp({ email: address, password, options: { emailRedirectTo: window.location.origin } });
        if (authError) throw authError;
        if (data.session) onAuthenticated(data.session);
        else { setSentTo(address); setPassword(''); setCooldown(RESEND_COOLDOWN_SECONDS); setMode('check-email'); }
      } else if (mode === 'signin') {
        const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) {
          if (authError.code === 'email_not_confirmed' || /email not confirmed/i.test(authError.message || '')) setNeedsConfirmation(true);
          throw authError;
        }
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
    } catch (authError) { setError(friendlyAuthError(authError)); }
    finally { setBusy(false); }
  };

  const copy = COPY[mode] || COPY.signin;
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
          {FEATURES.map(({ icon: FeatureIcon, text }) => <li key={text}><span className="auth-feature-icon"><FeatureIcon size={16} aria-hidden="true" /></span>{text}</li>)}
        </ul>
      </div>
      <p className="auth-aside-foot">Personal tasks stay private to your account.</p>
    </aside>

    <section className="auth-main">
      <header className="auth-topbar">
        <span className="auth-mobile-brand"><Brand /></span>
        <ThemeToggle theme={theme} onToggle={onToggleTheme} />
      </header>

      {mode === 'check-email' ? <div className="auth-panel" key={mode}>
        <span className="auth-check-icon"><MailCheck size={26} aria-hidden="true" /></span>
        <h1>Check your inbox</h1>
        <p className="auth-subtitle" role="status">Check your email: we sent a confirmation link to <strong>{sentTo}</strong>. Open it to finish creating your account.</p>
        <ul className="auth-tips">
          <li>It usually arrives within a minute.</li>
          <li>Not there? Look in your Spam or Promotions folder.</li>
          <li>The link signs you in on this device automatically.</li>
        </ul>
        {error && <p className="form-message is-error" role="alert">{error}</p>}
        {notice && <p className="form-message is-success">{notice}</p>}
        <button type="button" className="button button-primary button-block" onClick={resendConfirmation} disabled={busy || cooldown > 0}>
          {busy ? 'Sending…' : cooldown > 0 ? `Resend email in ${cooldown}s` : 'Resend email'}
        </button>
        <p className="auth-switch">
          Wrong address? <button type="button" className="text-button" onClick={() => { setEmail(sentTo); chooseMode('signup'); }}>Use a different email</button>
          <span className="auth-switch-sep" aria-hidden="true">·</span>
          <button type="button" className="text-button" onClick={() => { setEmail(sentTo); chooseMode('signin'); }}>Sign in</button>
        </p>
      </div> : <div className="auth-panel" key={mode}>
        <h1>{copy.title}</h1>
        <p className="auth-subtitle">{copy.subtitle}</p>
        <form className="auth-form" onSubmit={submit} noValidate={false}>
          {mode !== 'reset' && <div className="field">
            <label htmlFor="auth-email">Email address</label>
            <input id="auth-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
          </div>}
          {mode !== 'forgot' && <div className="field">
            <div className="field-label-row">
              <label htmlFor="auth-password">{mode === 'reset' ? 'New password' : 'Password'}</label>
              {mode === 'signin' && <button type="button" className="text-button" onClick={() => chooseMode('forgot')}>Forgot password?</button>}
            </div>
            <div className="password-input">
              <input id="auth-password" type={showPassword ? 'text' : 'password'} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required minLength={mode === 'signin' ? 1 : 10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={trackCapsLock} onKeyUp={trackCapsLock} onBlur={() => setCapsLock(false)} placeholder={mode === 'signin' ? 'Enter your password' : 'At least 10 characters'} aria-describedby={needsLength ? 'password-rule' : undefined} />
              <button type="button" className="password-reveal" onClick={() => setShowPassword((current) => !current)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>
            {capsLock && <p className="field-hint is-warning" role="status"><ArrowUp size={14} aria-hidden="true" />Caps Lock is on</p>}
            {needsLength && <p id="password-rule" className={`field-hint ${lengthMet ? 'is-met' : ''}`}>
              <Check size={14} aria-hidden="true" />At least 10 characters{password.length > 0 && !lengthMet ? ` (${10 - password.length} to go)` : ''}
            </p>}
          </div>}
          {error && <p className="form-message is-error" role="alert">{error}</p>}
          {notice && <p className="form-message is-success" role="status">{notice}</p>}
          {needsConfirmation && <button type="button" className="button button-block" onClick={resendConfirmation} disabled={busy || cooldown > 0}>
            {cooldown > 0 ? `Resend confirmation email in ${cooldown}s` : 'Resend confirmation email'}
          </button>}
          <button className={`button button-primary button-block${busy ? ' is-busy' : ''}`} type="submit" disabled={busy} aria-busy={busy}>
            {busy && <span className="button-spinner" aria-hidden="true" />}{busy ? copy.busy : copy.submit}
          </button>
        </form>
        <p className="auth-switch">
          {mode === 'signin' ? <>New to Daylight? <button type="button" className="text-button" onClick={() => chooseMode('signup')}>Create an account</button></>
            : mode === 'signup' ? <>Already have an account? <button type="button" className="text-button" onClick={() => chooseMode('signin')}>Sign in</button></>
            : <button type="button" className="text-button" onClick={() => chooseMode('signin')}>Back to sign in</button>}
        </p>
      </div>}

      <footer className="auth-footer"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></footer>
    </section>
  </main>;
}
