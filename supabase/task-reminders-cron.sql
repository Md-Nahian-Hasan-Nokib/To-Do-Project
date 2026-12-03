-- Email and SMS task reminders: run the send-task-reminders Edge Function every minute.
--
-- Before running this script in the Supabase SQL Editor:
--   1. Run the latest supabase/schema.sql.
--   2. Enable the pg_cron and pg_net extensions (Database -> Extensions).
--   3. Store two secrets in Vault (Project Settings -> Vault, or SQL below):
--        project_url          https://YOUR_PROJECT_REF.supabase.co
--        reminder_cron_secret the same value as the REMINDER_CRON_SECRET Edge Function secret
--      select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co', 'project_url');
--      select vault.create_secret('a-long-random-string', 'reminder_cron_secret');
--   4. Deploy the send-task-reminders Edge Function.
--
-- Re-running this script updates the existing job instead of adding a second one.
select cron.schedule(
  'daylight-task-reminders',
  '* * * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/send-task-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-reminder-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $$
);

-- Check recent runs:
--   select status, return_message, start_time from cron.job_run_details
--    where jobid = (select jobid from cron.job where jobname = 'daylight-task-reminders')
--    order by start_time desc limit 10;
-- Check the Edge Function's responses (processed/sent/retried/failed counts):
--   select status_code, content, created from net._http_response order by created desc limit 10;
-- Stop the job:
--   select cron.unschedule('daylight-task-reminders');
