// Turns tasks into files people can use outside Daylight: a spreadsheet (CSV, which Daylight can
// import again), a printable checklist, a calendar file for tasks with a due date, or a full backup.

export const EXPORT_FORMATS = {
  csv: { extension: 'csv', type: 'text/csv;charset=utf-8' },
  txt: { extension: 'txt', type: 'text/plain;charset=utf-8' },
  ics: { extension: 'ics', type: 'text/calendar;charset=utf-8' },
  json: { extension: 'json', type: 'application/json' },
};

// The byte-order mark makes Excel read a CSV as UTF-8, so Bangla text and emoji stay intact.
export const UTF8_BOM = '\uFEFF';

const PRIORITY = { high: 'High', normal: 'Normal', low: 'Low' };
const pad = (value) => String(value).padStart(2, '0');

/** "2026-12-20 17:00" in the person's own time zone: readable in Excel and read back by the importer. */
export function localStamp(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Not done first (soonest due first, then undated), then done; ties by newest. */
export function exportOrder(a, b) {
  if (a.completed !== b.completed) return a.completed ? 1 : -1;
  if (a.due_at && b.due_at && a.due_at !== b.due_at) return new Date(a.due_at) - new Date(b.due_at);
  if (Boolean(a.due_at) !== Boolean(b.due_at)) return a.due_at ? -1 : 1;
  return new Date(b.created_at || 0) - new Date(a.created_at || 0);
}

const steps = (task) => (Array.isArray(task.subtasks) ? task.subtasks.filter((step) => step && step.title) : []);

// Spreadsheet apps run a cell that starts with = + - @ as a formula; a leading ' shows it as text.
const csvCell = (value) => {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

function toCsv(tasks, { spaceName, assigneeName }) {
  const header = ['Title', 'Due', 'Priority', 'Category', 'Notes', 'Completed', 'Steps', 'Repeat', 'Space', 'Assigned to', 'Created'];
  const rows = tasks.map((task) => [
    task.title, localStamp(task.due_at), PRIORITY[task.priority] || 'Normal', task.category || '', task.notes || '', task.completed ? 'yes' : 'no',
    steps(task).map((step) => `[${step.completed ? 'x' : ' '}] ${step.title}`).join('\n'),
    task.repeat_rule && task.repeat_rule !== 'none' ? task.repeat_rule : '', spaceName(task.workspace_id),
    task.assigned_to ? assigneeName(task.assigned_to) : '', localStamp(task.created_at),
  ]);
  return `${UTF8_BOM}${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function toText(tasks, { spaceName, title, formatDue }) {
  const lines = [title, `Exported ${new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}`, ''];
  const groups = new Map();
  for (const task of tasks) {
    const name = spaceName(task.workspace_id);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(task);
  }
  for (const [name, group] of groups) {
    if (groups.size > 1) lines.push(`== ${name} ==`, '');
    for (const task of group) {
      const details = [task.due_at && `due ${formatDue(task.due_at)}`, task.priority === 'high' && 'high priority', task.category].filter(Boolean);
      lines.push(`[${task.completed ? 'x' : ' '}] ${task.title}${details.length ? `  (${details.join(' · ')})` : ''}`);
      for (const step of steps(task)) lines.push(`      [${step.completed ? 'x' : ' '}] ${step.title}`);
      if (task.notes?.trim()) lines.push(...task.notes.trim().split(/\r?\n/).map((line) => `      ${line}`));
    }
    lines.push('');
  }
  return lines.join('\r\n');
}

const icsText = (value) => String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// RFC 5545: lines longer than 75 bytes continue on the next line after a space.
function fold(line) {
  const encoder = new TextEncoder();
  let out = '';
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 74) { out += '\r\n '; bytes = 1; }
    out += char;
    bytes += size;
  }
  return out;
}

function toCalendar(tasks, { title }) {
  const stamp = icsTime(new Date().toISOString());
  const events = tasks.filter((task) => task.due_at).flatMap((task) => {
    const description = [task.notes?.trim(), ...steps(task).map((step) => `[${step.completed ? 'x' : ' '}] ${step.title}`)].filter(Boolean).join('\n');
    return [
      'BEGIN:VEVENT',
      `UID:${task.id}@daylight`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(task.due_at)}`,
      'DURATION:PT30M',
      `SUMMARY:${icsText(`${task.completed ? '✓ ' : ''}${task.title}`)}`,
      ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
      ...(task.category ? [`CATEGORIES:${icsText(task.category)}`] : []),
      ...(task.priority === 'high' ? ['PRIORITY:1'] : []),
      ...(task.repeat_rule && task.repeat_rule !== 'none' && !task.completed ? [`RRULE:FREQ=${task.repeat_rule.toUpperCase()}`] : []),
      'END:VEVENT',
    ];
  });
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daylight//Tasks//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(title)}`, ...events, 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';
}

/**
 * Builds the file for the chosen format.
 * context: { title, spaceName(id), assigneeName(id), formatDue(iso) }
 */
export function buildExport(tasks, format, context) {
  const sorted = [...tasks].sort(exportOrder);
  if (format === 'csv') return toCsv(sorted, context);
  if (format === 'txt') return toText(sorted, context);
  if (format === 'ics') return toCalendar(sorted, context);
  return JSON.stringify(tasks, null, 2);
}

export const fileSlug = (value) => String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'tasks';

export function downloadFile(content, fileName, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
