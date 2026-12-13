// AI help for signed-in users, called through supabase.functions.invoke('ai-assist').
//
//   { action: 'status' }                                         is the assistant set up?
//   { action: 'tasks', text, now, timezone, categories }        turn plain text into tasks
//   { action: 'steps', title, notes, existing }                 suggest steps for one task
//   { action: 'image', image, mimeType, now, timezone, categories }  read tasks from a photo
//   { action: 'plan', tasks, now, endTime }                     plan the rest of today
//   { action: 'summary', tasks, now }                           a status update for a shared space
//
// Nothing is saved here: the app shows the result and the person decides what to keep.
// Secrets: GEMINI_API_KEY (required), GEMINI_MODEL (optional), AI_DAILY_LIMIT (optional,
// requests per person per day).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { env, sanitizeError } from '../_shared/delivery.ts';
import {
  cleanLines, cleanPlan, cleanSteps, cleanTasks, IMAGE_SYSTEM, IMAGE_TYPES, imagePrompt, MAX_IMAGE_BASE64, MAX_INPUT_CHARS, MAX_PLAN_TASKS, PLAN_SCHEMA, PLAN_SYSTEM,
  planPrompt, STEPS_SCHEMA, STEPS_SYSTEM, stepsPrompt, SUMMARY_SCHEMA, SUMMARY_SYSTEM, summaryPrompt, TASKS_SCHEMA, TASKS_SYSTEM, tasksPrompt,
} from '../_shared/ai.ts';
import { askJson, geminiConfigured, geminiFailure, type Part } from '../_shared/gemini.ts';

const DEFAULT_DAILY_LIMIT = 30;

const corsHeaders = {
  'Access-Control-Allow-Origin': env('APP_ORIGIN') || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const problem = (message: string, status = 400) => json({ error: message }, status);

const dailyLimit = () => {
  const value = Number(env('AI_DAILY_LIMIT'));
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_DAILY_LIMIT;
};
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const textList = (value: unknown, maxItems: number, maxLength: number) => (Array.isArray(value) ? value : []).map((item) => text(item, maxLength)).filter(Boolean).slice(0, maxItems);
const zone = (value: unknown) => (/^[A-Za-z0-9_+\-/]{1,64}$/.test(String(value)) ? String(value) : 'UTC');
const records = (value: unknown, max: number) => (Array.isArray(value) ? value : []).filter((item) => item && typeof item === 'object').slice(0, max) as Record<string, unknown>[];
const priority = (value: unknown) => (['high', 'normal', 'low'].includes(String(value)) ? String(value) : 'normal');

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return problem('Method not allowed', 405);

  const supabase = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth, error: authError } = token ? await supabase.auth.getUser(token) : { data: { user: null }, error: null };
  if (authError || !auth.user) return problem('Sign in again to use the AI assistant.', 401);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return problem('Invalid request body.'); }

  const configured = geminiConfigured();
  if (body.action === 'status') return json({ configured, provider: 'gemini', dailyLimit: dailyLimit() });
  if (!configured) return problem('The AI assistant isn’t set up on the server yet.', 503);

  // Check the input before counting the request against the daily limit.
  let system: string;
  let prompt: string;
  let schema: Record<string, unknown>;
  let parts: Part[] = [];
  let planSize = 0;
  const now = text(body.now, 80) || new Date().toISOString();
  if (body.action === 'tasks') {
    const input = text(body.text, MAX_INPUT_CHARS + 1);
    if (!input) return problem('Write or paste something for the AI to read.');
    if (input.length > MAX_INPUT_CHARS) return problem(`That’s too long for the AI. Keep it under ${MAX_INPUT_CHARS} characters.`);
    system = TASKS_SYSTEM; schema = TASKS_SCHEMA;
    prompt = tasksPrompt(input, { now, timezone: zone(body.timezone), categories: textList(body.categories, 30, 32) });
  } else if (body.action === 'steps') {
    const title = text(body.title, 160);
    if (!title) return problem('Give the task a title first.');
    system = STEPS_SYSTEM; schema = STEPS_SCHEMA;
    prompt = stepsPrompt(title, text(body.notes, 1500), textList(body.existing, 50, 160));
  } else if (body.action === 'image') {
    const image = typeof body.image === 'string' ? body.image : '';
    const mimeType = String(body.mimeType);
    if (!image || !IMAGE_TYPES.includes(mimeType) || !/^[A-Za-z0-9+/]+=*$/.test(image)) return problem('Choose a JPEG, PNG or WebP photo.');
    if (image.length > MAX_IMAGE_BASE64) return problem('That photo is too large. Try a smaller one.');
    system = IMAGE_SYSTEM; schema = TASKS_SCHEMA;
    parts = [{ inlineData: { data: image, mimeType } }];
    prompt = imagePrompt({ now, timezone: zone(body.timezone), categories: textList(body.categories, 30, 32) });
  } else if (body.action === 'plan') {
    const tasks = records(body.tasks, MAX_PLAN_TASKS).map((task, ref) => ({
      ref, title: text(task.title, 160), due: text(task.due, 80) || null, priority: priority(task.priority),
      minutes: Number.isInteger(task.minutes) && Number(task.minutes) > 0 ? Math.min(Number(task.minutes), 1440) : null,
    }));
    if (!tasks.length || tasks.some((task) => !task.title)) return problem('There are no open tasks to plan.');
    const endTime = /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(body.endTime)) ? String(body.endTime) : '22:00';
    system = PLAN_SYSTEM; schema = PLAN_SCHEMA; planSize = tasks.length;
    prompt = planPrompt(tasks, { now, endTime });
  } else if (body.action === 'summary') {
    const tasks = records(body.tasks, 60).map((task) => ({
      title: text(task.title, 160), done: task.done === true, due: text(task.due, 80) || null, priority: priority(task.priority), assignee: text(task.assignee, 80) || null,
    })).filter((task) => task.title);
    if (!tasks.length) return problem('This space has no tasks to summarise.');
    system = SUMMARY_SYSTEM; schema = SUMMARY_SCHEMA;
    prompt = summaryPrompt(tasks, now);
  } else return problem('Unknown action.');

  const limit = dailyLimit();
  const { data: total, error: limitError } = await supabase.rpc('claim_ai_request', { p_user: auth.user.id, p_limit: limit });
  if (limitError) {
    console.error(JSON.stringify({ event: 'ai_assist.limit_error', code: limitError.code, error: sanitizeError(limitError.message) }));
    const hint = limitError.code === 'PGRST202' || limitError.code === '42883' ? ' Run the latest supabase/schema.sql.' : '';
    return problem(`The AI assistant couldn’t start.${hint}`, 500);
  }
  if (total === null) return problem(`You’ve used all ${limit} AI requests for today. They reset at midnight UTC.`, 429);

  try {
    const output = await askJson({ system, prompt, schema, parts });
    const remaining = limit - total;
    if (body.action === 'steps') return json({ steps: cleanSteps(output), remaining });
    if (body.action === 'plan') return json({ plan: cleanPlan(output, planSize), remaining });
    if (body.action === 'summary') return json({ lines: cleanLines(output), remaining });
    return json({ tasks: cleanTasks(output), remaining });
  } catch (error) {
    const { message, status } = geminiFailure(error, 'ai_assist.error');
    // A request that failed on Gemini's side doesn't count against the person's daily limit.
    if (status !== 422) await supabase.rpc('refund_ai_request', { p_user: auth.user.id }).then(() => {}, () => {});
    return problem(message, status);
  }
});
