import { createClient } from 'npm:@supabase/supabase-js@2';
import * as webpush from 'jsr:@negrel/webpush@0.5.0';
import { safeEqual } from '../_shared/delivery.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const cronSecret = Deno.env.get('REMINDER_CRON_SECRET');
  if (!cronSecret || !safeEqual(request.headers.get('x-reminder-secret') || '', cronSecret)) return json({ error: 'Unauthorized' }, 401);

  // Check configuration before claiming tasks, so a missing secret never marks tasks as notified.
  const missing = ['VAPID_KEYS', 'VAPID_SUBJECT'].filter((name) => !Deno.env.get(name));
  if (missing.length) {
    console.error(JSON.stringify({ event: 'push_reminders.unconfigured', missing }));
    return json({ error: `Browser push is not configured: set ${missing.join(' and ')}.` }, 500);
  }
  let appServer: webpush.ApplicationServer;
  try {
    const vapidKeys = await webpush.importVapidKeys(JSON.parse(Deno.env.get('VAPID_KEYS')!), { extractable: false });
    appServer = await webpush.ApplicationServer.new({ contactInformation: Deno.env.get('VAPID_SUBJECT')!, vapidKeys });
  } catch (error) {
    console.error(JSON.stringify({ event: 'push_reminders.bad_config', error: String(error) }));
    return json({ error: 'Browser push is misconfigured: VAPID_KEYS must be the JSON key pair and VAPID_SUBJECT a mailto: or https: URL.' }, 500);
  }

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: dueTasks, error } = await supabase.rpc('claim_due_tasks');
  if (error) return json({ error: 'Could not load due tasks' }, 500);

  let sent = 0;
  let failed = 0;
  const gone: string[] = [];
  for (const task of dueTasks || []) {
    const { data: subscriptions } = await supabase.from('push_subscriptions').select('endpoint,subscription').eq('user_id', task.user_id);
    for (const item of subscriptions || []) {
      try {
        const subscriber = appServer.subscribe(item.subscription);
        await subscriber.pushTextMessage(JSON.stringify({ title: 'Task reminder', body: task.title, tag: `task-${task.id}`, url: `/?task=${task.id}` }), { ttl: 3600 });
        sent += 1;
      } catch (pushError) {
        // 404/410: the browser dropped this subscription for good, so stop sending to it.
        const status = pushError instanceof webpush.PushMessageError ? pushError.response.status : 0;
        if (status === 404 || status === 410) gone.push(item.endpoint);
        else {
          failed += 1;
          console.error(JSON.stringify({ event: 'push_reminders.failed', status, error: String(pushError).slice(0, 200) }));
        }
      }
    }
  }
  if (gone.length) await supabase.from('push_subscriptions').delete().in('endpoint', gone);
  return json({ processed: dueTasks?.length || 0, sent, failed, removed: gone.length });
});
