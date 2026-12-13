export const THEME_KEY = 'daylight-theme';
export const LEGACY_TASK_COLUMNS = 'id,title,completed,created_at,due_at,priority,category,notes,subtasks,repeat_rule,series_id,workspace_id,reminder_mode,reminder_offset_minutes,reminder_at,reminder_channel';
export const TASK_COLUMNS = `${LEGACY_TASK_COLUMNS},user_id,assigned_to`;
/** With the time estimate and completion time from the latest schema.sql. */
export const FULL_TASK_COLUMNS = `${TASK_COLUMNS},estimate_minutes,completed_at`;
/** Choices for how long a task takes, in minutes. */
export const ESTIMATE_OPTIONS = [15, 30, 45, 60, 90, 120, 180, 240, 480];
export const estimateLabel = (minutes) => {
  if (minutes < 60) return `${minutes} min`;
  if (minutes % 30 === 0) return `${String(minutes / 60).replace('.5', '½')} h`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
export const SPACE_COLORS = ['pine', 'marigold', 'brick', 'sky', 'plum', 'slate'];

/** True when a Supabase error means a column from the latest schema.sql doesn't exist yet. */
export const isMissingColumn = (error) => /42703|PGRST204|column .* does not exist|could not find the .* column/i.test(`${error?.code || ''} ${error?.message || ''}`);

/** Short name for a person: "You", or the part of their email before the @. */
export function personLabel(person, userId) {
  if (!person) return 'Former member';
  if (person.user_id === userId) return 'You';
  return (person.email || '').split('@')[0] || 'Member';
}
export const REMINDER_COLUMNS = 'id,task_id,channel,scheduled_at,status,sent_at,attempt_count,last_error,recipient,updated_at';
export const DEFAULT_CATEGORIES = ['Work', 'Personal', 'Health', 'Learning', 'Other'];

export const taskCacheKey = (userId) => `daylight-task-cache:${userId}`;
export const taskQueueKey = (userId) => `daylight-task-queue:${userId}`;

export function readStoredTasks(userId) {
  try { const value = JSON.parse(window.localStorage.getItem(taskCacheKey(userId)) || '[]'); return Array.isArray(value) ? value : []; }
  catch { return []; }
}

export function readQueuedChanges(userId) {
  try { const value = JSON.parse(window.localStorage.getItem(taskQueueKey(userId)) || '[]'); return Array.isArray(value) ? value : []; }
  catch { return []; }
}

export function isNetworkFailure(error) {
  return !navigator.onLine || error?.name === 'TypeError' || /failed to fetch|network request/i.test(error?.message || '');
}

export function withQueuedChanges(tasks, queue) {
  return queue.reduce((current, operation) => {
    if (operation.type === 'insert' && !current.some((task) => task.id === operation.row.id)) return [operation.row, ...current];
    if (operation.type === 'update') return current.map((task) => task.id === operation.id ? { ...task, ...operation.changes } : task);
    if (operation.type === 'delete') return current.filter((task) => task.id !== operation.id);
    return current;
  }, tasks);
}

export function vapidKeyBytes(key) {
  const padding = '='.repeat((4 - key.length % 4) % 4);
  const base64 = (key + padding).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(window.atob(base64), (char) => char.charCodeAt(0));
}

export function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function toLocalDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function formatTime(value) {
  return new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** Short, relative due label: "Today, 3:00 PM", "Tomorrow, 9:00 AM", "Fri, Dec 5, 2:00 PM". */
export function formatDueDate(value, now = new Date()) {
  const date = new Date(value);
  const dayDiff = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const time = formatTime(date);
  if (dayDiff === 0) return `Today, ${time}`;
  if (dayDiff === 1) return `Tomorrow, ${time}`;
  if (dayDiff === -1) return `Yesterday, ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(undefined, { weekday: Math.abs(dayDiff) < 7 ? 'short' : undefined, month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function nextOccurrence(value, rule) {
  const current = new Date(value);
  if (rule === 'daily') current.setDate(current.getDate() + 1);
  else if (rule === 'weekly') current.setDate(current.getDate() + 7);
  else if (rule === 'monthly') {
    const day = current.getDate();
    current.setDate(1);
    current.setMonth(current.getMonth() + 1);
    current.setDate(Math.min(day, new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate()));
  }
  return current.toISOString();
}

export function isOverdue(task, now = new Date()) {
  return Boolean(task.due_at && !task.completed && new Date(task.due_at) < now);
}

export function isDueOn(task, dateKey) {
  return Boolean(task.due_at && localDateKey(new Date(task.due_at)) === dateKey);
}

export function greetingFor(date = new Date()) {
  const hour = date.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const byDue = (a, b) => new Date(a.due_at) - new Date(b.due_at);
const byCreated = (a, b) => new Date(b.created_at) - new Date(a.created_at);

/** Groups tasks into the sections shown in the list view; empty groups are dropped. */
export function groupTasks(tasks, now = new Date()) {
  const todayKey = localDateKey(now);
  const groups = { overdue: [], today: [], upcoming: [], someday: [], done: [] };
  tasks.forEach((task) => {
    if (task.completed) groups.done.push(task);
    else if (!task.due_at) groups.someday.push(task);
    else if (new Date(task.due_at) < now) groups.overdue.push(task);
    else if (isDueOn(task, todayKey)) groups.today.push(task);
    else groups.upcoming.push(task);
  });
  return [
    { id: 'overdue', label: 'Overdue', tasks: groups.overdue.sort(byDue) },
    { id: 'today', label: 'Later today', tasks: groups.today.sort(byDue) },
    { id: 'upcoming', label: 'Upcoming', tasks: groups.upcoming.sort(byDue) },
    { id: 'someday', label: 'No due date', tasks: groups.someday.sort(byCreated) },
    { id: 'done', label: 'Done', tasks: groups.done.sort(byCreated) },
  ].filter((group) => group.tasks.length);
}

/** True when the search text appears in the task's title, category, priority, notes or steps. */
export function taskMatchesQuery(task, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const steps = Array.isArray(task.subtasks) ? task.subtasks.map((step) => step?.title || '').join(' ') : '';
  return `${task.title} ${task.category || ''} ${task.priority || 'normal'} ${task.notes || ''} ${steps}`.toLowerCase().includes(needle);
}

/** A failed Supabase result that may succeed later (offline, timeout, rate limit, server error). */
export function isRetryableFailure(result) {
  const { error, status } = result || {};
  if (!error) return false;
  return isNetworkFailure(error) || status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Tasks newest first, the order the server returns them in. */
export const byNewest = (a, b) => new Date(b.created_at) - new Date(a.created_at);

/** Supabase errors that mean the database is missing a function or table from schema.sql. */
export function isSchemaOutdated(error) {
  return /schema cache|does not exist|PGRST20[0-9]|42883|42P01/i.test(`${error?.code || ''} ${error?.message || ''}`);
}
