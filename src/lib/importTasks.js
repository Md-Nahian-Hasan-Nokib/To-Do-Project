// Turns files people already have into Daylight tasks: a Daylight JSON backup, a CSV or TSV
// spreadsheet (Excel, Google Sheets, other to-do apps), Google Tasks JSON, or a plain-text or
// Markdown list. Parsing never touches the network; the caller previews the result and inserts it.

export const IMPORT_LIMIT = 500;
export const IMPORT_ACCEPT = '.json,.csv,.tsv,.txt,.md,.markdown,application/json,text/csv,text/tab-separated-values,text/plain,text/markdown';
export const CSV_TEMPLATE = 'title,due,priority,category,notes,completed\n'
  + 'Submit lab report,2026-12-20 17:00,high,Learning,Upload the PDF to the course page,no\n'
  + 'Buy groceries,,normal,Personal,"Milk, eggs, bread",no\n';

const MAX_TITLE = 160;

// Column names (lowercase, letters and digits only) that map to each task field.
const FIELD_ALIASES = {
  title: ['title', 'task', 'taskname', 'name', 'content', 'subject', 'todo', 'item', 'summary'],
  due: ['dueat', 'due', 'duedate', 'deadline', 'date', 'duedatetime', 'enddate', 'dueon'],
  time: ['time', 'duetime'],
  priority: ['priority', 'importance'],
  notes: ['notes', 'note', 'description', 'details', 'body', 'comments'],
  category: ['category', 'list', 'listname', 'project', 'section', 'tag', 'tags', 'label', 'labels'],
  completed: ['completed', 'done', 'status', 'complete', 'iscompleted', 'state', 'checked'],
  repeat: ['repeatrule', 'repeat', 'recurrence', 'recurring'],
  steps: ['steps', 'subtasks', 'checklist'],
  type: ['type'],
};
const keyOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
const FIELD_BY_KEY = Object.fromEntries(Object.entries(FIELD_ALIASES).flatMap(([field, aliases]) => aliases.map((alias) => [alias, field])));

const clean = (value) => (value == null ? '' : String(value)).replace(/\s+/g, ' ').trim();

function parsePriority(value) {
  const text = clean(value).toLowerCase();
  if (['high', 'urgent', 'important', 'h', 'p1', '!!!', '!!'].includes(text)) return 'high';
  if (['low', 'l', 'p4', 'someday'].includes(text)) return 'low';
  return 'normal';
}

function parseCompleted(value) {
  if (typeof value === 'boolean') return value;
  return ['true', 'yes', 'y', 'x', '1', 'done', 'completed', 'complete', 'checked', 'finished'].includes(clean(value).toLowerCase());
}

function parseRepeat(value) {
  const text = clean(value).toLowerCase();
  if (['daily', 'every day', 'day'].includes(text)) return 'daily';
  if (['weekly', 'every week', 'week'].includes(text)) return 'weekly';
  if (['monthly', 'every month', 'month'].includes(text)) return 'monthly';
  return 'none';
}

function applyTime(date, time) {
  const match = clean(time).match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return false;
  let hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  if (match[3]) hours = (hours % 12) + (match[3].toLowerCase() === 'pm' ? 12 : 0);
  if (hours > 23 || minutes > 59) return false;
  date.setHours(hours, minutes, 0, 0);
  return true;
}

/**
 * Reads a due date as people write it in spreadsheets. A date without a time is due at the end of
 * that day. In "05/06/2026" the day comes first unless the browser's language is US English.
 * Returns { value: ISO string | null, unreadable: boolean }.
 */
export function parseDue(value, time = '', locale = (typeof navigator !== 'undefined' && navigator.language) || 'en-GB') {
  const text = clean(value);
  if (!text) return { value: null, unreadable: false };
  let date = null;
  let hasTime = false;
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
  const numeric = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:,?\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?))?$/i);
  if (iso && (iso[6] || !iso[4])) {
    date = iso[4] ? new Date(text.replace(' ', 'T')) : new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    hasTime = Boolean(iso[4]);
  } else if (iso) {
    date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4]), Number(iso[5]));
    hasTime = true;
  } else if (numeric) {
    const [first, second] = [Number(numeric[1]), Number(numeric[2])];
    const monthFirst = second > 12 || (first <= 12 && /^en-US$/i.test(locale));
    const [month, day] = monthFirst ? [first, second] : [second, first];
    const year = numeric[3].length === 2 ? 2000 + Number(numeric[3]) : Number(numeric[3]);
    date = new Date(year, month - 1, day);
    if (date.getMonth() !== month - 1 || date.getDate() !== day) date = null;
    else if (numeric[4]) hasTime = applyTime(date, numeric[4]);
  } else if (/\d{4}/.test(text)) {
    // Long forms with a year, e.g. "December 20, 2026 5:00 PM". Without a year, browsers guess 2001.
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) { date = parsed; hasTime = /\d:\d{2}/.test(text); }
  }
  if (!date || Number.isNaN(date.getTime())) return { value: null, unreadable: true };
  if (!hasTime && !(time && applyTime(date, time))) date.setHours(23, 59, 0, 0);
  return { value: date.toISOString(), unreadable: false };
}

/** One record (object with any of the aliased keys) to a task draft, or null when it has no title. */
function toDraft(record, stats, extra = {}) {
  const fields = {};
  for (const [key, value] of Object.entries(record || {})) {
    const field = FIELD_BY_KEY[keyOf(key)];
    if (field && fields[field] === undefined && value !== '' && value != null) fields[field] = value;
  }
  const title = clean(fields.title);
  if (!title) { stats.skipped += 1; return null; }
  const due = parseDue(fields.due, fields.time);
  if (due.unreadable) stats.unreadableDates += 1;
  const repeat = parseRepeat(fields.repeat);
  const category = Array.isArray(fields.category) ? fields.category[0] : String(fields.category ?? extra.category ?? '').split(/[,;|]/)[0];
  // A spreadsheet from Daylight's export lists steps one per line, as "[x] Step" or "[ ] Step".
  const subtasks = Array.isArray(record.subtasks) ? record.subtasks
    : typeof fields.steps === 'string' ? fields.steps.split(/\r?\n/).map((line) => line.trim().replace(BULLET, '')).filter(Boolean).map((line) => ({ title: line.replace(CHECKBOX, ''), completed: /^\[[xX]\]/.test(line) }))
    : extra.subtasks || [];
  return {
    title: title.slice(0, MAX_TITLE),
    due_at: due.value,
    priority: parsePriority(fields.priority),
    category: clean(category).replace(/^[#@]/, '').slice(0, 32),
    notes: typeof fields.notes === 'string' ? fields.notes.trim().slice(0, 4000) : '',
    completed: fields.completed === 'needsAction' ? false : parseCompleted(fields.completed),
    subtasks: subtasks.slice(0, 100).filter((step) => step && typeof step.title === 'string' && step.title.trim())
      .map((step) => ({ title: clean(step.title).slice(0, MAX_TITLE), completed: Boolean(step.completed) })),
    repeat_rule: due.value ? repeat : 'none',
    series_id: typeof record.series_id === 'string' ? record.series_id : null,
  };
}

function parseJson(data, stats) {
  // Google Tasks (Takeout): { items: [{ title: 'List name', items: [task, …] }, …] }
  if (data && !Array.isArray(data) && Array.isArray(data.items) && data.items.some((list) => Array.isArray(list?.items))) {
    return data.items.flatMap((list) => (Array.isArray(list?.items) ? list.items : [])
      .filter((task) => !task?.deleted)
      .map((task) => toDraft({ ...task, due: task.due ? String(task.due).slice(0, 10) : '' }, stats, { category: list.title })));
  }
  const records = Array.isArray(data) ? data : Array.isArray(data?.tasks) ? data.tasks : Array.isArray(data?.items) ? data.items : null;
  if (!records) throw new Error('This JSON file isn’t a list of tasks. Choose a Daylight backup or a CSV or text file.');
  return records.map((record) => (record && typeof record === 'object' ? toDraft(record, stats) : (stats.skipped += 1, null)));
}

/** RFC 4180 CSV, with the delimiter guessed from the first line (comma, semicolon or tab). */
export function parseDelimited(text) {
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = ['\t', ';', ','].map((char) => [char, firstLine.split(char).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

const hasTitleHeader = (cells) => cells.some((cell) => FIELD_BY_KEY[keyOf(cell)] === 'title');

function parseCsv(text, stats) {
  const rows = parseDelimited(text);
  if (!rows.length) return [];
  if (!hasTitleHeader(rows[0])) return rows.map((cells) => toDraft({ title: cells[0] }, stats));
  const headers = rows[0];
  const typeColumn = headers.findIndex((header) => FIELD_BY_KEY[keyOf(header)] === 'type');
  let section = '';
  return rows.slice(1).map((cells) => {
    // Daylight's export puts ' before a cell starting with = + - @ so spreadsheets don't run it as a formula.
    const record = Object.fromEntries(headers.map((header, index) => [header, (cells[index] ?? '').replace(/^'(?=[=+\-@])/, '')]));
    // Exports such as Todoist mark rows as task, section or note: sections become the category.
    if (typeColumn >= 0) {
      const type = clean(cells[typeColumn]).toLowerCase();
      const title = clean(cells[headers.findIndex((header) => FIELD_BY_KEY[keyOf(header)] === 'title')]);
      if (type === 'section') { section = title.slice(0, 32); return null; }
      if (type && type !== 'task' && type !== 'item') return null;
    }
    return toDraft(record, stats, { category: section });
  });
}

const BULLET = /^(?:[-*+•▪◦]|\d+[.)])\s+/;
const CHECKBOX = /^\[( |x|X)\]\s*/;

/** One task per line. "# Heading" sets the category; an indented bullet under a task is a step. */
function parseText(text, stats) {
  const drafts = [];
  let category = '';
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const heading = rawLine.match(/^\s*#{1,6}\s+(.+)$/);
    if (heading) { category = clean(heading[1]).slice(0, 32); continue; }
    const indent = rawLine.replace(/\t/g, '    ').match(/^\s*/)[0].length;
    let line = rawLine.trim();
    const bulleted = BULLET.test(line);
    line = line.replace(BULLET, '');
    const box = line.match(CHECKBOX);
    line = line.replace(CHECKBOX, '');
    const completed = Boolean(box && box[1].toLowerCase() === 'x');
    const previous = drafts[drafts.length - 1];
    if (indent >= 2 && bulleted && previous && clean(line)) {
      if (previous.subtasks.length < 100) previous.subtasks.push({ title: clean(line).slice(0, MAX_TITLE), completed });
      continue;
    }
    const draft = toDraft({ title: line, completed }, stats, { category });
    if (draft) drafts.push(draft);
  }
  return drafts;
}

function detectFormat(text, fileName) {
  const extension = (fileName.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (extension === 'json') return 'json';
  if (extension === 'csv' || extension === 'tsv') return 'csv';
  if (['txt', 'md', 'markdown'].includes(extension)) return 'text';
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) { try { JSON.parse(trimmed); return 'json'; } catch { /* not JSON */ } }
  const firstLine = trimmed.split(/\r?\n/, 1)[0];
  if (/[,;\t]/.test(firstLine) && hasTitleHeader(parseDelimited(firstLine)[0] || [])) return 'csv';
  return 'text';
}

export const FORMAT_LABELS = { json: 'JSON', csv: 'spreadsheet (CSV)', text: 'text list', ai: 'read by AI: check the dates' };

/**
 * Reads tasks from file or pasted text.
 * Returns { format, drafts, skipped, unreadableDates }; throws an Error with a readable message.
 */
export function parseImport(text, fileName = '') {
  const source = String(text || '').replace(/^\uFEFF/, '');
  if (!source.trim()) throw new Error('There’s nothing to import. The file or text is empty.');
  const format = detectFormat(source, fileName);
  const stats = { skipped: 0, unreadableDates: 0 };
  let drafts;
  if (format === 'json') {
    let data;
    try { data = JSON.parse(source); } catch { throw new Error('This JSON file couldn’t be read. Check that it’s complete, or export it again.'); }
    drafts = parseJson(data, stats);
  } else drafts = format === 'csv' ? parseCsv(source, stats) : parseText(source, stats);
  drafts = drafts.filter(Boolean);
  if (!drafts.length) throw new Error(format === 'csv' ? 'No tasks found. Put task names in the first column, or add a “title” column header.' : 'No tasks found in this file.');
  if (drafts.length > IMPORT_LIMIT) throw new Error(`This file has ${drafts.length} tasks. Import up to ${IMPORT_LIMIT} at a time: split it into smaller files.`);
  return { format, drafts, ...stats };
}

/** Task drafts to rows for the tasks table. Repeating tasks that shared a series keep sharing one. */
export function toTaskRows(drafts, workspaceId) {
  const seriesIds = new Map();
  const now = new Date().toISOString();
  return drafts.map((draft) => {
    let seriesId = null;
    if (draft.repeat_rule !== 'none') {
      const oldId = draft.series_id || `import-${draft.title}`;
      if (!seriesIds.has(oldId)) seriesIds.set(oldId, crypto.randomUUID());
      seriesId = seriesIds.get(oldId);
    }
    return {
      id: crypto.randomUUID(), created_at: now, title: draft.title, completed: draft.completed, due_at: draft.due_at,
      priority: draft.priority, category: draft.category, notes: draft.notes,
      subtasks: draft.subtasks.map((step) => ({ id: crypto.randomUUID(), title: step.title, completed: step.completed })),
      repeat_rule: draft.repeat_rule, series_id: seriesId, workspace_id: workspaceId,
    };
  });
}
