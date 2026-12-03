import { Mail, MessageSquare, TriangleAlert } from 'lucide-react';
import { CHANNEL_LABELS, REMINDER_OFFSETS, formatPhone, resolveChannels } from '../lib/reminders';

/**
 * Reminder timing and delivery method controls. Rendered as sibling `.field`s so the composer grid
 * and the narrow task-details column can both lay them out.
 */
export default function ReminderFields({ idPrefix, choice, onChoice, customAt, onCustomAt, channel, onChannel, hasDue, settings, email, onOpenSettings }) {
  const active = choice !== 'none';
  const channels = active ? resolveChannels(channel, settings) : [];
  const smsReady = settings.sms_enabled;
  const needsDue = active && choice !== 'custom' && !hasDue;

  return <>
    <div className="field">
      <label className="field-label" htmlFor={`${idPrefix}-reminder`}>Reminder</label>
      <select id={`${idPrefix}-reminder`} value={choice} onChange={(event) => onChoice(event.target.value)}>
        <option value="none">No reminder</option>
        {REMINDER_OFFSETS.map((option) => <option key={option.minutes} value={String(option.minutes)}>{option.label}</option>)}
        <option value="custom">Custom date and time</option>
      </select>
    </div>
    {choice === 'custom' && <div className="field">
      <label className="field-label" htmlFor={`${idPrefix}-reminder-at`}>Remind me at</label>
      <input id={`${idPrefix}-reminder-at`} type="datetime-local" value={customAt} onChange={(event) => onCustomAt(event.target.value)} />
    </div>}
    {active && <div className="field">
      <label className="field-label" htmlFor={`${idPrefix}-reminder-channel`}>Send by</label>
      <select id={`${idPrefix}-reminder-channel`} value={channel} onChange={(event) => onChannel(event.target.value)}>
        <option value="default">My default ({CHANNEL_LABELS[settings.default_channel] || 'Email'})</option>
        <option value="email">Email</option>
        <option value="sms" disabled={!smsReady}>SMS{smsReady ? '' : ' (add a phone first)'}</option>
        <option value="both" disabled={!smsReady}>Email and SMS{smsReady ? '' : ' (add a phone first)'}</option>
      </select>
    </div>}
    {active && <div className="reminder-destination" role="status">
      {needsDue ? <p className="reminder-warning"><TriangleAlert size={14} aria-hidden="true" />Add a due date, or choose a custom reminder time.</p>
        : channels.length === 0 ? <p className="reminder-warning"><TriangleAlert size={14} aria-hidden="true" />
          This delivery method is turned off. <button type="button" className="text-button" onClick={onOpenSettings}>Notification settings</button></p>
        : <>
          {channels.includes('email') && <p><Mail size={14} aria-hidden="true" /><span>Email: <strong>{email}</strong></span></p>}
          {channels.includes('sms') && <p><MessageSquare size={14} aria-hidden="true" /><span>Phone: <strong>{formatPhone(settings.phone_e164)}</strong></span></p>}
        </>}
    </div>}
  </>;
}
