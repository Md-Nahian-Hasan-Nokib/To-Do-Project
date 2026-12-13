// The Monday summary email: what's overdue, what's due in the next seven days, and what was
// finished in the last seven. Pure functions, so they can be tested without sending anything.

import { escapeHtml, safeTimeZone, singleLine, truncate } from './messages.ts';

export type DigestTask = { id: string; title: string; due_at: string | null; completed: boolean; completed_at: string | null; priority: string | null };
export type DigestSections = { overdue: DigestTask[]; upcoming: DigestTask[]; done: DigestTask[] };

const DAY = 86400000;
const LIST_LIMIT = 10;
const byDue = (a: DigestTask, b: DigestTask) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime();

export function digestSections(tasks: DigestTask[], now: Date): DigestSections {
  const time = now.getTime();
  return {
    overdue: tasks.filter((task) => !task.completed && task.due_at && new Date(task.due_at).getTime() < time).sort(byDue),
    upcoming: tasks.filter((task) => !task.completed && task.due_at && new Date(task.due_at).getTime() >= time && new Date(task.due_at).getTime() < time + 7 * DAY).sort(byDue),
    done: tasks.filter((task) => task.completed && task.completed_at && new Date(task.completed_at).getTime() >= time - 7 * DAY && new Date(task.completed_at).getTime() <= time),
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const when = (iso: string, timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const label = (task: DigestTask) => truncate(singleLine(task.title), 120);

/** Subject, HTML and text for the email, or null when there is nothing to say this week. */
export function digestEmail(sections: DigestSections, details: { name: string; timezone: string; appUrl: string | null; settingsUrl: string | null }) {
  const { overdue, upcoming, done } = sections;
  if (!overdue.length && !upcoming.length && !done.length) return null;
  const timeZone = safeTimeZone(details.timezone);
  const name = truncate(singleLine(details.name), 60) || 'there';
  const subject = [
    upcoming.length ? `${plural(upcoming.length, 'task')} due this week` : null,
    overdue.length ? `${overdue.length} overdue` : null,
    !upcoming.length && !overdue.length ? `${plural(done.length, 'task')} done last week` : null,
  ].filter(Boolean).join(', ');

  const groups = [
    { heading: 'Overdue', tasks: overdue, detail: (task: DigestTask) => `was due ${when(task.due_at!, timeZone)}` },
    { heading: 'Due in the next 7 days', tasks: upcoming, detail: (task: DigestTask) => when(task.due_at!, timeZone) },
    { heading: 'Done in the last 7 days', tasks: done, detail: () => '' },
  ].filter((group) => group.tasks.length);

  const textGroups = groups.map((group) => [
    `${group.heading} (${group.tasks.length})`,
    ...group.tasks.slice(0, LIST_LIMIT).map((task) => `- ${label(task)}${group.detail(task) ? ` (${group.detail(task)})` : ''}`),
    ...(group.tasks.length > LIST_LIMIT ? [`- and ${group.tasks.length - LIST_LIMIT} more`] : []),
  ].join('\n'));
  const text = `Hello ${name},\n\nHere is your week in Daylight.\n\n${textGroups.join('\n\n')}\n${details.appUrl ? `\nOpen Daylight: ${details.appUrl}\n` : ''}${details.settingsUrl ? `\nTurn off this weekly email: ${details.settingsUrl}\n` : ''}`;

  const htmlGroups = groups.map((group) => `<h2 style="margin:20px 0 8px;font-size:14px;color:${group.heading === 'Overdue' ? '#a63d2f' : '#245c4a'};">${escapeHtml(group.heading)} (${group.tasks.length})</h2>
<ul style="margin:0;padding:0 0 0 18px;font-size:14px;line-height:1.6;">${group.tasks.slice(0, LIST_LIMIT).map((task) => `<li>${escapeHtml(label(task))}${group.detail(task) ? ` <span style="color:#66706b;">· ${escapeHtml(group.detail(task))}</span>` : ''}</li>`).join('')}${group.tasks.length > LIST_LIMIT ? `<li style="color:#66706b;">and ${group.tasks.length - LIST_LIMIT} more</li>` : ''}</ul>`).join('\n');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:28px 14px;background:#f2f3ee;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1b2420;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e5dd;border-radius:14px;"><tr><td style="padding:24px 26px;">
<p style="margin:0 0 14px;font-size:15px;font-weight:700;color:#245c4a;">Daylight</p>
<p style="margin:0 0 4px;font-size:15px;line-height:1.6;">Hello ${escapeHtml(name)}, here is your week.</p>
${htmlGroups}
${details.appUrl ? `<p style="margin:22px 0 0;"><a href="${escapeHtml(details.appUrl)}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#245c4a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;">Open Daylight</a></p>` : ''}
${details.settingsUrl ? `<p style="margin:18px 0 0;font-size:12px;color:#66706b;">You turned on the weekly summary. <a href="${escapeHtml(details.settingsUrl)}" style="color:#245c4a;">Turn it off</a> in notification settings.</p>` : ''}
</td></tr></table></body></html>`;
  return { subject: `Your week in Daylight: ${subject}`, html, text };
}
