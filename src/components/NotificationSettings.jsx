import { useEffect, useState } from 'react';
import { Bell, Globe, Mail, MessageSquare, Send } from 'lucide-react';
import { supabase } from '../supabaseClient';
import { callNotificationContact } from '../lib/notificationApi';
import { CHANNEL_LABELS, REMINDER_OFFSETS, STATUS_LABELS, browserTimeZone, formatPhone } from '../lib/reminders';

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
  const [defaultsMessage, setDefaultsMessage] = useState(null);
  const [emailMessage, setEmailMessage] = useState(null);
  const [smsMessage, setSmsMessage] = useState(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [phoneStep, setPhoneStep] = useState(settings.phone_verified_at ? 'verified' : 'enter');
  const [phoneInput, setPhoneInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState('');
  const browserZone = browserTimeZone();

  useEffect(() => {
    let active = true;
    callNotificationContact('status').then(({ data }) => { if (active) setService(data || { unavailable: true }); });
    return () => { active = false; };
  }, []);

  const save = async (changes, field, setMessage = setDefaultsMessage) => {
    setSavingField(field); setMessage(null);
    const error = await onSave({ ...settings, ...changes });
    setSavingField('');
    setMessage(error ? { tone: 'error', text: error } : { tone: 'success', text: 'Saved. Scheduled reminders were updated.' });
  };

  const sendTest = async (channel) => {
    const setMessage = channel === 'email' ? setEmailMessage : setSmsMessage;
    setBusy(`test-${channel}`); setMessage(null);
    const { data, error } = await callNotificationContact('send-test', { channel });
    setBusy('');
    if (error || !data?.sent) setMessage({ tone: 'error', text: error || data?.error || 'The test couldn’t be sent.' });
    else setMessage({ tone: 'success', text: channel === 'email' ? `Test email sent to ${email}. It can take a minute to arrive; check spam if it doesn’t.` : 'Test SMS sent. It can take a minute to arrive.' });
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
    setEmailMessage({ tone: 'success', text: `Confirm the change from the link sent to ${value}. Reminders keep going to ${email} until it’s confirmed.` });
  };

  const sendCode = async (event) => {
    event.preventDefault();
    if (!phoneInput.trim() || busy) return;
    setBusy('code'); setSmsMessage(null);
    const { data, error } = await callNotificationContact('send-code', { phone: phoneInput });
    setBusy('');
    if (error) { setSmsMessage({ tone: 'error', text: error }); return; }
    setSentTo(data.phone); setCodeInput(''); setPhoneStep('code');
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
    setPhoneStep('verified'); setPhoneInput(''); setCodeInput('');
    setSmsMessage({ tone: 'success', text: 'Phone number verified. SMS reminders are on.' });
  };

  const removePhone = async () => {
    setBusy('remove'); setSmsMessage(null);
    const { error } = await supabase.rpc('remove_my_phone');
    setBusy('');
    if (error) { setSmsMessage({ tone: 'error', text: 'The phone number couldn’t be removed. Try again.' }); return; }
    onSettingsReplaced({ ...settings, phone_e164: null, phone_verified_at: null, sms_enabled: false, default_channel: 'email' });
    setPhoneStep('enter');
    setSmsMessage({ tone: 'success', text: 'Phone number removed. Pending SMS reminders were cancelled.' });
  };

  const hasPhone = Boolean(settings.phone_e164 && settings.phone_verified_at);
  const smsUnavailable = service && !service.unavailable && !service.sms?.configured;
  const emailUnavailable = service && !service.unavailable && !service.email?.configured;

  return <div className="settings">
    {service?.unavailable && <p className="form-message is-error" role="alert">The notification service isn’t reachable, so phone verification and test messages won’t work. Deploy the notification-contact Edge Function to enable them.</p>}

    <section className="settings-section" aria-labelledby="settings-email-title">
      <div className="settings-row">
        <span className="settings-icon"><Mail size={17} aria-hidden="true" /></span>
        <div className="settings-copy">
          <h3 id="settings-email-title">Email reminders</h3>
          <p>{emailConfirmed ? <>Sent to <strong>{email}</strong></> : <>Confirm <strong>{email}</strong> to receive email reminders.</>}</p>
        </div>
        <Switch checked={settings.email_enabled} labelledBy="settings-email-title" disabled={savingField === 'email'} onChange={(value) => save({ email_enabled: value, default_channel: !value && settings.default_channel === 'both' ? 'sms' : settings.default_channel }, 'email', setEmailMessage)} />
      </div>
      {emailUnavailable && <p className="settings-note">Email delivery isn’t configured on this server yet, so reminders will show as failed until it is.</p>}
      {changingEmail ? <form className="settings-inline-form" onSubmit={changeEmail}>
        <label className="visually-hidden" htmlFor="settings-new-email">New email address</label>
        <input id="settings-new-email" type="email" autoComplete="email" maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="new@example.com" autoFocus />
        <button type="submit" className="button button-primary button-sm" disabled={!newEmail.trim() || busy === 'email'}>{busy === 'email' ? 'Sending…' : 'Send confirmation'}</button>
        <button type="button" className="button button-ghost button-sm" onClick={() => setChangingEmail(false)}>Cancel</button>
      </form> : <div className="settings-actions">
        <button type="button" className="button button-quiet button-sm" onClick={() => sendTest('email')} disabled={!emailConfirmed || busy === 'test-email'}><Send size={14} aria-hidden="true" />{busy === 'test-email' ? 'Sending…' : 'Send test email'}</button>
        <button type="button" className="text-button" onClick={() => { setChangingEmail(true); setEmailMessage(null); }}>Change email address</button>
      </div>}
      <Message value={emailMessage} />
    </section>

    <section className="settings-section" aria-labelledby="settings-sms-title">
      <div className="settings-row">
        <span className="settings-icon"><MessageSquare size={17} aria-hidden="true" /></span>
        <div className="settings-copy">
          <h3 id="settings-sms-title">SMS reminders</h3>
          <p>{hasPhone ? <>Sent to <strong>{formatPhone(settings.phone_e164)}</strong> <span className="verified-badge">Verified</span></> : smsUnavailable ? 'Not available yet.' : 'Add and verify a mobile number to get text reminders.'}</p>
        </div>
        <Switch checked={settings.sms_enabled} labelledBy="settings-sms-title" disabled={!hasPhone || savingField === 'sms'} onChange={(value) => save({ sms_enabled: value, default_channel: value ? settings.default_channel : 'email' }, 'sms', setSmsMessage)} />
      </div>
      {smsUnavailable && !hasPhone && <p className="settings-note">Text reminders aren’t available yet. They can be turned on once an SMS provider is connected to this server.</p>}
      {phoneStep === 'verified' && hasPhone && <div className="settings-actions">
        <button type="button" className="button button-quiet button-sm" onClick={() => sendTest('sms')} disabled={!settings.sms_enabled || busy === 'test-sms'}><Send size={14} aria-hidden="true" />{busy === 'test-sms' ? 'Sending…' : 'Send test SMS'}</button>
        <button type="button" className="text-button" onClick={() => { setPhoneStep('enter'); setSmsMessage(null); }}>Change number</button>
        <button type="button" className="text-button is-danger" onClick={removePhone} disabled={busy === 'remove'}>Remove</button>
      </div>}
      {phoneStep === 'enter' && !smsUnavailable && <form className="settings-inline-form" onSubmit={sendCode}>
        <label className="visually-hidden" htmlFor="settings-phone">Mobile number</label>
        <input id="settings-phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={20} value={phoneInput} onChange={(event) => setPhoneInput(event.target.value)} placeholder={service?.sms?.bangladeshOnly ? '01XXXXXXXXX' : '+8801XXXXXXXXX'} disabled={smsUnavailable} />
        <button type="submit" className="button button-primary button-sm" disabled={!phoneInput.trim() || busy === 'code' || smsUnavailable}>{busy === 'code' ? 'Sending code…' : 'Send code'}</button>
        {hasPhone && <button type="button" className="button button-ghost button-sm" onClick={() => setPhoneStep('verified')}>Cancel</button>}
      </form>}
      {phoneStep === 'code' && <form className="settings-inline-form" onSubmit={confirmCode}>
        <label className="visually-hidden" htmlFor="settings-code">Verification code</label>
        <input id="settings-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={codeInput} onChange={(event) => setCodeInput(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code" autoFocus />
        <button type="submit" className="button button-primary button-sm" disabled={codeInput.length !== 6 || busy === 'confirm'}>{busy === 'confirm' ? 'Verifying…' : 'Verify'}</button>
        <button type="button" className="button button-ghost button-sm" onClick={() => { setPhoneStep(hasPhone ? 'verified' : 'enter'); setSmsMessage(null); }}>Use a different number</button>
      </form>}
      {phoneStep === 'code' && sentTo && <p className="settings-note">Didn’t get it? You can request a new code after a minute.</p>}
      <Message value={smsMessage} />
    </section>

    <section className="settings-section" aria-labelledby="settings-defaults-title">
      <h3 id="settings-defaults-title" className="settings-heading">Defaults for new tasks</h3>
      <div className="settings-grid">
        <div className="field">
          <label className="field-label" htmlFor="settings-default-offset">Remind me</label>
          <select id="settings-default-offset" value={settings.default_offset_minutes == null ? 'none' : String(settings.default_offset_minutes)} disabled={savingField === 'offset'}
            onChange={(event) => save({ default_offset_minutes: event.target.value === 'none' ? null : Number(event.target.value) }, 'offset')}>
            <option value="none">No reminder</option>
            {REMINDER_OFFSETS.map((option) => <option key={option.minutes} value={String(option.minutes)}>{option.label}</option>)}
          </select>
        </div>
        <div className="field">
          <span className="field-label" id="settings-default-channel-label">Send by</span>
          <div className="segmented segmented-sm" role="group" aria-labelledby="settings-default-channel-label">
            {['email', 'sms', 'both'].map((channel) => {
              const allowed = (channel === 'email' || settings.sms_enabled) && (channel === 'sms' || settings.email_enabled);
              return <button key={channel} type="button" aria-pressed={settings.default_channel === channel} disabled={!allowed || savingField === 'channel'} onClick={() => settings.default_channel !== channel && save({ default_channel: channel }, 'channel')}>{CHANNEL_LABELS[channel]}</button>;
            })}
          </div>
        </div>
      </div>
      <p className="settings-note">Applied when you add a task with a due time. You can change the reminder on any task.</p>
      <div className="settings-row settings-row-compact">
        <span className="settings-icon"><Globe size={17} aria-hidden="true" /></span>
        <div className="settings-copy"><p>Times in reminders use <strong>{settings.timezone}</strong>.</p></div>
        {settings.timezone !== browserZone && <button type="button" className="button button-quiet button-sm" disabled={savingField === 'timezone'} onClick={() => save({ timezone: browserZone }, 'timezone')}>Use {browserZone}</button>}
      </div>
      <Message value={defaultsMessage} />
    </section>

    {push && <section className="settings-section" aria-labelledby="settings-push-title">
      <div className="settings-row">
        <span className="settings-icon"><Bell size={17} aria-hidden="true" /></span>
        <div className="settings-copy">
          <h3 id="settings-push-title">Browser notifications on this device</h3>
          <p>Optional. Shows a notification in this browser when a task is due.</p>
        </div>
        <Switch checked={push.enabled} labelledBy="settings-push-title" onChange={push.onToggle} />
      </div>
      {push.error && <p className="form-message is-error" role="alert">{push.error}</p>}
    </section>}

    <section className="settings-section" aria-labelledby="settings-history-title">
      <h3 id="settings-history-title" className="settings-heading">Recent reminders</h3>
      {deliveries.length === 0 ? <p className="settings-note">Reminders you schedule appear here with their delivery status.</p>
        : <ul className="delivery-list">
          {deliveries.map((item) => <li key={item.id}>
            <span className={`delivery-status status-${item.status}`}>{STATUS_LABELS[item.status] || item.status}</span>
            <span className="delivery-main">
              <strong>{item.taskTitle || 'Deleted task'}</strong>
              <span>{item.channel === 'sms' ? 'SMS' : 'Email'} · {item.status === 'sent' && item.sent_at ? `sent ${formatWhen(item.sent_at)}` : formatWhen(item.scheduled_at)}{item.recipient ? ` · ${item.recipient}` : ''}</span>
              {item.last_error && ['failed', 'pending', 'cancelled'].includes(item.status) && <span className="delivery-error">{item.last_error}</span>}
            </span>
          </li>)}
        </ul>}
    </section>
  </div>;
}
