// Sends the opt-in Monday summary email. Called by pg_cron (supabase/weekly-digest-cron.sql) with
// the x-reminder-secret header; claim_weekly_digests picks the people whose Monday 8 am it is.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { maskEmail, safeEqual } from '../_shared/delivery.ts';
import { emailConfig, sendEmail } from '../_shared/email.ts';
import { appLinks } from '../_shared/messages.ts';
import { type DigestTask, digestEmail, digestSections } from '../_shared/digest.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Claimed = { user_id: string; email: string; timezone: string };

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const cronSecret = Deno.env.get('REMINDER_CRON_SECRET');
  if (!cronSecret || !safeEqual(request.headers.get('x-reminder-secret') || '', cronSecret)) return json({ error: 'Unauthorized' }, 401);
  // Check email settings before claiming anyone, so a missing secret never marks a digest as sent.
  const config = emailConfig();
  if (!config.configured) {
    console.error(JSON.stringify({ event: 'weekly_digest.unconfigured', missing: config.missing }));
    return json({ error: `Email is not configured: set ${config.missing.join(', ')}.` }, 500);
  }

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: claimed, error } = await supabase.rpc('claim_weekly_digests', { p_limit: 100 });
  if (error) return json({ error: 'Could not load weekly digests' }, 500);

  const now = new Date();
  const { settingsUrl } = appLinks();
  const appUrl = settingsUrl ? new URL('/', settingsUrl).href : null;
  let sent = 0;
  let empty = 0;
  let failed = 0;
  for (const person of (claimed || []) as Claimed[]) {
    // The service role bypasses row-level security, so filter to this person's own tasks:
    // their personal ones, and shared ones assigned to them.
    const { data: tasks, error: taskError } = await supabase.from('tasks')
      .select('id,title,due_at,completed,completed_at,priority')
      .or(`and(user_id.eq.${person.user_id},workspace_id.is.null),assigned_to.eq.${person.user_id}`)
      .limit(1000);
    const message = taskError ? null : digestEmail(digestSections((tasks || []) as DigestTask[], now), { name: '', timezone: person.timezone, appUrl, settingsUrl });
    if (!taskError && !message) { empty += 1; continue; } // Nothing to say this week: no email.
    const result = message
      ? await sendEmail({ to: person.email, ...message, idempotencyKey: `weekly-digest/${person.user_id}/${now.toISOString().slice(0, 10)}`, unsubscribeUrl: settingsUrl })
      : { ok: false as const, retryable: true, error: 'Tasks could not be loaded' };
    if (result.ok) { sent += 1; continue; }
    failed += 1;
    console.error(JSON.stringify({ event: 'weekly_digest.failed', to: maskEmail(person.email), error: result.error }));
    // Let the next run (within the same hour) try again.
    await supabase.from('weekly_digests').update({ last_sent_at: null }).eq('user_id', person.user_id);
  }
  return json({ processed: claimed?.length || 0, sent, empty, failed });
});
