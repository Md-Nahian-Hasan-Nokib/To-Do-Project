import { createClient } from 'npm:@supabase/supabase-js@2';
import * as webpush from 'jsr:@negrel/webpush@0.5.0';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const cronSecret = Deno.env.get('REMINDER_CRON_SECRET');
  if (!cronSecret || request.headers.get('x-reminder-secret') !== cronSecret) return json({ error: 'Unauthorized' }, 401);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const rawKeys = JSON.parse(Deno.env.get('VAPID_KEYS')!);
  const vapidKeys = await webpush.importVapidKeys(rawKeys, { extractable: false });
  const appServer = await webpush.ApplicationServer.new({ contactInformation: Deno.env.get('VAPID_SUBJECT')!, vapidKeys });
  const { data: dueTasks, error } = await supabase.rpc('claim_due_tasks');
  if (error) return json({ error: 'Could not load due tasks' }, 500);

  let sent = 0;
  for (const task of dueTasks || []) {
    const { data: subscriptions } = await supabase.from('push_subscriptions').select('endpoint,subscription').eq('user_id', task.user_id);
    for (const item of subscriptions || []) {
      try {
        const subscriber = appServer.subscribe(item.subscription);
        await subscriber.pushTextMessage(JSON.stringify({ title: 'Task due now', body: task.title, tag: `task-${task.id}`, url: '/' }), { ttl: 3600 });
        sent += 1;
      } catch {
        // Expired endpoints are cleaned up by the next subscription refresh.
      }
    }
  }
  return json({ processed: dueTasks?.length || 0, sent });
});
