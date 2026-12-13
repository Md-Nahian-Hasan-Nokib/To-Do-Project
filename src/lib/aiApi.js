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

/** True when the server has a Gemini key. Any failure means "not available", and the built-in assistant is used. */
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
    subtasks: (task.steps || []).map((title) => ({ title, completed: false })),
    repeat_rule: due && ['daily', 'weekly', 'monthly'].includes(task.repeat) ? task.repeat : 'none', series_id: null,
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

const knownCategories = (categories) => [...new Set([...categories, ...DEFAULT_CATEGORIES])].slice(0, 30);

// The built-in assistant loads, and trains its models, the first time someone uses it. A failed
// download (offline, or a new version of the app was deployed) is tried again next time.
let assistantModule = null;
const loadAssistant = () => {
  assistantModule ||= import('./assistant').catch((error) => { assistantModule = null; throw error; });
  return assistantModule;
};
const NOT_LOADED = 'The built-in assistant couldn’t load. Check your connection, then try again.';

/** Downloads the built-in assistant ahead of time, so it's ready (and works offline) when needed. */
export function prefetchAssistant() {
  loadAssistant().catch(() => { /* Loaded again when it's used. */ });
}

/** The built-in assistant (src/lib/assistant), free and in the browser. Returns { drafts } or { error }. */
export async function localReadTasks(text, categories = []) {
  let readTasks;
  try { ({ readTasks } = await loadAssistant()); } catch { return { error: NOT_LOADED }; }
  const drafts = readTasks(text, { categories: knownCategories(categories) });
  return drafts.length ? { drafts } : { error: 'No tasks found in that text. Say what needs doing and when, like “submit lab report Friday 5pm”.' };
}

/** Steps from the built-in assistant, leaving out ones the task already has. Returns { steps } or { error }. */
export async function localSuggestSteps(title, notes, existing = []) {
  let suggestStepsFor;
  try { ({ suggestStepsFor } = await loadAssistant()); } catch { return { error: NOT_LOADED }; }
  const { steps } = suggestStepsFor(title, notes, existing);
  return steps.length ? { steps } : { error: 'No new steps to suggest for this task.' };
}

/**
 * The assistant the app uses: Gemini when the server has a key, otherwise the built-in one. When a
 * Gemini request fails (offline, daily limit reached), the built-in assistant answers instead.
 */
export function createAssistant(engine = 'local') {
  if (engine !== 'gemini') {
    return {
      engine: 'local',
      read: localReadTasks,
      suggestSteps: localSuggestSteps,
    };
  }
  return {
    engine: 'gemini',
    async read(text, categories) {
      const result = await aiReadTasks(text, categories);
      if (!result.error) return result;
      const local = await localReadTasks(text, categories);
      return local.drafts ? local : result;
    },
    async suggestSteps(title, notes, existing) {
      const result = await aiSuggestSteps(title, notes, existing);
      if (!result.error) return result;
      const local = await localSuggestSteps(title, notes, existing);
      return local.steps ? local : result;
    },
  };
}
