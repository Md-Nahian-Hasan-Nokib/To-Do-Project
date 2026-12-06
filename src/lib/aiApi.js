import { supabase } from '../supabaseClient';
import { DEFAULT_CATEGORIES } from './taskUtils';

const OFFLINE = 'Couldn’t reach the AI assistant. Check your connection, then try again.';

/** Calls the ai-assist Edge Function. Returns { data } or { error: user-facing message, status }. */
async function callAi(action, payload = {}) {
  try {
    const { data, error } = await supabase.functions.invoke('ai-assist', { body: { action, ...payload } });
    if (!error) return { data };
    let body = null;
    try { body = await error.context?.json(); } catch { /* Not a JSON error body. */ }
    const status = error.context?.status;
    let message = body?.error || '';
    if (!message && /FunctionsFetchError|Failed to send|fetch/i.test(`${error.name} ${error.message}`)) message = OFFLINE;
    return { error: message || 'The AI request didn’t go through. Try again.', status };
  } catch {
    return { error: OFFLINE };
  }
}

/** True when the server has an AI key. Any failure means "not available", so the AI buttons stay hidden. */
export async function aiAvailable() {
  const { data } = await callAi('status');
  return data?.configured === true;
}

/** The person's local date and time in words, so "tomorrow" and "next Friday" resolve correctly. */
export function localNow(date = new Date()) {
  return date.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

/** An AI task to the import draft shape. "YYYY-MM-DDTHH:mm" without an offset is read as local time. */
export function aiTaskToDraft(task) {
  const due = task.due ? new Date(task.due) : null;
  return {
    title: task.title, due_at: due && !Number.isNaN(due.getTime()) ? due.toISOString() : null, priority: task.priority || 'normal',
    category: task.category || '', notes: task.notes || '', completed: false,
    subtasks: (task.steps || []).map((title) => ({ title, completed: false })), repeat_rule: 'none', series_id: null,
  };
}

/** Plain text (a quick note, a pasted message or outline) to task drafts. Returns { drafts } or { error }. */
export async function aiReadTasks(text, categories = []) {
  const known = [...new Set([...categories, ...DEFAULT_CATEGORIES])].slice(0, 30);
  const result = await callAi('tasks', { text, categories: known, now: localNow(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
  if (result.error) return result;
  const drafts = (result.data?.tasks || []).map(aiTaskToDraft);
  if (!drafts.length) return { error: 'The AI didn’t find anything to do in that text. Try adding what needs doing and when.' };
  return { drafts };
}

/** Suggested steps for one task, leaving out ones it already has. Returns { steps } or { error }. */
export async function aiSuggestSteps(title, notes, existing = []) {
  const result = await callAi('steps', { title, notes, existing });
  if (result.error) return result;
  const have = new Set(existing.map((step) => step.trim().toLowerCase()));
  const steps = (result.data?.steps || []).filter((step) => !have.has(step.trim().toLowerCase()));
  return steps.length ? { steps } : { error: 'The AI had no new steps to suggest for this task.' };
}
