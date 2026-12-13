import { supabase } from '../supabaseClient';
import { DEFAULT_CATEGORIES } from './taskUtils';

const OFFLINE = 'Couldn’t reach the AI assistant. Check your connection, then try again.';

/** Calls an AI Edge Function. Returns { data } or { error: user-facing message, status }. */
export async function callAiFunction(name, payload) {
  try {
    const { data, error } = await supabase.functions.invoke(name, { body: payload });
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
const callAi = (action, payload = {}) => callAiFunction('ai-assist', { action, ...payload });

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

/** The built-in assistant itself, or null when it can't load (for planning and insights). */
export async function builtInAssistant() {
  try { return await loadAssistant(); } catch { return null; }
}

/** The built-in assistant (src/lib/assistant), free and in the browser. Returns { drafts } or { error }. */
export async function localReadTasks(text, categories = [], personal = []) {
  let readTasks;
  try { ({ readTasks } = await loadAssistant()); } catch { return { error: NOT_LOADED }; }
  const drafts = readTasks(text, { categories: knownCategories(categories), personal });
  return drafts.length ? { drafts } : { error: 'No tasks found in that text. Say what needs doing and when, like “submit lab report Friday 5pm”.' };
}

/** Steps from the built-in assistant, leaving out ones the task already has. Returns { steps } or { error }. */
export async function localSuggestSteps(title, notes, existing = []) {
  let suggestStepsFor;
  try { ({ suggestStepsFor } = await loadAssistant()); } catch { return { error: NOT_LOADED }; }
  const { steps } = suggestStepsFor(title, notes, existing);
  return steps.length ? { steps } : { error: 'No new steps to suggest for this task.' };
}

/** Adds the built-in assistant's estimate and reminder suggestion to drafts that lack them. */
async function withHints(drafts) {
  const assistant = await builtInAssistant();
  if (!assistant) return drafts;
  return drafts.map((draft) => {
    if (draft.estimate_minutes !== undefined) return draft;
    const hints = assistant.hintsFor(draft.title);
    return { ...draft, estimate_minutes: hints.type ? hints.minutes : null, suggested_reminder: hints.reminder };
  });
}

/** A photo (base64 JPEG) of a notice, whiteboard or handwritten list to task drafts. Gemini only. */
export async function aiReadImage(imageBase64, categories = []) {
  const result = await callAi('image', { image: imageBase64, mimeType: 'image/jpeg', categories: knownCategories(categories), now: localNow(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
  if (result.error) return result;
  const drafts = (result.data?.tasks || []).map(aiTaskToDraft);
  if (!drafts.length) return { error: 'The AI didn’t find any tasks in that photo. Try a sharper photo, or one with the text the right way up.' };
  return { drafts: await withHints(drafts) };
}

// What a plan request sends about each task: no notes or steps, just what's needed to plan.
const planTask = (task, index) => ({ ref: index, title: task.title, due: task.due_at ? localNow(new Date(task.due_at)) : null, priority: task.priority || 'normal', minutes: task.estimate_minutes || null });

/**
 * Gemini's plan for today: [{ task, start, minutes, reason }] in order, or { error }. Only open
 * tasks are sent, by title, due date, priority and estimate.
 */
export async function aiPlanDay(tasks, { now = new Date(), endHour = 22 } = {}) {
  const open = tasks.filter((task) => !task.completed).slice(0, 40);
  if (!open.length) return { error: 'There are no open tasks to plan.' };
  const result = await callAi('plan', { tasks: open.map(planTask), now: localNow(now), endTime: `${String(endHour).padStart(2, '0')}:00` });
  if (result.error) return result;
  const items = (result.data?.plan || []).flatMap((item) => {
    const task = open[item.ref];
    const [hours, minutes] = String(item.start || '').split(':').map(Number);
    if (!task || !Number.isInteger(hours)) return [];
    const start = new Date(now); start.setHours(hours, minutes || 0, 0, 0);
    const length = Math.max(5, Math.min(Number(item.minutes) || 30, 480));
    return [{ task, start, end: new Date(start.getTime() + length * 60000), minutes: length, reason: String(item.reason || '').slice(0, 160) }];
  });
  return items.length ? { items, leftovers: [] } : { error: 'The AI couldn’t make a plan from these tasks.' };
}

/** A few sentences on how a shared space is doing, from Gemini. Returns { lines } or { error }. */
export async function aiSummarizeSpace(tasks, { now = new Date(), people = new Map() } = {}) {
  const sample = [...tasks].sort((a, b) => Number(a.completed) - Number(b.completed)).slice(0, 60).map((task) => ({
    title: task.title, done: Boolean(task.completed), due: task.due_at ? localNow(new Date(task.due_at)) : null,
    priority: task.priority || 'normal', assignee: task.assigned_to ? people.get(task.assigned_to) || 'a member' : null,
  }));
  const result = await callAi('summary', { tasks: sample, now: localNow(now) });
  if (result.error) return result;
  const lines = (result.data?.lines || []).filter((line) => typeof line === 'string' && line.trim()).slice(0, 6);
  return lines.length ? { lines } : { error: 'The AI couldn’t summarise this space.' };
}

/**
 * The assistant the app uses: Gemini when the server has a key, otherwise the built-in one. When a
 * Gemini request fails (offline, daily limit reached), the built-in assistant answers instead.
 * `personal()` returns what the built-in assistant has learned from this person (aiMemory.js).
 */
export function createAssistant(engine = 'local', { personal = () => [] } = {}) {
  const localRead = (text, categories) => localReadTasks(text, categories, personal());
  async function localPlan(tasks, options) {
    const assistant = await builtInAssistant();
    return assistant ? assistant.planDay(tasks, options) : { error: NOT_LOADED };
  }
  async function localSummary(tasks, options) {
    const assistant = await builtInAssistant();
    return assistant ? { lines: assistant.summarizeSpace(tasks, options) } : { error: NOT_LOADED };
  }
  if (engine !== 'gemini') {
    return {
      engine: 'local',
      read: localRead,
      suggestSteps: localSuggestSteps,
      planDay: localPlan,
      summarizeSpace: localSummary,
      readImage: null,
    };
  }
  return {
    engine: 'gemini',
    async read(text, categories) {
      const result = await aiReadTasks(text, categories);
      if (!result.error) return { drafts: await withHints(result.drafts) };
      const local = await localRead(text, categories);
      return local.drafts ? local : result;
    },
    async planDay(tasks, options) {
      const result = await aiPlanDay(tasks, options);
      if (!result.error) return result;
      const local = await localPlan(tasks, options);
      return local.items ? { ...local, note: result.error } : result;
    },
    async summarizeSpace(tasks, options) {
      const result = await aiSummarizeSpace(tasks, options);
      if (!result.error) return result;
      const local = await localSummary(tasks, options);
      return local.lines ? local : result;
    },
    readImage: aiReadImage,
    async suggestSteps(title, notes, existing) {
      const result = await aiSuggestSteps(title, notes, existing);
      if (!result.error) return result;
      const local = await localSuggestSteps(title, notes, existing);
      return local.steps ? local : result;
    },
  };
}
