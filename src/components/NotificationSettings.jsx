import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, Mail, MessageSquare, Send } from 'lucide-react';
import { supabase } from '../supabaseClient';
import { callNotificationContact } from '../lib/notificationApi';
import { CHANNEL_LABELS, REMINDER_OFFSETS, STATUS_LABELS, browserTimeZone, formatPhone } from '../lib/reminders';

const HISTORY_LIMIT = 5;

function Switch({ checked, onChange, disabled, labelledBy }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-labelledby={labelledBy} disabled={disabled} onClick={() => onChange(!checked)}>
    <span className="switch-thumb" aria-hidden="true" />
  </button>;
}

function Message({ value }) {
  if (!value) return null;
  return <p className={`form-message ${value.tone === 'error' ? 'is-error' : 'is-success'}`} role={value.tone === 'error' ? 'alert' : 'status'}>{value.text}</p>;
}

const formatWhen = (value) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function NotificationSettings({ settings, onSave, onSettingsReplaced, email, emailConfirmed, deliveries, push }) {
  const [service, setService] = useState(null);
  const [savingField, setSavingField] = useState('');
  const [savedNote, setSavedNote] = useState(null);
  const [emailMessage, setEmailMessage] = useState(null);
  const [smsMessage, setSmsMessage] = useState(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  // 'idle' (nothing open), 'enter' (typing a number) or 'code' (typing the texted code).
  const [phoneStep, setPhoneStep] = useState('idle');
  const [phoneInput, setPhoneInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [busy, setBusy] = useState('');
  const savedTimer = useRef(null);
  const browserZone = browserTimeZone();

  useEffect(() => {
    let active = true;
    callNotificationContact('status').then(({ data }) => { if (active) setService(data || { unavailable: true }); });
    return () => { active = false; clearTimeout(savedTimer.current); };
  }, []);

  const save = async (changes, field, setMessage) => {
    setSavingField(field); setMessage?.(null); setSavedNote(null);
    const error = await onSave({ ...settings, ...changes });
    setSavingField('');
    if (error) { (setMessage || setSavedNote)({ tone: 'error', text: error }); return; }
    // A quiet confirmation that fades, instead of a banner that stays.
    setSavedNote({ tone: 'success', text: 'Saved' });
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedNote(null), 2500);
  };

  const sendTest = async (channel) => {
    const setMessage = channel === 'email' ? setEmailMessage : setSmsMessage;
    setBusy(`test-${channel}`); setMessage(null);
    const { data, error } = await callNotificationContact('send-test', { channel });
    setBusy('');
    if (error || !data?.sent) setMessage({ tone: 'error', text: error || data?.error || 'The test couldn’t be sent.' });
    else setMessage({ tone: 'success', text: channel === 'email' ? `Test email sent to ${email}. It can take a minute to arrive. Check spam if you don’t see it.` : 'Test text sent. It can take a minute to arrive.' });
  };

  const changeEmail = async (event) => {
    event.preventDefault();
    const value = newEmail.trim();
    if (!value || busy) return;
    setBusy('email'); setEmailMessage(null);
    const { error } = await supabase.auth.updateUser({ email: value }, { emailRedirectTo: window.location.origin });
    setBusy('');
    if (error) { setEmailMessage({ tone: 'error', text: error.message || 'The email address couldn’t be changed.' }); return; }
    setChangingEmail(false); setNewEmail('');
    setEmailMessage({ tone: 'success', text: `Open the link we sent to ${value} to confirm. Until then, reminders keep going to ${email}.` });
  };

  const sendCode = async (event) => {
    event.preventDefault();
    if (!phoneInput.trim() || busy) return;
    setBusy('code'); setSmsMessage(null);
    const { data, error } = await callNotificationContact('send-code', { phone: phoneInput });
    setBusy('');
    if (error) { setSmsMessage({ tone: 'error', text: error }); return; }
    setCodeInput(''); setPhoneStep('code');
    setSmsMessage({ tone: 'success', text: `We texted a 6-digit code to ${data.phone}. It expires in 10 minutes.` });
  };

  const confirmCode = async (event) => {
    event.preventDefault();
    if (!codeInput.trim() || busy) return;
    setBusy('confirm'); setSmsMessage(null);
    const { data, error } = await callNotificationContact('confirm-code', { code: codeInput });
    setBusy('');
    if (error) { setSmsMessage({ tone: 'error', text: error }); return; }
    onSettingsReplaced(data.settings);
    setPhoneStep('idle'); setPhoneInput(''); setCodeInput('');
    setSmsMessage({ tone: 'success', text: 'Number verified. Text reminders are on.' });
  };

  const removePhone = async () => {
    setBusy('remove'); setSmsMessage(null);
    const { error } = await supabase.rpc('remove_my_phone');
    setBusy('');
    if (error) { setSmsMessage({ tone: 'error', text: 'The number couldn’t be removed. Try again.' }); return; }
    onSettingsReplaced({ ...settings, phone_e164: null, phone_verified_at: null, sms_enabled: false, default_channel: 'email' });
    setPhoneStep('idle');
    setSmsMessage({ tone: 'success', text: 'Number removed. Text reminders that were scheduled are cancelled.' });
  };

  const hasPhone = Boolean(settings.phone_e164 && settings.phone_verified_at);
  const smsUnavailable = service && !service.unavailable && !service.sms?.configured;
  const emailUnavailable = service && !service.unavailable && !service.email?.configured;
  const smsComingSoon = smsUnavailable && !hasPhone;
  // Only offer a choice of channel when more than one can actually be used.
  const channelChoice = settings.email_enabled && settings.sms_enabled;
  const recent = deliveries.slice(0, HISTORY_LIMIT);
  const failedCount = recent.filter((item) => item.status === 'failed').length;

  return <div className="settings">
    {service?.unavailable && <p className="form-message is-error" role="alert">Couldn’t reach the reminder service. Your settings still save, but test messages won’t work right now.</p>}

    <section className="settings-section" aria-labelledby="settings-where-title">
      <h3 id="settings-where-title" className="settings-heading">Where to remind you</h3>
      <ul className="channel-list">
        <li className="channel">
          <div className="channel-row">
            <span className="settings-icon"><Mail size={17} aria-hidden="true" /></span>
            <div className="settings-copy">
              <h4 id="settings-email-title">Email reminders</h4>
              <p>{emailConfirmed ? <strong>{email}</strong> : <>Confirm <strong>{email}</strong> first, using the link we emailed you.</>}</p>
            </div>
            <Switch checked={settings.email_enabled} labelledBy="settings-email-title" disabled={savingField === 'email'} onChange={(value) => save({ email_enabled: value, default_channel: !value && settings.default_channel === 'both' ? 'sms' : settings.default_channel }, 'email', setEmailMessage)} />
          </div>
          {emailUnavailable && <p className="channel-note">Email isn’t set up on this server yet, so email reminders can’t be delivered.</p>}
          {changingEmail ? <form className="channel-form" onSubmit={changeEmail}>
            <label className="visually-hidden" htmlFor="settings-new-email">New email address</label>
            <input id="settings-new-email" type="email" autoComplete="email" maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="new@example.com" autoFocus />
            <button type="submit" className="button button-primary button-sm" disabled={!newEmail.trim() || busy === 'email'}>{busy === 'email' ? 'Sending…' : 'Confirm new email'}</button>
            <button type="button" className="button button-ghost button-sm" onClick={() => setChangingEmail(false)}>Cancel</button>
          </form> : <div className="channel-actions">
            {settings.email_enabled && emailConfirmed && <button type="button" className="text-button" onClick={() => sendTest('email')} disabled={busy === 'test-email'}><Send size={13} aria-hidden="true" />{busy === 'test-email' ? 'Sending…' : 'Send test email'}</button>}
            <button type="button" className="text-button text-button-muted" onClick={() => { setChangingEmail(true); setEmailMessage(null); }}>Use a different email</button>
          </div>}
          <Message value={emailMessage} />
        </li>

        <li className="channel">
          <div className="channel-row">
            <span className="settings-icon"><MessageSquare size={17} aria-hidden="true" /></span>
            <div className="settings-copy">
              <h4 id="settings-sms-title">Text message (SMS)</h4>
              <p>{hasPhone ? <><strong>{formatPhone(settings.phone_e164)}</strong> <span className="verified-badge">Verified</span></>
                : smsComingSoon ? 'Text reminders aren’t available yet.' : 'Add your mobile number to get reminders by text.'}</p>
            </div>
            {smsComingSoon ? <span className="soon-badge">Coming soon</span>
              : hasPhone ? <Switch checked={settings.sms_enabled} labelledBy="settings-sms-title" disabled={savingField === 'sms'} onChange={(value) => save({ sms_enabled: value, default_channel: value ? settings.default_channel : 'email' }, 'sms', setSmsMessage)} />
                : phoneStep === 'idle' && <button type="button" className="button button-quiet button-sm" disabled={!service || service.unavailable} onClick={() => { setPhoneStep('enter'); setSmsMessage(null); }}>Add number</button>}
          </div>
          {phoneStep === 'enter' && <form className="channel-form" onSubmit={sendCode}>
            <label className="visually-hidden" htmlFor="settings-phone">Mobile number</label>
            <input id="settings-phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={20} value={phoneInput} onChange={(event) => setPhoneInput(event.target.value)} placeholder={service?.sms?.bangladeshOnly ? '01XXXXXXXXX' : '+8801XXXXXXXXX'} autoFocus />
            <button type="submit" className="button button-primary button-sm" disabled={!phoneInput.trim() || busy === 'code'}>{busy === 'code' ? 'Sending…' : 'Text me a code'}</button>
            <button type="button" className="button button-ghost button-sm" onClick={() => { setPhoneStep('idle'); setSmsMessage(null); }}>Cancel</button>
          </form>}
          {phoneStep === 'code' && <form className="channel-form" onSubmit={confirmCode}>
            <label className="visually-hidden" htmlFor="settings-code">Verification code</label>
            <input id="settings-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={codeInput} onChange={(event) => setCodeInput(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code" autoFocus />
            <button type="submit" className="button button-primary button-sm" disabled={codeInput.length !== 6 || busy === 'confirm'}>{busy === 'confirm' ? 'Checking…' : 'Verify'}</button>
            <button type="button" className="button button-ghost button-sm" onClick={() => { setPhoneStep('enter'); setSmsMessage(null); }}>Change number</button>
          </form>}
          {hasPhone && phoneStep === 'idle' && <div className="channel-actions">
            {settings.sms_enabled && <button type="button" className="text-button" onClick={() => sendTest('sms')} disabled={busy === 'test-sms'}><Send size={13} aria-hidden="true" />{busy === 'test-sms' ? 'Sending…' : 'Send test text'}</button>}
            <button type="button" className="text-button text-button-muted" onClick={() => { setPhoneStep('enter'); setSmsMessage(null); }}>Change number</button>
            <button type="button" className="text-button is-danger" onClick={removePhone} disabled={busy === 'remove'}>Remove</button>
          </div>}
          <Message value={smsMessage} />
        </li>

        {push && <li className="channel">
          <div className="channel-row">
            <span className="settings-icon"><Bell size={17} aria-hidden="true" /></span>
            <div className="settings-copy">
              <h4 id="settings-push-title">Pop-up on this device</h4>
              <p>Only works while this browser is running.</p>
            </div>
            <Switch checked={push.enabled} labelledBy="settings-push-title" onChange={push.onToggle} />
          </div>
          {push.error && <p className="form-message is-error" role="alert">{push.error}</p>}
        </li>}
      </ul>
    </section>

    <section className="settings-section" aria-labelledby="settings-defaults-title">
      <div className="settings-heading-row">
        <h3 id="settings-defaults-title" className="settings-heading">When to remind you</h3>
        {savedNote?.tone === 'success' && <span className="saved-note" role="status">{savedNote.text}</span>}
      </div>
      <div className="default-sentence">
        <label htmlFor="settings-default-offset">Remind me</label>
        <select id="settings-default-offset" value={settings.default_offset_minutes == null ? 'none' : String(settings.default_offset_minutes)} disabled={savingField === 'offset'}
          onChange={(event) => save({ default_offset_minutes: event.target.value === 'none' ? null : Number(event.target.value) }, 'offset')}>
          <option value="none">never (no reminder)</option>
          {REMINDER_OFFSETS.map((option) => <option key={option.minutes} value={String(option.minutes)}>{option.label.toLowerCase()}</option>)}
        </select>
        {channelChoice && <>
          <span id="settings-default-channel-label">by</span>
          <div className="segmented segmented-sm" role="group" aria-labelledby="settings-default-channel-label">
            {['email', 'sms', 'both'].map((channel) => <button key={channel} type="button" aria-pressed={settings.default_channel === channel} disabled={savingField === 'channel'}
              onClick={() => settings.default_channel !== channel && save({ default_channel: channel }, 'channel')}>{CHANNEL_LABELS[channel]}</button>)}
          </div>
        </>}
      </div>
      <p className="settings-note">Used for new tasks that have a due time. You can still change the reminder on each task.</p>
      {settings.timezone !== browserZone && <div className="timezone-hint">
        <p>Reminder times use <strong>{settings.timezone}</strong>, but this device is set to <strong>{browserZone}</strong>.</p>
        <button type="button" className="button button-quiet button-sm" disabled={savingField === 'timezone'} onClick={() => save({ timezone: browserZone }, 'timezone')}>Use {browserZone}</button>
      </div>}
      {savedNote?.tone === 'error' && <Message value={savedNote} />}
    </section>

    <section className="settings-section">
      <details className="history" open={failedCount > 0}>
        <summary>
          <span>Recent reminders</span>
          {failedCount > 0 ? <span className="delivery-status status-failed">{failedCount} failed</span> : recent.length > 0 && <span className="history-count">{recent.length}</span>}
          <ChevronDown size={16} aria-hidden="true" className="history-chevron" />
        </summary>
        {recent.length === 0 ? <p className="settings-note">Nothing yet. Reminders you schedule show up here, with whether they were sent.</p>
          : <ul className="delivery-list">
            {recent.map((item) => <li key={item.id}>
              <span className={`delivery-status status-${item.status}`}>{STATUS_LABELS[item.status] || item.status}</span>
              <span className="delivery-main">
                <strong>{item.taskTitle || 'Deleted task'}</strong>
                <span>{item.channel === 'sms' ? 'Text' : 'Email'} · {item.status === 'sent' && item.sent_at ? `sent ${formatWhen(item.sent_at)}` : formatWhen(item.scheduled_at)}</span>
                {item.last_error && ['failed', 'pending'].includes(item.status) && <span className="delivery-error">{item.last_error}</span>}
              </span>
            </li>)}
          </ul>}
      </details>
    </section>
  </div>;
}
