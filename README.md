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
- Optional push reminders through a Supabase Edge Function and scheduled job
- JSON task backup export and import
- Account deletion after password confirmation

## Tech stack

- React 18, Vite, and JavaScript
- Lucide icons and the self-hosted Schibsted Grotesk typeface
- Supabase Auth, Postgres, Row Level Security, and Realtime
- Supabase Edge Functions for optional push reminders
- Vitest and React Testing Library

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

## Optional push reminders

Push reminders require browser permission and the Supabase server-side scheduler. They are separate from in-app task reminders and may not work in every browser or network environment.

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
npm test          # Run tests
npm run build     # Create the production build in dist/
npm run preview   # Preview the built app locally
```

## Project structure

```text
src/App.jsx                    App root: theme, session and screen routing
src/TaskWorkspace.jsx          Signed-in workspace: task data, sync, offline queue and actions
src/components/                Auth, sidebar, day arc, task rows, calendar, dialogs and menus
src/lib/taskUtils.js           Date, grouping, cache and offline-queue helpers
src/index.css                  Design tokens (colour, type, radius, shadow) for light and dark
src/App.css                    Component styles
public/                        Static files, web manifest, and notification service worker
supabase/schema.sql            Database schema, access policies, and functions
supabase/reminders-cron.sql    Optional push reminder schedule
supabase/functions/            Optional Supabase Edge Functions
.env.example                   Environment variable template
```

## Security and privacy

- Database access is protected by Supabase Row Level Security policies. Review the SQL policies before adapting the schema.
- Browser code only uses the Supabase project URL, publishable key, and optional VAPID public key.
- Task data is cached in the browser for offline use. Avoid using the app on a shared device if that local cache is a concern; sign out and clear site data when appropriate.
- Account deletion removes the auth user and cascades related rows. Supabase infrastructure backups may retain deleted data until their configured retention period expires.
- The Supabase project operator can access project data as an administrator.

## License

No license has been added yet. Add a `LICENSE` file before granting others permission to reuse or distribute this project.
