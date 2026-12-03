# Daylight

Daylight is a calm, responsive task manager built with React and Supabase. Organize personal work, plan tasks on a calendar, and optionally collaborate in shared workspaces.

## Features

- Email sign-up, sign-in, email confirmation, and password recovery
- Personal tasks and optional shared workspaces with expiring, email-bound invites
- Task priorities, categories, notes, subtasks, and recurring schedules
- Month and week calendar views, with drag-and-drop rescheduling
- Search and filter tasks by status, title, or category
- Light and dark themes, responsive layout, and reduced-motion support
- Browser-local task cache and queued task changes that sync when connectivity returns
- Email and SMS task reminders, sent by the server at the chosen time even when Daylight is closed
- Notification settings with phone verification, default reminder timing, test messages and delivery status
- Optional browser push reminders through a Supabase Edge Function and scheduled job
- JSON task backup export and import
- Account deletion after password confirmation

## Tech stack

- React 18, Vite, and JavaScript
- Lucide icons and the self-hosted Schibsted Grotesk typeface
- Supabase Auth, Postgres, Row Level Security, and Realtime
- Supabase Edge Functions (Deno) and pg_cron for scheduled reminders
- Gmail (or any mailbox) over SMTP, Resend or Brevo for email; Alpha SMS (sms.net.bd) or Twilio for SMS
- Vitest and React Testing Library; Deno tests for Edge Functions; PGlite for database tests

## Requirements

- Node.js 22.12 or newer (the included `.nvmrc` selects Node 22)
- npm
- A Supabase project

## Quick start

1. Clone this repository and open the project directory.
2. Install dependencies:

   ```sh
   npm ci
   ```

3. Create a Supabase project and configure its database using the [Supabase setup](#supabase-setup) below.
4. Copy `.env.example` to `.env.local` and fill in your Supabase project URL and publishable key.
5. Start the development server:

   ```sh
   npm run dev
   ```

6. Open [http://localhost:5173](http://localhost:5173).

Stop the server with **Ctrl+C**. Restart it after changing `.env.local`.

### Windows PowerShell

```powershell
npm.cmd ci
Copy-Item .env.example .env.local
notepad .env.local
npm.cmd run dev
```

## Supabase setup

1. Create a Supabase project.
2. Open the Supabase **SQL Editor**, paste the contents of [`supabase/schema.sql`](supabase/schema.sql), and run it. It creates or upgrades the task and collaboration tables, policies, grants, and database functions. Run the script again after pulling schema updates.
3. In Supabase **Authentication → Providers**, enable email/password sign-in. Configure email confirmation to suit your project.
4. In **Authentication → URL Configuration**, add `http://localhost:5173` to the allowed redirect URLs. Use that as the Site URL during local development.
5. In the Supabase project settings, find the project URL and publishable key. Copy `.env.example` to `.env.local` and fill in:

   ```dotenv
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_ANON_KEY=your-publishable-key
   VITE_VAPID_PUBLIC_KEY=your-vapid-public-key
   ```

   `VITE_SUPABASE_ANON_KEY` accepts the Supabase publishable key used by this app. These `VITE_` values are included in browser code, so they must never contain secrets. Do not add a Supabase service-role key, secret key, database password, or VAPID private key here.

6. Start or restart Vite with `npm run dev`, then create an account in Daylight.

## Email and SMS reminders

When a task has a reminder, Daylight emails or texts the owner at the reminder time. The browser doesn't need to be open, and the user doesn't need to sign in to receive it.

### How it works

1. Each task stores its reminder setting: `reminder_mode` (`none`, `offset` or `custom`), `reminder_offset_minutes` (0, 5, 15, 30, 60 or 1440), `reminder_at`, and `reminder_channel` (`default`, `email`, `sms` or `both`).
2. Database triggers turn that setting into rows in `task_reminders`, one per channel. The rows are rescheduled when the due date, reminder setting or notification preferences change, and cancelled when the task is completed, its reminder is turned off, or the task is deleted. A unique index stops a reminder that was already sent from being created again.
3. Every minute, `pg_cron` calls the `send-task-reminders` Edge Function. It claims due rows atomically (`FOR UPDATE SKIP LOCKED`), sends them, and records `sent`, `failed`, `cancelled`, or a retry.
4. Retries: temporary failures (rate limits, provider outages, network errors) are retried after 1, 5 and 15 minutes, for 4 attempts in total. Permanent failures, such as an invalid number or missing configuration, fail at once. A timed-out request is only retried with Resend, whose idempotency key prevents duplicates. Over SMTP, only failures before the message was accepted (no connection, or a temporary 4xx reply) are retried.
5. Late reminders: a reminder whose time has passed is still sent while the task's deadline is less than an hour in the past (for reminders with no deadline, while the reminder time is). After that it's cancelled as missed. For example, a "1 day before" reminder on a task due in two hours is sent straight away.
6. Reminders go only to the task owner's own **confirmed** email address and **verified** phone number. Users verify a phone with a 6-digit code: up to 5 codes a day, 5 attempts per code, and a 10-minute expiry. No client can write a phone number, reminder row or delivery status directly.

"1 day before" uses the same local time on the previous day in the user's saved time zone, so daylight-saving changes are handled. Times in messages are shown in that time zone, which Daylight sets from the browser on first use and which can be changed in Notification settings.

### Setup

1. **Database.** Run the latest [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor. It's safe to re-run.
2. **Choose providers.**
   - Email without a domain: `EMAIL_PROVIDER=smtp` with a Gmail account and a [Google App Password](https://myaccount.google.com/apppasswords) (needs 2-Step Verification), on `smtp.gmail.com` port 465. Supabase blocks outbound ports 25 and 587, so use 465. Gmail allows about 500 emails a day.
   - Email with your own domain: [Resend](https://resend.com) or [Brevo](https://www.brevo.com), with the domain verified. Both reject free sender addresses such as @gmail.com, so the functions refuse that combination with a clear error instead of reporting a send that would be dropped.
   - SMS: [Alpha SMS / sms.net.bd](https://sms.net.bd/api) for Bangladeshi numbers, delivered over local operator routes, or [Twilio](https://www.twilio.com) for international numbers. SMS is optional; without it, email reminders work and SMS options stay disabled.
3. **Secrets.** Copy [`supabase/functions/.env.example`](supabase/functions/.env.example) to `supabase/functions/.env` (git-ignored), fill it in, and upload it:

   ```sh
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx supabase secrets set --env-file supabase/functions/.env
   ```

4. **Deploy the functions.** [`supabase/config.toml`](supabase/config.toml) already turns gateway JWT checks off for both functions. `send-task-reminders` checks the `x-reminder-secret` header, and `notification-contact` checks the user's access token itself.

   ```sh
   npx supabase functions deploy send-task-reminders
   npx supabase functions deploy notification-contact
   ```

5. **Scheduler.** Enable the `pg_cron` and `pg_net` extensions. Store `project_url` and `reminder_cron_secret` in Vault (the same value as `REMINDER_CRON_SECRET`), then run [`supabase/task-reminders-cron.sql`](supabase/task-reminders-cron.sql). The script also lists queries for checking job runs.
6. **Auth emails.** For production, also configure custom SMTP under **Authentication → Emails**. Supabase's built-in sender is rate-limited, and users need a confirmed email address to receive reminders.

### Environment variables (Edge Function secrets)

| Variable | Required | Purpose |
| --- | --- | --- |
| `REMINDER_CRON_SECRET` | Yes | Shared secret between pg_cron and `send-task-reminders` |
| `APP_URL` | Recommended | Public app URL for the "Open task" and settings links in emails |
| `APP_ORIGIN` | No | Restricts which site may call `notification-contact` (CORS) |
| `EMAIL_PROVIDER` | For email | `smtp`, `resend` or `brevo` |
| `EMAIL_FROM` | For email | Sender, e.g. `Daylight <reminders@your-domain.com>`. With Gmail SMTP, use the same Gmail address as `SMTP_USER` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | `smtp` | Mail server (port 465), login and password. For Gmail, the password is an App Password |
| `EMAIL_API_KEY` | `resend`, `brevo` | Provider API key |
| `EMAIL_REPLY_TO` | No | Reply-to address |
| `SMS_PROVIDER` | For SMS | `alpha_sms` or `twilio` |
| `SMS_API_KEY`, `SMS_SENDER_ID` | Alpha SMS | API key; sender ID is optional (needs approval) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID` | Twilio | Twilio credentials and sender |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected into Edge Functions by Supabase. No new browser (`VITE_`) variables are needed, and none of these secrets should ever be put in `.env.local`.

### Testing the workflow

Automated checks (none of them send real messages):

```sh
npm test                 # UI: reminder fields, defaults, settings, delivery status, email links
npm run test:db          # Database: scheduling, rescheduling, cancellation, dedupe, claiming, retries, DST, RLS
npm run test:functions   # Edge Functions: retry policy, templates, phone parsing, provider responses (needs Deno)
npm run check:functions  # Type-check the Edge Functions (needs Deno)
```

End-to-end, once deployed:

1. Open **Reminders** (top bar) → **Send test email**. If you've configured SMS, add your number, enter the code, and use **Send test SMS**.
2. Add a task due in 20 minutes with the "15 minutes before" reminder. The toast confirms the scheduled time.
3. Close the browser. The email or SMS should arrive within a minute of the reminder time.
4. In Supabase, check `select status, sent_at, last_error from task_reminders order by created_at desc;`. In the app, open the task's details or **Reminders → Recent reminders** to see the delivery status.
5. Reschedule, complete, or delete a task, or turn its reminder off. Its pending reminder shows as cancelled (or is removed, for deleted tasks), and nothing is sent.

## Optional push reminders

Push reminders require browser permission and the Supabase server-side scheduler. They are separate from email and SMS reminders, are turned on per browser under **Reminders → Browser notifications on this device**, and may not work in every browser or network environment.

1. Generate a VAPID key pair using a trusted Web Push tool. Put only its public key in `.env.local` as `VITE_VAPID_PUBLIC_KEY`.
2. In Supabase Edge Function secrets, configure:
   - `VAPID_KEYS`: the full key-pair JSON, including the private key
   - `VAPID_SUBJECT`: a contact URI such as `mailto:you@example.com`
   - `REMINDER_CRON_SECRET`: a long random secret
3. Deploy `supabase/functions/send-due-reminders` to your Supabase project with JWT verification disabled for this function. The function validates calls using `x-reminder-secret`.
4. Enable `pg_cron`, `pg_net`, and Vault in Supabase. Store the project URL in Vault as `project_url` and the same scheduler secret as `reminder_cron_secret`.
5. Run [`supabase/reminders-cron.sql`](supabase/reminders-cron.sql) in the Supabase SQL Editor.
6. Restart the local app, sign in, enable **Reminders**, and allow notifications in the browser.

Never commit VAPID private keys or scheduler secrets. If a private key has been shared or committed, replace it and update the corresponding Supabase secret and local public key.

## Offline behavior

Daylight caches a signed-in user's tasks in that browser and queues task changes locally when offline. Pending changes sync when the connection returns. The queue is browser-local: clearing site data or using another browser/device can remove or omit unsynced changes. Shared-workspace membership, account actions, invitations, and push configuration require a connection.

## Development commands

```sh
npm run dev       # Start the local development server
npm run lint      # Check source code
npm test          # Run UI tests
npm run test:db   # Run database tests (PGlite)
npm run test:functions  # Run Edge Function tests (requires Deno)
npm run build     # Create the production build in dist/
npm run preview   # Preview the built app locally
```

## Project structure

```text
src/App.jsx                    App root: theme, session and screen routing
src/TaskWorkspace.jsx          Signed-in workspace: task data, sync, offline queue and actions
src/components/                Auth, sidebar, day arc, task rows, calendar, dialogs and menus
src/lib/taskUtils.js           Date, grouping, cache and offline-queue helpers
src/lib/reminders.js           Reminder options, schedule preview and labels
src/components/NotificationSettings.jsx  Email/SMS preferences, phone verification, delivery status
src/components/ReminderFields.jsx        Reminder timing and delivery controls for tasks
src/index.css                  Design tokens (colour, type, radius, shadow) for light and dark
src/App.css                    Component styles
public/                        Static files, web manifest, and notification service worker
supabase/schema.sql            Database schema, access policies, and functions
supabase/reminders-cron.sql    Optional push reminder schedule
supabase/task-reminders-cron.sql  Email/SMS reminder schedule (every minute)
supabase/functions/send-task-reminders/  Scheduled email/SMS delivery
supabase/functions/notification-contact/ Phone verification and test messages
supabase/functions/_shared/    Email/SMS providers, templates, phone parsing
supabase/tests/                Database tests run in PGlite
.env.example                   Environment variable template
```

## Security and privacy

- Database access is protected by Supabase Row Level Security policies. Review the SQL policies before adapting the schema.
- Browser code only uses the Supabase project URL, publishable key, and optional VAPID public key.
- Email and SMS provider keys exist only as Edge Function secrets. Reminders are delivered only to the task owner's confirmed email and code-verified phone number; stored delivery errors have addresses and numbers removed.
- Task data is cached in the browser for offline use. Avoid using the app on a shared device if that local cache is a concern; sign out and clear site data when appropriate.
- Account deletion removes the auth user and cascades related rows. Supabase infrastructure backups may retain deleted data until their configured retention period expires.
- The Supabase project operator can access project data as an administrator.

## License

No license has been added yet. Add a `LICENSE` file before granting others permission to reuse or distribute this project.
