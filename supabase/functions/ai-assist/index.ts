// AI help for signed-in users, called through supabase.functions.invoke('ai-assist').
//
//   { action: 'status' }                                         is the assistant set up?
//   { action: 'tasks', text, now, timezone, categories }        turn plain text into tasks
//   { action: 'steps', title, notes, existing }                 suggest steps for one task
//
// Nothing is saved here: the app shows the result and the person decides what to keep.
// Secrets: ANTHROPIC_API_KEY (required), AI_DAILY_LIMIT (optional, requests per person per day).

import Anthropic from 'npm:@anthropic-ai/sdk@1.17.0';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { env, sanitizeError } from '../_shared/delivery.ts';
import { cleanSteps, cleanTasks, MAX_INPUT_CHARS, STEPS_SCHEMA, STEPS_SYSTEM, stepsPrompt, TASKS_SCHEMA, TASKS_SYSTEM, tasksPrompt } from '../_shared/ai.ts';

const MODEL = 'claude-opus-5-5';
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

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return problem('Method not allowed', 405);

  const supabase = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth, error: authError } = token ? await supabase.auth.getUser(token) : { data: { user: null }, error: null };
  if (authError || !auth.user) return problem('Sign in again to use the AI assistant.', 401);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return problem('Invalid request body.'); }

  const configured = Boolean(env('ANTHROPIC_API_KEY'));
  if (body.action === 'status') return json({ configured, dailyLimit: dailyLimit() });
  if (!configured) return problem('The AI assistant isn’t set up on the server yet.', 503);

  // Check the input before counting the request against the daily limit.
  let system: string;
  let prompt: string;
  let schema: Record<string, unknown>;
  if (body.action === 'tasks') {
    const input = text(body.text, MAX_INPUT_CHARS + 1);
    if (!input) return problem('Write or paste something for the AI to read.');
    if (input.length > MAX_INPUT_CHARS) return problem(`That’s too long for the AI. Keep it under ${MAX_INPUT_CHARS} characters.`);
    const timezone = /^[A-Za-z0-9_+\-/]{1,64}$/.test(String(body.timezone)) ? String(body.timezone) : 'UTC';
    system = TASKS_SYSTEM; schema = TASKS_SCHEMA;
    prompt = tasksPrompt(input, { now: text(body.now, 80) || new Date().toISOString(), timezone, categories: textList(body.categories, 30, 32) });
  } else if (body.action === 'steps') {
    const title = text(body.title, 160);
    if (!title) return problem('Give the task a title first.');
    system = STEPS_SYSTEM; schema = STEPS_SCHEMA;
    prompt = stepsPrompt(title, text(body.notes, 1500), textList(body.existing, 50, 160));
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
    const output = await ask(system, prompt, schema);
    if (output === 'refused') return problem('The AI couldn’t help with this text. Try rewording it.', 422);
    return body.action === 'tasks' ? json({ tasks: cleanTasks(output), remaining: limit - total }) : json({ steps: cleanSteps(output), remaining: limit - total });
  } catch (error) {
    return failure(error);
  }
});

async function ask(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
  const client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    // If a safety classifier declines, the API retries on Anthropic's recommended fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content: prompt }],
    // Reading a short text is quick work: low effort keeps it fast. The format guarantees valid JSON.
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
  });
  if (response.stop_reason === 'refusal') return 'refused';
  if (response.stop_reason === 'max_tokens') throw new Error('The AI reply was cut off.');
  const block = response.content.find((item) => item.type === 'text');
  if (!block || block.type !== 'text') throw new Error('The AI sent no text.');
  return JSON.parse(block.text);
}

function failure(error: unknown) {
  const log = (kind: string, status?: number) => console.error(JSON.stringify({ event: 'ai_assist.error', kind, status, error: sanitizeError(String((error as Error)?.message || error)) }));
  if (error instanceof Anthropic.RateLimitError) { log('rate_limit', 429); return problem('The AI is busy right now. Try again in a minute.', 503); }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) { log('auth', error.status); return problem('The AI assistant isn’t set up correctly on the server (the API key was refused).', 503); }
  if (error instanceof Anthropic.APIConnectionError) { log('connection'); return problem('Couldn’t reach the AI service. Try again.', 502); }
  if (error instanceof Anthropic.APIError) { log('api', error.status); return problem('The AI service had a problem. Try again.', 502); }
  log(error instanceof SyntaxError ? 'bad_json' : 'unexpected');
  return problem('The AI reply couldn’t be read. Try again.', 502);
}
