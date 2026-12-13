-- Weekly summary emails: run the send-weekly-digest Edge Function every 15 minutes. It only sends
-- to people who turned the summary on, on Monday between 8 and 9 am in their own time zone, once a
-- week. A failed send is retried on the next run within that hour.
--
-- Before running this script in the Supabase SQL Editor:
--   1. Run the latest supabase/schema.sql.
--   2. Set up email delivery and the Vault secrets as in supabase/task-reminders-cron.sql
--      (project_url and reminder_cron_secret are shared with the reminder jobs).
--   3. Deploy the send-weekly-digest Edge Function.
--
-- Re-running this script updates the existing job instead of adding a second one.
select cron.schedule(
  'daylight-weekly-digest',
  '*/15 * * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/send-weekly-digest',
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
--    where jobid = (select jobid from cron.job where jobname = 'daylight-weekly-digest')
--    order by start_time desc limit 10;
-- Stop the job:
--   select cron.unschedule('daylight-weekly-digest');
