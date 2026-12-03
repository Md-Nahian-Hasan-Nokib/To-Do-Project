// Reminder options and helpers shared by the composer, task details and notification settings.
// The server (sync_task_reminders in supabase/schema.sql) is the source of truth for scheduling;
// computeReminderTime mirrors it so the app can confirm the time straight away.

export const REMINDER_OFFSETS = [
  { minutes: 0, label: 'At the deadline', short: 'At deadline' },
  { minutes: 5, label: '5 minutes before', short: '5 min before' },
  { minutes: 15, label: '15 minutes before', short: '15 min before' },
  { minutes: 30, label: '30 minutes before', short: '30 min before' },
  { minutes: 60, label: '1 hour before', short: '1 hr before' },
  { minutes: 1440, label: '1 day before', short: '1 day before' },
];

export const CHANNEL_LABELS = { email: 'Email', sms: 'SMS', both: 'Email and SMS' };
export const STATUS_LABELS = { pending: 'Scheduled', processing: 'Sending', sent: 'Sent', failed: 'Failed', cancelled: 'Cancelled' };

export const DEFAULT_SETTINGS = {
  email_enabled: true, sms_enabled: false, default_channel: 'email', default_offset_minutes: 15,
  timezone: 'UTC', phone_e164: null, phone_verified_at: null,
};

export const browserTimeZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};

/** Task row -> the value of the reminder <select>: 'none', an offset such as '15', or 'custom'. */
export function reminderChoice(task) {
  if (task.reminder_mode === 'offset' && task.reminder_offset_minutes != null) return String(task.reminder_offset_minutes);
  if (task.reminder_mode === 'custom' && task.reminder_at) return 'custom';
  return 'none';
}

/** Form values -> task columns. `customAt` is a datetime-local string. */
export function reminderColumns(choice, customAt, channel = 'default') {
  if (choice === 'custom' && customAt) return { reminder_mode: 'custom', reminder_offset_minutes: null, reminder_at: new Date(customAt).toISOString(), reminder_channel: channel };
  if (choice !== 'none' && choice !== 'custom' && REMINDER_OFFSETS.some((option) => String(option.minutes) === choice)) {
    return { reminder_mode: 'offset', reminder_offset_minutes: Number(choice), reminder_at: null, reminder_channel: channel };
  }
  return { reminder_mode: 'none', reminder_offset_minutes: null, reminder_at: null, reminder_channel: channel };
}

/** When the reminder will fire for a task, or null. "1 day before" keeps the local clock time. */
export function computeReminderTime(task) {
  if (task.completed) return null;
  if (task.reminder_mode === 'custom') return task.reminder_at ? new Date(task.reminder_at) : null;
  if (task.reminder_mode !== 'offset' || !task.due_at || task.reminder_offset_minutes == null) return null;
  const due = new Date(task.due_at);
  if (task.reminder_offset_minutes === 1440) { const at = new Date(due); at.setDate(at.getDate() - 1); return at; }
  return new Date(due.getTime() - task.reminder_offset_minutes * 60000);
}

/** Channels a task's reminder will use under the user's settings: subset of ['email', 'sms']. */
export function resolveChannels(channel, settings) {
  const preferred = channel === 'default' || !channel ? settings.default_channel : channel;
  return [
    ['email', 'both'].includes(preferred) && settings.email_enabled ? 'email' : null,
    ['sms', 'both'].includes(preferred) && settings.sms_enabled ? 'sms' : null,
  ].filter(Boolean);
}

export function formatReminderTime(date, now = new Date()) {
  const sameDay = date.toDateString() === now.toDateString();
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `today at ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  const day = date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return `${day} at ${time}`;
}

/** Sentence used in toasts after saving a task: describes what the server will do. */
export function scheduleMessage(task, settings, now = new Date()) {
  if (task.reminder_mode === 'none' || task.completed) return null;
  if (task.reminder_mode === 'offset' && !task.due_at) return 'The reminder will start once the task has a due date.';
  const at = computeReminderTime(task);
  if (!at) return null;
  const channels = resolveChannels(task.reminder_channel, settings);
  if (!channels.length) return 'No reminder will be sent: that delivery method is off in notification settings.';
  const reference = Math.max(at.getTime(), task.due_at ? new Date(task.due_at).getTime() : at.getTime());
  if (now.getTime() > reference + 3600000) return 'That reminder time has already passed, so no reminder will be sent.';
  const via = channels.map((channel) => (channel === 'sms' ? 'SMS' : 'email')).join(' and ');
  if (at <= now) return `Your ${via} reminder will be sent within a minute.`;
  return `Your ${via} reminder is scheduled for ${formatReminderTime(at, now)}.`;
}

/** Short label for the task row. */
export function reminderSummary(task) {
  if (task.reminder_mode === 'custom' && task.reminder_at) return formatReminderTime(new Date(task.reminder_at));
  if (task.reminder_mode === 'offset') return REMINDER_OFFSETS.find((option) => option.minutes === task.reminder_offset_minutes)?.short || 'Reminder';
  return null;
}

export const formatPhone = (e164) => (e164 && /^\+8801\d{9}$/.test(e164) ? `+880 ${e164.slice(4, 8)}-${e164.slice(8)}` : e164 || '');
