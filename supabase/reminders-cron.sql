-- Supabase Dashboard: enable pg_cron and pg_net before running this script.
-- Store project_url and reminder_cron_secret in Supabase Vault first.
select cron.schedule(
  'daylight-due-reminders',
  '* * * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/send-due-reminders',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminder-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    );
  $$
);
