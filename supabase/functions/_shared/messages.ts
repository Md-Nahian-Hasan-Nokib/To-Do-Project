// Reminder, test and verification message content.

export type ReminderDetails = {
  name: string;
  title: string;
  notes: string;
  dueAt: string | null;
  priority: string;
  workspaceName: string | null;
  timezone: string;
  now: Date;
  taskUrl: string | null;
  settingsUrl: string | null;
};

const PRIORITY_LABEL: Record<string, string> = { high: 'High', normal: 'Normal', low: 'Low' };

export function safeTimeZone(timezone: string): string {
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); return timezone; } catch { return 'UTC'; }
}

const dayKey = (date: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const timeOf = (date: Date, timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);
const zoneLabel = (date: Date, timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(date).find((part) => part.type === 'timeZoneName')?.value || timeZone;

/** "December 5, 2026, at 10:00 AM (GMT+6)" */
export function formatDeadline(iso: string, timezone: string): string {
  const timeZone = safeTimeZone(timezone);
  const date = new Date(iso);
  const day = new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric', year: 'numeric' }).format(date);
  return `${day}, at ${timeOf(date, timeZone)} (${zoneLabel(date, timeZone)})`;
}

/** Relative wording used in subject lines and SMS: "is due in 15 minutes", "is due tomorrow at 9:00 AM". */
export function dueWording(dueAt: string | null, now: Date, timezone: string): string {
  if (!dueAt) return 'has a reminder';
  const timeZone = safeTimeZone(timezone);
  const due = new Date(dueAt);
  const minutes = Math.round((due.getTime() - now.getTime()) / 60000);
  if (minutes < -1) return `was due ${dayKey(due, timeZone) === dayKey(now, timeZone) ? 'today' : 'on ' + new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(due)} at ${timeOf(due, timeZone)}`;
  if (minutes <= 1) return 'is due now';
  if (minutes < 60) return `is due in ${minutes} minutes`;
  const tomorrow = new Date(now.getTime() + 86400000);
  if (dayKey(due, timeZone) === dayKey(now, timeZone)) return `is due today at ${timeOf(due, timeZone)}`;
  if (dayKey(due, timeZone) === dayKey(tomorrow, timeZone)) return `is due tomorrow at ${timeOf(due, timeZone)}`;
  return `is due on ${new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(due)} at ${timeOf(due, timeZone)}`;
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
export const truncate = (value: string, length: number) => (value.length > length ? `${value.slice(0, length - 1).trimEnd()}…` : value);
// Strip line breaks and control characters so task content cannot inject headers or break layout.
export const singleLine = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

export function reminderEmail(details: ReminderDetails) {
  const title = truncate(singleLine(details.title), 160);
  const wording = dueWording(details.dueAt, details.now, details.timezone);
  const deadline = details.dueAt ? formatDeadline(details.dueAt, details.timezone) : null;
  const priority = PRIORITY_LABEL[details.priority] || 'Normal';
  const notes = truncate(details.notes.trim(), 600);
  const name = truncate(singleLine(details.name), 60) || 'there';
  const lead = details.dueAt ? `This is a reminder that your task “${title}” ${wording}.` : `You asked to be reminded about your task “${title}”.`;
  const subject = `Task reminder: ${truncate(title, 90)}`;

  const facts: [string, string][] = [['Task', title]];
  if (deadline) facts.push(['Deadline', deadline]);
  facts.push(['Priority', priority]);
  if (details.workspaceName) facts.push(['Shared space', truncate(singleLine(details.workspaceName), 80)]);

  const text = [
    `Hello ${name},`, '', lead, '', 'Task details:',
    ...facts.map(([label, value]) => `- ${label}: ${value}`),
    ...(notes ? ['', 'Notes:', notes] : []),
    '', details.dueAt ? 'Please make sure to complete your task on time.' : '',
    ...(details.taskUrl ? ['', `Open the task: ${details.taskUrl}`] : []),
    '', '—', 'Daylight',
    ...(details.settingsUrl ? [`Change or turn off reminders: ${details.settingsUrl}`] : []),
  ].join('\n').replace(/\n{3,}/g, '\n\n');

  const factRows = facts.map(([label, value]) => `<tr>
      <td style="padding:8px 0;border-top:1px solid #e2e5dd;color:#64706a;font-size:14px;width:120px;vertical-align:top;">${escapeHtml(label)}</td>
      <td style="padding:8px 0;border-top:1px solid #e2e5dd;color:#1b2420;font-size:14px;font-weight:600;vertical-align:top;${label === 'Priority' && priority === 'High' ? 'color:#b0402c;' : ''}">${escapeHtml(value)}</td>
    </tr>`).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f2f3ee;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b2420;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(lead)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f3ee;">
  <tr><td align="center" style="padding:28px 14px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e2e5dd;border-radius:14px;">
      <tr><td style="padding:22px 26px 0;">
        <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#e2a228;vertical-align:middle;"></span>
        <span style="font-size:15px;font-weight:700;color:#245c4a;vertical-align:middle;margin-left:6px;">Daylight</span>
      </td></tr>
      <tr><td style="padding:18px 26px 6px;">
        <p style="margin:0 0 6px;font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#245c4a;">Task reminder</p>
        <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#1b2420;">${escapeHtml(title)}</h1>
        <p style="margin:0 0 6px;font-size:15px;line-height:1.6;">Hello ${escapeHtml(name)},</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.6;">${escapeHtml(lead)}</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">${factRows}</table>
        ${notes ? `<p style="margin:0 0 6px;font-size:13px;color:#64706a;">Notes</p><p style="margin:0 0 18px;padding:12px 14px;background:#f8f9f5;border-radius:8px;font-size:14px;line-height:1.55;color:#3b4641;">${escapeHtml(notes).replace(/\n/g, '<br>')}</p>` : ''}
        ${details.dueAt ? '<p style="margin:0 0 20px;font-size:15px;line-height:1.6;">Please make sure to complete your task on time.</p>' : ''}
        ${details.taskUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;"><tr><td style="border-radius:9px;background:#245c4a;">
          <a href="${escapeHtml(details.taskUrl)}" style="display:inline-block;padding:12px 20px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:9px;">Open task in Daylight</a>
        </td></tr></table>` : ''}
      </td></tr>
      <tr><td style="padding:16px 26px 22px;border-top:1px solid #e2e5dd;font-size:12.5px;line-height:1.6;color:#64706a;">
        You're receiving this because email reminders are on for your Daylight account. You don't need to sign in to receive them.
        ${details.settingsUrl ? `<br><a href="${escapeHtml(details.settingsUrl)}" style="color:#245c4a;">Change or turn off reminders</a>` : ''}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}

/** Short, plain-ASCII punctuation keeps Latin-script reminders inside a single 160-character SMS. */
export function reminderSms(details: Pick<ReminderDetails, 'title' | 'dueAt' | 'now' | 'timezone'>): string {
  const title = truncate(singleLine(details.title), 70).replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...');
  if (!details.dueAt) return `Daylight reminder: "${title}". Open Daylight to review it.`;
  const wording = dueWording(details.dueAt, details.now, details.timezone);
  return `Task reminder: "${title}" ${wording}.${wording.startsWith('was') ? '' : ' Please complete it on time.'}`;
}

export const verificationSms = (code: string) => `Your Daylight verification code is ${code}. It expires in 10 minutes. If you didn't request it, ignore this message.`;

export function testEmail(name: string, settingsUrl: string | null) {
  const safeName = truncate(singleLine(name), 60) || 'there';
  const subject = 'Daylight test: email reminders are working';
  const text = `Hello ${safeName},\n\nThis is a test from Daylight. Task reminders will arrive at this address at the times you choose.\n${settingsUrl ? `\nNotification settings: ${settingsUrl}\n` : ''}`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:28px 14px;background:#f2f3ee;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b2420;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e5dd;border-radius:14px;"><tr><td style="padding:24px 26px;">
<p style="margin:0 0 14px;font-size:15px;font-weight:700;color:#245c4a;">Daylight</p>
<p style="margin:0 0 10px;font-size:15px;line-height:1.6;">Hello ${escapeHtml(safeName)},</p>
<p style="margin:0 0 10px;font-size:15px;line-height:1.6;">This is a test from Daylight. Task reminders will arrive at this address at the times you choose.</p>
${settingsUrl ? `<p style="margin:14px 0 0;font-size:13px;"><a href="${escapeHtml(settingsUrl)}" style="color:#245c4a;">Notification settings</a></p>` : ''}
</td></tr></table></body></html>`;
  return { subject, html, text };
}

export const testSms = () => 'Daylight test: SMS task reminders are working for this number.';

export function appLinks(taskId?: string) {
  const base = (Deno.env.get('APP_URL') || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) return { taskUrl: null, settingsUrl: null };
  return {
    taskUrl: taskId ? `${base}/?task=${encodeURIComponent(taskId)}` : null,
    settingsUrl: `${base}/?settings=notifications`,
  };
}
