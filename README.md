# Daylight

Daylight is a local React task app backed by Supabase Auth and Postgres. It supports email accounts, private personal tasks, and optional shared workspaces protected by row-level security.

## Requirements

- Node.js 22.12 or newer (`.nvmrc` selects Node 22)
- A Supabase project for accounts and saved tasks

## Supabase setup

1. Create a Supabase project.
2. In the Supabase SQL Editor, run [`supabase/schema.sql`](supabase/schema.sql). This creates the tasks table, per-user row-level security policies, restricted database grants, collaboration tables and invite functions, and the account deletion function. If you already use Daylight, run this file again to add the due-date, priority, category, notes, subtasks, recurrence, and workspace columns. It also adds tasks to the Supabase Realtime publication for live updates.
3. In Supabase Auth, enable email/password sign-in and email confirmation. Set the minimum password length to at least 10 characters.
4. In Auth URL Configuration, allow `http://localhost:5173` as a redirect URL and use it as the Site URL while developing locally.
5. Copy `.env.example` to `.env.local`. Set the project URL and publishable key from the Supabase project Connect dialog:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-publishable-key
   ```

   These are browser-side project settings. Never put a service-role key, secret key, or database password in this file.

## Run locally

In PowerShell, from the project folder:

```powershell
npm.cmd ci
npm.cmd run dev
```

Open http://localhost:5173. If the setup screen appears, check that `.env.local` is beside `package.json`, has real project values, and restart the dev server after editing it.

Stop the server with **Ctrl+C**.

## Background push reminders

Push reminders work after the browser tab closes only after the Supabase function and scheduler are configured:

1. Generate a VAPID key pair with Deno: `deno run https://raw.githubusercontent.com/negrel/webpush/master/cmd/generate-vapid-keys.ts`. Put the public application-server key in `.env.local` as `VITE_VAPID_PUBLIC_KEY=...`; keep the private key out of the frontend.
2. In Supabase Edge Function secrets, set `VAPID_KEYS` to the full generated JSON key object, `VAPID_SUBJECT` to a real contact such as `mailto:you@example.com`, and `REMINDER_CRON_SECRET` to a long random value.
3. Deploy `supabase/functions/send-due-reminders` to your Supabase project with JWT verification disabled for this function. It authenticates scheduler calls using the `x-reminder-secret` value.
4. Enable `pg_cron`, `pg_net`, and Vault in Supabase. Store the project URL as Vault secret `project_url` and the same random scheduler secret as `reminder_cron_secret`.
5. Run [`supabase/reminders-cron.sql`](supabase/reminders-cron.sql) in the SQL Editor. It checks for due tasks once a minute.
6. Restart the local Vite server, sign in, and enable **Reminders** in Daylight. Allow browser notifications.

Push delivery depends on the browser's push service and the Supabase scheduler. A device must have enabled reminders at least once while signed in. The reminder sender uses the Deno Web Push library; review its [security note](https://github.com/negrel/webpush) before using it for a public service.

## Quality checks

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run build
```

The build output is written to `dist/` for local inspection.

## Features

- Email registration, confirmation, sign-in, and password reset
- Personal and shared tasks: add, search, complete, filter, and delete
- Optional due date and time for tasks, with a month calendar and day agenda
- Task priority and category labels, searchable alongside task titles
- User-defined categories and category filtering
- Daily, weekly, and monthly recurring tasks
- Task notes and checkable subtasks
- Month and week calendar views; drag a task to a different date to reschedule it
- Live updates between open sessions through Supabase Realtime
- Shared workspaces with email-bound, expiring invite links
- Optional browser notifications when a task reaches its due date (enable with **Reminders** in the app header)
- Download and import task backups as JSON (imports append tasks to the active workspace)
- Delete an account after password confirmation
- Responsive, keyboard-accessible interface

Task changes are saved in Supabase. To share tasks, create a shared space, invite a collaborator by email, then send them the copied invitation link separately. The invite only works for a signed-in account with that email and expires after seven days. Push reminders need the server configuration above. Full offline editing and sync are not implemented yet. An AI assistant would need a securely configured server-side provider; do not place AI or push secrets in `.env.local` or frontend code. The Supabase project operator can access the database as an administrator. Account deletion removes the auth user and cascades their task rows; infrastructure backups may retain deleted data until their configured retention period expires.
