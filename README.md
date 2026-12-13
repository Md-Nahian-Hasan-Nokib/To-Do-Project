# Daylight

Daylight is a calm, responsive task manager built with React and Supabase. Organize personal work, plan tasks on a calendar, and optionally collaborate in shared workspaces.

## Features

- Email sign-up, sign-in, email confirmation, and password recovery
- Personal tasks and optional shared workspaces with expiring, email-bound invites
- Optional shared spaces with a description, colour, progress overview, task assignment (reminders go to the assignee), member filters, safe moving of tasks, ownership transfer, and member management
- Edit a task's title, notes and steps from its details (click the title to open them)
- Undo for deleting a task or clearing completed tasks; nothing is deleted on the server until the undo window closes
- Task priorities, categories, notes, subtasks, and recurring schedules
- Month and week calendar views, with drag-and-drop rescheduling
- Search tasks by title, category, priority, notes or step names, or in plain words ("overdue", "due this week high priority", "no date", "আজ", "জরুরি"), and filter by status or category
- Light and dark themes, responsive layout, and reduced-motion support
- Browser-local task cache and queued task changes that sync when connectivity returns
- Email and SMS task reminders, sent by the server at the chosen time even when Daylight is closed
- Notification settings with phone verification, default reminder timing, test messages and delivery status
- Optional browser push reminders through a Supabase Edge Function and scheduled job
- Download tasks as a spreadsheet (CSV), printable checklist, calendar file (.ics) or full JSON backup, from one list or all of them; import from CSV, text or Markdown lists, pasted text, Google Tasks or a Daylight backup, with a preview first
- AI assistant, free and in the browser by default, or Google Gemini when the server has a key: fill in a task from plain words or your voice (English or Bangla), pull tasks out of a pasted message, outline or photo, suggest steps, time estimates and reminders, plan your day, catch up on overdue tasks, summarise a shared space, and (Gemini) chat about your tasks. Nothing changes until you confirm it
- Warns when a new task is already on the list, and suggests who in a space has the fewest open tasks
- Optional weekly summary email on Monday mornings (off until you turn it on)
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
3. In Supabase **Authentication → Providers**, enable email/password sign-in, and keep **Confirm email** on. Shared-space invitations are accepted by the signed-in account whose email matches the invitation. With confirmation off, anyone could sign up with an invited address they don't own and join that space.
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

When a task has a reminder, Daylight emails or texts the person it's for at the reminder time: the assignee of a shared task, otherwise the person who added it. The browser doesn't need to be open, and the user doesn't need to sign in to receive it.

### How it works

1. Each task stores its reminder setting: `reminder_mode` (`none`, `offset` or `custom`), `reminder_offset_minutes` (0, 5, 15, 30, 60 or 1440), `reminder_at`, and `reminder_channel` (`default`, `email`, `sms` or `both`).
2. Database triggers turn that setting into rows in `task_reminders`, one per channel. The rows are rescheduled when the due date, reminder setting or notification preferences change, and cancelled when the task is completed, its reminder is turned off, or the task is deleted. A unique index stops a reminder that was already sent from being created again.
3. Every minute, `pg_cron` calls the `send-task-reminders` Edge Function. It claims due rows atomically (`FOR UPDATE SKIP LOCKED`), sends them, and records `sent`, `failed`, `cancelled`, or a retry.
4. Retries: temporary failures (rate limits, provider outages, network errors) are retried after 1, 5 and 15 minutes, for 4 attempts in total. Permanent failures, such as an invalid number or missing configuration, fail at once. A timed-out request is only retried with Resend, whose idempotency key prevents duplicates. Over SMTP, only failures before the message was accepted (no connection, or a temporary 4xx reply) are retried.
5. Late reminders: a reminder whose time has passed is still sent while the task's deadline is less than an hour in the past (for reminders with no deadline, while the reminder time is). After that it's cancelled as missed. For example, a "1 day before" reminder on a task due in two hours is sent straight away.
6. Reminders go only to the recipient's own **confirmed** email address and **verified** phone number, using the recipient's own notification settings, and only while they're still a member of the task's space. Users verify a phone with a 6-digit code: up to 5 codes a day, 5 attempts per code, and a 10-minute expiry. No client can write a phone number, reminder row or delivery status directly.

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
6. **Auth emails (sign-up confirmation, password reset).** Supabase's built-in sender is shared, rate-limited and often lands in spam. Under **Authentication → Emails → SMTP Settings**, turn on custom SMTP: host `smtp.gmail.com`, port `465`, username and sender email both set to your Gmail address, password set to the App Password, and sender name `Daylight`. Then, under **Templates**, paste [supabase/templates/confirmation.html](supabase/templates/confirmation.html) into **Confirm signup** (subject: "Confirm your Daylight account") and [supabase/templates/recovery.html](supabase/templates/recovery.html) into **Reset password** (subject: "Reset your Daylight password"). For the best inbox placement, use an address on your own domain with SPF, DKIM and DMARC records set up (for example through Resend or Brevo).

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

## AI assistant

Three AI features, free by default:

- **Fill with AI**: type a task in plain words, in English or Bangla, such as "submit lab report next Friday 5pm, important" or "gym every morning at 7am". The AI fills in the title, due date, repeat, priority, category and steps, and the person checks them before pressing **Add task**. If the text holds several tasks, they open in the import preview instead.
- **Read with AI**: in **Import tasks → Paste a list**, paste a message, email or course outline; the AI picks out the tasks and deadlines and shows them in the import preview.
- **Suggest steps with AI**: in a task's details, the AI adds steps that aren't there yet. They're kept only when the person saves.

Nothing the AI returns is saved without the person confirming it.

More AI features:

- **Voice**: the microphone button in the add-task box turns speech into text (English or Bangla), using the browser's own speech recognition. In Chrome and Edge that is a Google or Microsoft service; Firefox doesn't offer it, so the button is hidden there.
- **Duplicate warning**: typing a task that looks like one already on the list shows it, with **Show it**.
- **Time needed and reminder**: **Fill with AI** also suggests how long the task takes and a reminder that suits its kind (for example a day before an exam). Time needed is saved with the task once the latest schema.sql has run.
- **Plan my day**: orders today's most urgent open tasks into times that fit before 10 pm. The plan is kept in the browser for the day. Tasks without a due date can be given the planned time.
- **Catch up**: spreads overdue tasks over the coming days, a few per day, keeping each task's time of day; a custom reminder moves with its task. One **Undo** puts them all back.
- **Summarise this space**: a short status update for a shared space.
- **Smart search**: see the Features list.
- **Learning your categories**: each category you pick for a task teaches the built-in model, in this browser only. **Account menu → AI assistant…** shows its accuracy and what it learned, with **Forget what it learned**.
- **Read a photo** (Gemini only): **Import tasks → From a photo** reads a notice board, syllabus page or handwritten list. The app shrinks the photo to 1600 px before sending it.
- **Ask Daylight** (Gemini only): a chat panel that answers questions about your tasks and suggests changes. See below.

### The built-in model (free, the default)

Daylight has its own small AI model in [src/lib/assistant/](src/lib/assistant/). It runs in the browser, so it costs nothing, works offline and sends nothing anywhere. It loads (about 13 kB gzipped) and trains the first time someone presses an AI button.

| Part | File | What it does |
| --- | --- | --- |
| Date and time parser | [dateParser.js](src/lib/assistant/dateParser.js) | Rules for "tomorrow 8pm", "next Friday", "by the 15th", "in 3 days", "every morning", and Bangla such as "আগামীকাল সকাল ১০টায়" and "প্রতি শুক্রবার". |
| Text classifier | [naiveBayes.js](src/lib/assistant/naiveBayes.js) | A multinomial Naive Bayes model, trained when it loads, that picks a task's category and its kind (exam, bill, trip…). |
| Training data | [trainingData.js](src/lib/assistant/trainingData.js) | Example tasks for each category and task type, in English and Bangla, and the step template for each task type. |
| Assistant | [index.js](src/lib/assistant/index.js) | Combines them: removes date and priority words from the title, maps categories to the person's own (for example "Learning" to "Study"), finds the tasks in a message, and chooses steps. |

On tasks it never saw in training ([heldOut.js](src/lib/assistant/heldOut.js)), it picks the right category 94% of the time and the right task type 100% of the time; the tests fail if either drops below 85%. When it isn't sure, it leaves the category empty and suggests general steps. To teach it more, add examples to `trainingData.js` and run `npx vitest run src/lib/assistant`.

### Google Gemini (optional)

If the server has a Gemini API key, the same buttons use Google Gemini (`gemini-4-hydrogen` by default) through the `ai-assist` Edge Function instead, which understands freer writing. If a Gemini request fails (offline, or the daily limit is reached), the built-in model answers instead. Hover over **Fill with AI** to see which one is in use.

#### Setup

1. Run the latest [supabase/schema.sql](supabase/schema.sql) in the SQL editor. It adds the `ai_usage` table that enforces the daily limit.
2. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey), then store it as a secret and deploy the function:
   ```
   npx supabase secrets set GEMINI_API_KEY=your-key
   npx supabase functions deploy ai-assist
   ```
   To use another Gemini model, also set `GEMINI_MODEL` (for example `gemini-3.8-flash`).
3. Optional: `npx supabase secrets set AI_DAILY_LIMIT=30` sets how many AI requests each person may make per day (default 30, reset at midnight UTC).

The key stays on the server: never put it in a `VITE_` variable, which would ship it to every browser.

**Cost and privacy:** the Gemini API has a free tier with per-minute and per-day request limits; when it runs out, the app says the AI is busy and the built-in model answers. On the free tier, Google may use what is sent to improve its products (people may review it), and the privacy notice says so. A key with billing enabled is paid per token and isn't used that way. Check current limits and prices in Google AI Studio.

#### Ask Daylight (the chat)

```
npx supabase functions deploy ai-chat
```

The chat uses Gemini function calling with three tools: `find_tasks`, `list_spaces` and `propose_changes`. Its safeguards:

- **It can't change anything itself.** `propose_changes` only sends suggestions back to the app. Each one appears as a card with **Apply** and **Skip**. Applying goes through the same code as doing it by hand, including the offline queue, and a delete gets the usual **Undo**.
- **It sees only what the person can see.** Reads use a Supabase client that carries the person's own access token, so row-level security applies, and suggested changes to tasks the person can't see are dropped on the server.
- **It is never offered** deleting or leaving spaces, inviting or removing people, account or contact settings, or deleting the account.
- **Each message counts once** against the daily limit, however many tool calls it needs, with at most five rounds.
- Task titles and notes are treated as data, not instructions.

**How it's built:** the function checks the person's sign-in token, counts the request against the daily limit in one database statement, and calls Gemini with structured output (a JSON schema), so the reply has the expected shape. Thinking is set low for quick replies. A request Gemini fails on doesn't count against the daily limit. The person's text is wrapped as data, and every field is checked against the app's limits before it is returned, because Gemini ignores schema rules it doesn't support. All Gemini code is in [supabase/functions/_shared/gemini.ts](supabase/functions/_shared/gemini.ts).

## Weekly summary email

People can turn on a Monday-morning email (8 am in their own time zone) listing what's overdue, what's due in the next seven days, and what they finished in the last seven. It is off by default, needs a confirmed email address, and isn't sent in a week with nothing to report. It uses the same email settings as reminders.

1. Run the latest [supabase/schema.sql](supabase/schema.sql).
2. `npx supabase functions deploy send-weekly-digest`
3. Run [supabase/weekly-digest-cron.sql](supabase/weekly-digest-cron.sql) in the SQL editor. It uses the same Vault secrets as the reminder jobs and runs every 15 minutes. A failed send is retried on the next run within the hour.

## Personal tasks and shared spaces

**Personal** is the default list, and it's private to you. You never have to create or join a space.

A **shared space** is an optional list for a group: a study group, your family, a project team. Everyone in it can see, add, edit and complete its tasks.

- **Create:** in the sidebar, choose **New shared space**. Give it a name, and optionally what it's for and a colour.
- **Invite:** in a space, choose **Invite**, enter the person's account email, and send them the link. Links work for that email only and expire after 7 days. Inviting the same email again renews the existing link instead of making a new one. People already in the space can't be invited.
- **Overview:** the top of a space shows what it's for, progress (done out of total), what's overdue or due today, what's assigned to you, and who's in it. The counts are shortcuts to those filters.
- **Assign:** in a task's details, pick a member under **Assigned to**, or assign while adding a task. The task's reminder goes to the assignee (by their own email, SMS and push settings) instead of the person who added it. Filter the list by **Assigned to me**, **Unassigned** or a member.
- **Move:** **Move to** in a task's details moves it between Personal and your spaces, after a confirmation that says who will (or will no longer) see it. Only the person who added a task can move it. Moving clears the assignee.

### Roles

| Action | Owner | Member |
| --- | --- | --- |
| See, add, edit, complete and delete the space's tasks | ✓ | ✓ |
| See the member list (with emails) | ✓ | ✓ |
| Edit the name, description and colour | ✓ | — |
| Invite people; see, copy or revoke pending invitations | ✓ | — |
| Remove a member | ✓ | — |
| Make another member the owner (you become a member) | ✓ | — |
| Delete the space and its tasks (type its name to confirm) | ✓ | — |
| Leave the space | — (transfer first) | ✓ |

Every rule is enforced in the database (row-level security, security-definer functions and a trigger on `tasks`), not just in the app. Direct API calls get the same answer.

### What happens when…

| Event | Result |
| --- | --- |
| A member leaves or is removed | Their tasks stay in the space. Tasks assigned to them become unassigned. They get no more reminders for the space. Their open app switches to Personal and says why. |
| The owner deletes the space | The space, its tasks and their reminders are deleted for everyone. |
| A member deletes their account | Tasks they added to spaces stay, owned by the space owner. Their reminders are turned off unless someone else is assigned. Their personal tasks are deleted. |
| An owner deletes their account | Each space they own passes to its longest-standing other member. A space with only them in it is deleted. |
| Someone opens an invitation twice | Nothing happens the second time. |
| An invitation is expired, revoked, used, or for another email | A specific explanation appears instead of a generic error. |

### Database setup

Run the latest [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor. It's additive and safe to re-run:

- **New columns:** `tasks.assigned_to`, `workspaces.description` and `workspaces.color`.
- **New functions:** `create_space`, `update_workspace` and `transfer_workspace_ownership`, plus updated invitation, leave and remove functions.
- **Trigger:** a guard trigger on `tasks`.
- **Account deletion:** an account-deletion hook. It's a trigger on `auth.users` where the project allows one; otherwise it runs inside `delete_my_account()`.
- **Realtime:** membership tables added to the publication.

Until you run it, the app still loads. It hides assignment and creates spaces without a description or colour.

The same update limits task notes to 4,000 characters and steps to 100, matching the app. Both limits apply only to new and edited rows, so existing data is never rejected.

## Optional push reminders

Push reminders require browser permission and the Supabase server-side scheduler. They are separate from email and SMS reminders, are turned on per browser under **Reminders → Browser notifications on this device**, and may not work in every browser or network environment.

A push notification follows each task's own reminder setting. It arrives at the reminder time (for example 15 minutes before the deadline), only for tasks with a reminder turned on, and once per reminder. Changing the deadline or the reminder arms it again. A reminder more than an hour late is skipped, so turning push on never sends a burst of old notifications. Clicking a notification opens its task.

On a shared computer, signing out stops that browser's push reminders. A subscription left behind without signing out is dropped when the next person signs in, so nobody sees someone else's reminders. Subscriptions the browser has withdrawn are deleted the next time a reminder is sent.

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

Daylight caches a signed-in user's tasks in that browser and queues task changes locally when offline. The app itself also opens offline once it has been loaded: its service worker keeps a copy of the page and its build files (never task data, which comes from Supabase). Pending changes sync in order when the connection returns. If the server permanently rejects a queued change (for example, the task belongs to a space you were removed from), that change is discarded and reported, and the rest of the queue still syncs. Network failures, timeouts, rate limits and server errors keep the change queued for the next attempt. The queue is browser-local: clearing site data or using another browser/device can remove or omit unsynced changes. Shared-workspace membership, account actions, invitations, and push configuration require a connection.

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
src/TaskWorkspace.jsx          Signed-in workspace: task data, actions and layout
src/hooks/useTaskSync.js       Online state and the offline change queue
src/hooks/useUndoableDelete.js Deletes with an undo window
src/hooks/useWorkspaces.js     Shared spaces: list, invites and management calls
src/hooks/usePushReminders.js  Browser push subscription for this device
src/components/SpaceDialogs.jsx  New space, invite and space settings dialogs
src/components/SpaceOverview.jsx Space header: description, progress, counts, members
src/hooks/useSpaceMembers.js   Members of the space being viewed
src/lib/tasksApi.js            Task loading, with a fallback for an older schema
src/components/Composer.jsx    The add-task form (voice, duplicate warning, time needed)
src/components/SmartDialogs.jsx  Plan my day, catch up, space summary and AI insights
src/components/ChatPanel.jsx   The Ask Daylight chat and its confirmation cards
src/lib/assistant/             The built-in AI model, its planner and training data
src/lib/smartSearch.js         Plain-words search ("overdue", "due this week")
src/lib/aiApi.js, chatApi.js   Calls to the AI Edge Functions, with the built-in fallback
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
supabase/functions/send-weekly-digest/   The opt-in Monday summary email
supabase/functions/ai-assist/  Gemini for the AI buttons
supabase/functions/ai-chat/    Gemini for the chat, with read-only tools
supabase/weekly-digest-cron.sql  Weekly summary schedule (every 15 minutes)
supabase/functions/notification-contact/ Phone verification and test messages
supabase/functions/_shared/    Email/SMS providers, templates, phone parsing
supabase/tests/                Database tests run in PGlite
.env.example                   Environment variable template
```

## Security and privacy

- Database access is protected by Supabase Row Level Security policies. Review the SQL policies before adapting the schema.
- Browser code only uses the Supabase project URL, publishable key, and optional VAPID public key.
- Email and SMS provider keys exist only as Edge Function secrets. Reminders are delivered only to the recipient's (assignee's or creator's) confirmed email and code-verified phone number; stored delivery errors have addresses and numbers removed.
- Task data is cached in the browser for offline use. Avoid using the app on a shared device if that local cache is a concern; sign out and clear site data when appropriate.
- Deleting an account needs the password, and the database checks that the sign-in happened in the last 10 minutes, so a leftover session can't delete the account.
- Phone verification allows 5 tries per code, counted in the database before each check, so parallel guesses can't get extra tries.
- Account deletion removes the auth user and cascades related rows. Supabase infrastructure backups may retain deleted data until their configured retention period expires.
- The Supabase project operator can access project data as an administrator.
- The Gemini API key is an Edge Function secret only. The AI functions check the sign-in token and a per-person daily limit, and the chat can only read (under row-level security) and suggest; the person confirms every change.

## License

No license has been added yet. Add a `LICENSE` file before granting others permission to reuse or distribute this project.
