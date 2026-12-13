// The chat assistant, called through supabase.functions.invoke('ai-chat') by signed-in users.
//
//   { messages: [{ role: 'user' | 'assistant', text }], now, timezone }
//   -> { reply, proposals: [...], remaining }
//
// Gemini reads tasks through a Supabase client that carries the person's own access token, so
// row-level security decides what it can see, exactly as in the app. It cannot change anything:
// propose_changes only returns suggestions, which the app shows for the person to confirm.
// One chat turn counts as one request against AI_DAILY_LIMIT, however many tool calls it makes.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { env, sanitizeError } from '../_shared/delivery.ts';
import {
  CHAT_TOOLS, chatSystem, cleanMessages, cleanProposals, dayWindow, FIND_LIMIT, likePattern, localTime, MAX_ROUNDS, type Proposal,
} from '../_shared/chat.ts';
import { checkFinished, type Content, gemini, geminiConfigured, geminiFailure, geminiModel, thinkingFor } from '../_shared/gemini.ts';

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
const zone = (value: unknown) => {
  const name = /^[A-Za-z0-9_+\-/]{1,64}$/.test(String(value)) ? String(value) : 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name; } catch { return 'UTC'; }
};

type Space = { id: string; name: string };

async function listSpaces(db: SupabaseClient): Promise<Space[]> {
  const { data } = await db.from('workspaces').select('id,name').order('name').limit(50);
  return (data || []) as Space[];
}

async function findTasks(db: SupabaseClient, args: Record<string, unknown>, spaces: Space[], now: Date, timeZone: string) {
  const window = dayWindow(now, timeZone);
  let query = db.from('tasks').select('id,title,due_at,completed,priority,category,notes,workspace_id');
  const words = typeof args.text === 'string' ? args.text.trim().slice(0, 80) : '';
  if (words) query = query.ilike('title', likePattern(words));
  const status = args.status === 'done' || args.status === 'any' ? args.status : 'open';
  if (status !== 'any') query = query.eq('completed', status === 'done');
  if (args.due === 'overdue') query = query.lt('due_at', now.toISOString());
  if (args.due === 'today') query = query.gte('due_at', window.todayStart.toISOString()).lt('due_at', window.todayEnd.toISOString());
  if (args.due === 'this_week') query = query.gte('due_at', window.todayStart.toISOString()).lt('due_at', window.weekEnd.toISOString());
  if (args.due === 'no_date') query = query.is('due_at', null);
  if (args.space === 'personal') query = query.is('workspace_id', null);
  else if (typeof args.space === 'string' && spaces.some((space) => space.id === args.space)) query = query.eq('workspace_id', args.space);
  const { data, error } = await query.order('due_at', { ascending: true, nullsFirst: false }).limit(FIND_LIMIT + 1);
  if (error) return { error: 'Tasks could not be read.' };
  const names = new Map(spaces.map((space) => [space.id, space.name]));
  const rows = (data || []) as Record<string, unknown>[];
  return {
    tasks: rows.slice(0, FIND_LIMIT).map((task) => ({
      id: task.id, title: task.title, due: task.due_at ? localTime(String(task.due_at), timeZone) : null, done: task.completed,
      priority: task.priority || 'normal', category: task.category || '', notes: String(task.notes || '').slice(0, 200),
      space: task.workspace_id ? names.get(String(task.workspace_id)) || 'a shared space' : 'Personal',
    })),
    more: rows.length > FIND_LIMIT,
  };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return problem('Method not allowed', 405);

  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth, error: authError } = token ? await admin.auth.getUser(token) : { data: { user: null }, error: null };
  if (authError || !auth.user) return problem('Sign in again to use the assistant.', 401);
  if (!geminiConfigured()) return problem('The AI assistant isn’t set up on the server yet.', 503);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return problem('Invalid request body.'); }
  const messages = cleanMessages(body.messages);
  if (!messages) return problem('Write a message first.');
  const timeZone = zone(body.timezone);
  const now = new Date();
  const nowWords = typeof body.now === 'string' && body.now.trim() ? body.now.trim().slice(0, 80) : localTime(now.toISOString(), timeZone);

  // Reads go through the person's own token: row-level security applies to everything Gemini sees.
  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const limit = dailyLimit();
  const { data: total, error: limitError } = await admin.rpc('claim_ai_request', { p_user: auth.user.id, p_limit: limit });
  if (limitError) {
    console.error(JSON.stringify({ event: 'ai_chat.limit_error', code: limitError.code, error: sanitizeError(limitError.message) }));
    return problem('The assistant couldn’t start. Run the latest supabase/schema.sql.', 500);
  }
  if (total === null) return problem(`You’ve used all ${limit} AI requests for today. They reset at midnight UTC.`, 429);

  try {
    const spaces = await listSpaces(db);
    const spaceIds = new Set(spaces.map((space) => space.id));
    const contents: Content[] = messages.map((message) => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.text }] }));
    const model = geminiModel();
    const proposals: Proposal[] = [];
    let reply = '';
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const lastRound = round === MAX_ROUNDS - 1;
      const response = await gemini().models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: chatSystem({ now: nowWords, timezone: timeZone }),
          // On the last round, ask for words only, so the turn always ends with a reply.
          ...(lastRound ? {} : { tools: [{ functionDeclarations: CHAT_TOOLS }] }),
          maxOutputTokens: 4000,
          ...thinkingFor(model),
        },
      });
      checkFinished(response);
      const calls = response.functionCalls || [];
      if (!calls.length) { reply = (response.text || '').trim(); break; }
      const content = response.candidates?.[0]?.content;
      if (content) contents.push(content);
      const results = [];
      for (const call of calls) {
        const args = (call.args || {}) as Record<string, unknown>;
        let result: Record<string, unknown>;
        if (call.name === 'find_tasks') result = await findTasks(db, args, spaces, now, timeZone);
        else if (call.name === 'list_spaces') result = { spaces };
        else if (call.name === 'propose_changes') {
          const accepted = cleanProposals(args, spaceIds);
          proposals.push(...accepted);
          result = { shown_to_person: accepted.length, dropped: Math.max(0, (Array.isArray(args.changes) ? args.changes.length : 0) - accepted.length), note: 'Waiting for the person to confirm in the app.' };
        } else result = { error: 'Unknown tool.' };
        results.push({ functionResponse: { id: call.id, name: call.name, response: result } });
      }
      contents.push({ role: 'user', parts: results });
    }

    // Only keep changes to tasks this person can actually see (and so may change, under RLS).
    const ids = [...new Set(proposals.map((proposal) => proposal.task_id).filter(Boolean))] as string[];
    const visible = new Map<string, { title: string; workspace_id: string | null }>();
    if (ids.length) {
      const { data } = await db.from('tasks').select('id,title,workspace_id').in('id', ids);
      for (const row of data || []) visible.set(row.id, { title: row.title, workspace_id: row.workspace_id });
    }
    const checked = proposals
      .filter((proposal) => !proposal.task_id || visible.has(proposal.task_id))
      .slice(0, 10)
      .map((proposal) => ({ ...proposal, current_title: proposal.task_id ? visible.get(proposal.task_id)!.title : null }));
    if (!reply) reply = checked.length ? 'Here’s what I suggest. Check each change, then apply the ones you want.' : 'Sorry, I couldn’t work that out. Try asking another way.';
    return json({ reply: reply.slice(0, 4000), proposals: checked, remaining: limit - total });
  } catch (error) {
    const { message, status } = geminiFailure(error, 'ai_chat.error');
    if (status !== 422) await admin.rpc('refund_ai_request', { p_user: auth.user.id }).then(() => {}, () => {});
    return problem(message, status);
  }
});
