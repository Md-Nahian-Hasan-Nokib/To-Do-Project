// Delivers due email and SMS task reminders. Called every minute by pg_cron
// (supabase/task-reminders-cron.sql) with the x-reminder-secret header; never by browsers.
//
// Flow per run: claim_due_reminders() atomically moves due rows to 'processing', each row is
// delivered, then marked 'sent', rescheduled for a retry, 'failed' or 'cancelled'.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { type DeliveryResult, env, maskEmail, maskPhone, safeEqual, sanitizeError } from '../_shared/delivery.ts';
import { isValidEmail, sendEmail } from '../_shared/email.ts';
import { appLinks, reminderEmail, reminderSms } from '../_shared/messages.ts';
import { sendSms } from '../_shared/sms.ts';
import { decideOutcome, isStale, type ClaimedReminder } from './policy.ts';

const BATCH_SIZE = 50;
const CONCURRENCY = 5;
const RUN_BUDGET_MS = 100_000;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const cronSecret = env('REMINDER_CRON_SECRET');
  if (!cronSecret || !safeEqual(request.headers.get('x-reminder-secret') || '', cronSecret)) return json({ error: 'Unauthorized' }, 401);

  const supabase = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const totals = { processed: 0, sent: 0, retried: 0, failed: 0, cancelled: 0 };
  const startedAt = Date.now();

  while (Date.now() - startedAt < RUN_BUDGET_MS) {
    const { data, error } = await supabase.rpc('claim_due_reminders', { p_limit: BATCH_SIZE });
    if (error) {
      console.error(JSON.stringify({ event: 'reminders.claim_failed', code: error.code, message: sanitizeError(error.message) }));
      return json({ error: 'Could not claim due reminders', ...totals }, 500);
    }
    const batch = (data || []) as ClaimedReminder[];
    if (!batch.length) break;
    await runWithConcurrency(batch, CONCURRENCY, async (reminder) => {
      const outcome = await processReminder(supabase, reminder);
      totals.processed += 1;
      totals[outcome] += 1;
    });
    if (batch.length < BATCH_SIZE) break;
  }
  return json(totals);
});

type Outcome = 'sent' | 'retried' | 'failed' | 'cancelled';

async function processReminder(supabase: SupabaseClient, reminder: ClaimedReminder): Promise<Outcome> {
  const now = new Date();
  try {
    if (reminder.task_completed) return finish(supabase, reminder, { status: 'cancelled', last_error: 'Task completed' });
    if (isStale(reminder, now)) return finish(supabase, reminder, { status: 'cancelled', last_error: 'Missed: the reminder came due more than an hour after the deadline passed' });

    let recipient: string;
    let result: DeliveryResult;
    const details = { title: reminder.task_title, dueAt: reminder.task_due_at, timezone: reminder.timezone, now };

    if (reminder.channel === 'email') {
      if (!reminder.email_enabled) return finish(supabase, reminder, { status: 'cancelled', last_error: 'Email reminders are turned off' });
      if (!reminder.email || !reminder.email_confirmed || !isValidEmail(reminder.email)) return finish(supabase, reminder, { status: 'failed', last_error: 'The account has no confirmed email address' });
      recipient = maskEmail(reminder.email);
      const links = appLinks(reminder.task_id);
      const message = reminderEmail({ ...details, name: reminder.display_name || '', notes: reminder.task_notes || '', priority: reminder.task_priority, workspaceName: reminder.workspace_name, ...links });
      result = await sendEmail({ to: reminder.email, toName: reminder.display_name || undefined, ...message, idempotencyKey: `task-reminder/${reminder.reminder_id}`, unsubscribeUrl: links.settingsUrl });
    } else {
      if (!reminder.sms_enabled) return finish(supabase, reminder, { status: 'cancelled', last_error: 'SMS reminders are turned off' });
      if (!reminder.phone_e164 || !reminder.phone_verified) return finish(supabase, reminder, { status: 'failed', last_error: 'The account has no verified phone number' });
      recipient = maskPhone(reminder.phone_e164);
      result = await sendSms(reminder.phone_e164, reminderSms(details));
    }

    const outcome = decideOutcome(result, reminder.attempt_count, now);
    if (outcome.status === 'sent') {
      console.log(JSON.stringify({ event: 'reminders.sent', reminder_id: reminder.reminder_id, channel: reminder.channel }));
      return finish(supabase, reminder, { status: 'sent', sent_at: now.toISOString(), recipient, provider_message_id: outcome.providerMessageId?.slice(0, 200) ?? null, last_error: null });
    }
    console.error(JSON.stringify({ event: 'reminders.delivery_failed', reminder_id: reminder.reminder_id, channel: reminder.channel, attempt: reminder.attempt_count, will_retry: outcome.status === 'pending', error: outcome.error }));
    if (outcome.status === 'pending') return finish(supabase, reminder, { status: 'pending', next_attempt_at: outcome.nextAttemptAt, recipient, last_error: outcome.error });
    return finish(supabase, reminder, { status: 'failed', recipient, last_error: outcome.error });
  } catch (error) {
    // Something unexpected in our own code: record it rather than leave the row in 'processing'.
    const message = sanitizeError(error instanceof Error ? error.message : String(error));
    console.error(JSON.stringify({ event: 'reminders.unexpected_error', reminder_id: reminder.reminder_id, error: message }));
    return finish(supabase, reminder, { status: 'failed', last_error: `Unexpected error: ${message}` });
  }
}

async function finish(supabase: SupabaseClient, reminder: ClaimedReminder, patch: Record<string, unknown>): Promise<Outcome> {
  const { error } = await supabase.from('task_reminders')
    .update({ ...patch, locked_at: null, updated_at: new Date().toISOString() })
    .eq('id', reminder.reminder_id)
    .eq('status', 'processing');
  if (error) console.error(JSON.stringify({ event: 'reminders.record_failed', reminder_id: reminder.reminder_id, code: error.code, message: sanitizeError(error.message) }));
  return patch.status === 'pending' ? 'retried' : (patch.status as Outcome);
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const item = items[next++]; await worker(item); }
  });
  await Promise.all(lanes);
}
