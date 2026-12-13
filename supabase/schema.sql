-- Run this migration in the Supabase SQL editor before enabling the app.
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 160),
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  due_at timestamptz,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  category text not null default '' check (char_length(category) <= 32),
  notes text not null default '',
  subtasks jsonb not null default '[]'::jsonb,
  repeat_rule text not null default 'none',
  series_id uuid,
  workspace_id uuid,
  reminder_sent_at timestamptz
);

-- Also upgrade projects that already created the tasks table.
alter table public.tasks add column if not exists due_at timestamptz;
alter table public.tasks add column if not exists priority text not null default 'normal';
alter table public.tasks add column if not exists category text not null default '';
alter table public.tasks add column if not exists notes text not null default '';
alter table public.tasks add column if not exists subtasks jsonb not null default '[]'::jsonb;
alter table public.tasks add column if not exists repeat_rule text not null default 'none';
alter table public.tasks add column if not exists series_id uuid;
alter table public.tasks add column if not exists workspace_id uuid;
alter table public.tasks add column if not exists reminder_sent_at timestamptz;
-- Who a shared task is assigned to (a member of its space). Reminders go to them instead of the creator.
alter table public.tasks add column if not exists assigned_to uuid references auth.users (id) on delete set null;
alter table public.tasks drop constraint if exists tasks_priority_check;
alter table public.tasks add constraint tasks_priority_check check (priority in ('low', 'normal', 'high'));
alter table public.tasks drop constraint if exists tasks_category_check;
alter table public.tasks add constraint tasks_category_check check (char_length(category) <= 32);
alter table public.tasks drop constraint if exists tasks_subtasks_check;
alter table public.tasks add constraint tasks_subtasks_check check (jsonb_typeof(subtasks) = 'array');
alter table public.tasks drop constraint if exists tasks_repeat_rule_check;
alter table public.tasks add constraint tasks_repeat_rule_check check (repeat_rule in ('none', 'daily', 'weekly', 'monthly'));
create unique index if not exists tasks_series_due_at_idx on public.tasks (series_id, due_at) where series_id is not null and due_at is not null;
-- reset_due_reminder() and its trigger are defined after the reminder columns, further down.

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create table if not exists public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invite_token uuid not null unique default gen_random_uuid(),
  invite_email text not null,
  created_by uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
do $$ begin
  alter table public.tasks add constraint tasks_workspace_id_fkey foreign key (workspace_id) references public.workspaces (id) on delete cascade;
exception when duplicate_object then null;
end; $$;
create index if not exists workspace_members_user_idx on public.workspace_members (user_id);

create or replace function public.is_workspace_member(target_workspace uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.workspace_members where workspace_id = target_workspace and user_id = (select auth.uid()));
$$;
revoke all on function public.is_workspace_member(uuid) from public, anon;
grant execute on function public.is_workspace_member(uuid) to authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
drop policy if exists "Workspace members can read their workspaces" on public.workspaces;
create policy "Workspace members can read their workspaces" on public.workspaces for select to authenticated using (public.is_workspace_member(id));
drop policy if exists "Members can read workspace membership" on public.workspace_members;
create policy "Members can read workspace membership" on public.workspace_members for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.workspaces, public.workspace_members, public.workspace_invites from anon, authenticated;
grant select on public.workspaces, public.workspace_members to authenticated;

create or replace function public.create_workspace(workspace_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare new_workspace_id uuid;
begin
  if auth.uid() is null or char_length(btrim(workspace_name)) not between 1 and 80 then raise exception 'Invalid workspace name'; end if;
  insert into public.workspaces (name, owner_id) values (btrim(workspace_name), auth.uid()) returning id into new_workspace_id;
  insert into public.workspace_members (workspace_id, user_id, role) values (new_workspace_id, auth.uid(), 'owner');
  return new_workspace_id;
end;
$$;
create or replace function public.create_workspace_invite(target_workspace_id uuid, target_email text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  normalized text := lower(btrim(coalesce(target_email, '')));
  existing uuid;
  new_invite_token uuid;
begin
  if not exists (select 1 from public.workspace_members where workspace_id = target_workspace_id and user_id = auth.uid() and role = 'owner') then raise exception 'Only the workspace owner can invite members'; end if;
  if char_length(normalized) > 254 or position('@' in normalized) < 2 then raise exception 'Invalid email address'; end if;
  if exists (select 1 from public.workspace_members m join auth.users u on u.id = m.user_id
              where m.workspace_id = target_workspace_id and lower(u.email) = normalized) then
    raise exception 'That person is already a member of this space';
  end if;
  select id into existing from public.workspace_invites
   where workspace_id = target_workspace_id and invite_email = normalized and accepted_at is null and expires_at > now()
   order by created_at desc limit 1;
  if existing is not null then
    update public.workspace_invites set expires_at = now() + interval '7 days' where id = existing returning invite_token into new_invite_token;
    return new_invite_token;
  end if;
  insert into public.workspace_invites (workspace_id, invite_email, created_by) values (target_workspace_id, normalized, auth.uid()) returning invite_token into new_invite_token;
  return new_invite_token;
end;
$$;
create or replace function public.accept_workspace_invite(p_invite_token uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare invite public.workspace_invites%rowtype;
declare already_member boolean;
begin
  if auth.uid() is null then raise exception 'Sign in before accepting an invitation'; end if;
  select * into invite from public.workspace_invites where workspace_invites.invite_token = p_invite_token for update;
  if invite.id is null then raise exception 'This invitation link is invalid or was revoked. Ask the owner for a new one'; end if;
  already_member := exists (select 1 from public.workspace_members where workspace_id = invite.workspace_id and user_id = auth.uid());
  -- Opening the same link twice is harmless.
  if already_member then
    update public.workspace_invites set accepted_at = coalesce(accepted_at, now()) where id = invite.id;
    return invite.workspace_id;
  end if;
  if invite.invite_email <> lower(coalesce(auth.jwt() ->> 'email', '')) then raise exception 'This invitation was sent to a different email address. Sign in with that address, or ask the owner to invite this one'; end if;
  if invite.accepted_at is not null then raise exception 'This invitation has already been used. Ask the owner for a new one'; end if;
  if invite.expires_at <= now() then raise exception 'This invitation has expired. Ask the owner for a new one'; end if;
  insert into public.workspace_members (workspace_id, user_id, role) values (invite.workspace_id, auth.uid(), 'member') on conflict do nothing;
  update public.workspace_invites set accepted_at = now() where id = invite.id;
  return invite.workspace_id;
end;
$$;
revoke all on function public.create_workspace(text), public.create_workspace_invite(uuid,text), public.accept_workspace_invite(uuid) from public, anon;
grant execute on function public.create_workspace(text), public.create_workspace_invite(uuid,text), public.accept_workspace_invite(uuid) to authenticated;

create index if not exists tasks_user_created_at_idx
  on public.tasks (user_id, created_at desc);

alter table public.tasks enable row level security;
alter table public.tasks force row level security;

drop policy if exists "Users can read their own tasks" on public.tasks;
drop policy if exists "Owners and workspace members can read tasks" on public.tasks;
create policy "Owners and workspace members can read tasks"
  on public.tasks for select to authenticated
  using (((select auth.uid()) = user_id and workspace_id is null) or (workspace_id is not null and public.is_workspace_member(workspace_id)));

drop policy if exists "Users can create their own tasks" on public.tasks;
create policy "Users can create their own tasks"
  on public.tasks for insert to authenticated
  with check ((select auth.uid()) = user_id and (workspace_id is null or public.is_workspace_member(workspace_id)));

drop policy if exists "Users can update their own tasks" on public.tasks;
create policy "Users can update their own tasks"
  on public.tasks for update to authenticated
  using (((select auth.uid()) = user_id and workspace_id is null) or (workspace_id is not null and public.is_workspace_member(workspace_id)))
  with check (((select auth.uid()) = user_id and workspace_id is null) or (workspace_id is not null and public.is_workspace_member(workspace_id)));

drop policy if exists "Users can delete their own tasks" on public.tasks;
create policy "Users can delete their own tasks"
  on public.tasks for delete to authenticated
  using (((select auth.uid()) = user_id and workspace_id is null) or (workspace_id is not null and public.is_workspace_member(workspace_id)));

revoke all on public.tasks from anon, authenticated;
grant select, delete on public.tasks to authenticated;
grant insert on public.tasks to authenticated;
grant update (title, completed, due_at, priority, category, notes, subtasks, repeat_rule, series_id, workspace_id) on public.tasks to authenticated;
-- Reminder columns are added further down; their update grant is issued there.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
alter table public.push_subscriptions force row level security;
drop policy if exists "Users manage their push subscriptions" on public.push_subscriptions;
create policy "Users manage their push subscriptions" on public.push_subscriptions for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (endpoint, subscription), update (endpoint, subscription) on public.push_subscriptions to authenticated;

-- A browser's push subscription belongs to whoever is signed in on it now. When someone else signs
-- in on the same browser, it moves to them; a plain upsert couldn't do that, because row-level
-- security hides the previous person's row.
create or replace function public.save_push_subscription(p_endpoint text, p_subscription jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or char_length(p_endpoint) > 2000
    or jsonb_typeof(p_subscription) is distinct from 'object' or p_subscription ->> 'endpoint' is distinct from p_endpoint then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id <> auth.uid();
  insert into public.push_subscriptions (user_id, endpoint, subscription) values (auth.uid(), p_endpoint, p_subscription)
  on conflict (endpoint) do update set subscription = excluded.subscription;
end;
$$;
revoke all on function public.save_push_subscription(text, jsonb) from public, anon, authenticated;
grant execute on function public.save_push_subscription(text, jsonb) to authenticated;

-- claim_due_tasks() is defined after the reminder columns, further down.

-- ---------------------------------------------------------------------------
-- Email and SMS task reminders
--
-- Each task carries its reminder configuration. Triggers turn that configuration into rows in
-- public.task_reminders (one per delivery channel), and the send-task-reminders Edge Function,
-- run every minute by pg_cron, claims due rows and delivers them. Browsers are not involved.
-- ---------------------------------------------------------------------------

-- Reminder configuration on the task itself.
--   reminder_mode:           'none' | 'offset' (relative to due_at) | 'custom' (reminder_at)
--   reminder_offset_minutes: 0 (at the deadline), 5, 15, 30, 60 or 1440 (one calendar day before)
--   reminder_channel:        'default' (the user's preferred method) | 'email' | 'sms' | 'both'
alter table public.tasks add column if not exists reminder_mode text not null default 'none';
alter table public.tasks add column if not exists reminder_offset_minutes integer;
alter table public.tasks add column if not exists reminder_at timestamptz;
alter table public.tasks add column if not exists reminder_channel text not null default 'default';
alter table public.tasks drop constraint if exists tasks_reminder_offset_check;
alter table public.tasks add constraint tasks_reminder_offset_check check (reminder_offset_minutes is null or reminder_offset_minutes in (0, 5, 15, 30, 60, 1440));
alter table public.tasks drop constraint if exists tasks_reminder_mode_check;
alter table public.tasks add constraint tasks_reminder_mode_check check (
  reminder_mode = 'none'
  or (reminder_mode = 'offset' and reminder_offset_minutes is not null)
  or (reminder_mode = 'custom' and reminder_at is not null)
);
alter table public.tasks drop constraint if exists tasks_reminder_channel_check;
alter table public.tasks add constraint tasks_reminder_channel_check check (reminder_channel in ('default', 'email', 'sms', 'both'));
grant update (reminder_mode, reminder_offset_minutes, reminder_at, reminder_channel) on public.tasks to authenticated;

-- Browser push fires once per reminder. Changing the deadline or the reminder arms it again.
create or replace function public.reset_due_reminder()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.due_at is distinct from old.due_at or new.reminder_mode is distinct from old.reminder_mode
    or new.reminder_offset_minutes is distinct from old.reminder_offset_minutes or new.reminder_at is distinct from old.reminder_at then
    new.reminder_sent_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists reset_due_reminder_on_reschedule on public.tasks;
create trigger reset_due_reminder_on_reschedule before update of due_at, reminder_mode, reminder_offset_minutes, reminder_at on public.tasks
  for each row execute function public.reset_due_reminder();
revoke all on function public.reset_due_reminder() from public, anon, authenticated;

-- Browser push follows the task's own reminder: it fires at the reminder time, only for tasks that
-- have a reminder turned on, and skips reminders more than an hour late. (Push used to fire at the
-- deadline of every open task, so turning it on sent one notification per old overdue task.)
create or replace function public.claim_due_tasks()
returns table (id uuid, user_id uuid, title text, due_at timestamptz)
language sql security definer set search_path = '' as $$
  with due as (
    select tasks.id from public.tasks
    cross join lateral (select case
        when tasks.reminder_mode = 'custom' then tasks.reminder_at
        when tasks.reminder_mode = 'offset' then tasks.due_at - make_interval(mins => tasks.reminder_offset_minutes)
      end as fire_at) reminder
    where tasks.completed = false and tasks.reminder_sent_at is null
      and reminder.fire_at <= now()
      and greatest(reminder.fire_at, coalesce(tasks.due_at, reminder.fire_at)) > now() - interval '1 hour'
      and exists (select 1 from public.push_subscriptions where push_subscriptions.user_id = coalesce(tasks.assigned_to, tasks.user_id))
      and (tasks.workspace_id is null or exists (
        select 1 from public.workspace_members m where m.workspace_id = tasks.workspace_id and m.user_id = coalesce(tasks.assigned_to, tasks.user_id)))
    order by reminder.fire_at
    limit 200
    for update of tasks skip locked
  )
  update public.tasks as tasks set reminder_sent_at = now()
  from due where tasks.id = due.id
  returning tasks.id, coalesce(tasks.assigned_to, tasks.user_id), tasks.title, tasks.due_at;
$$;
revoke all on function public.claim_due_tasks() from public, anon, authenticated;
grant execute on function public.claim_due_tasks() to service_role;

-- Per-user notification preferences. Clients read their own row; they change it only through
-- save_my_notification_settings() and remove_my_phone(). The phone number and its verification
-- are written only by the notification-contact Edge Function after a code check.
create table if not exists public.notification_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  email_enabled boolean not null default true,
  sms_enabled boolean not null default false,
  default_channel text not null default 'email' check (default_channel in ('email', 'sms', 'both')),
  default_offset_minutes integer default 15 check (default_offset_minutes is null or default_offset_minutes in (0, 5, 15, 30, 60, 1440)),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  phone_verified_at timestamptz,
  last_test_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notification_settings_sms_needs_phone check (not sms_enabled or (phone_e164 is not null and phone_verified_at is not null)),
  constraint notification_settings_channel_enabled check (default_channel = 'email' or sms_enabled)
);
alter table public.notification_settings enable row level security;
alter table public.notification_settings force row level security;
drop policy if exists "Users read their notification settings" on public.notification_settings;
create policy "Users read their notification settings" on public.notification_settings for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.notification_settings from anon, authenticated;
grant select on public.notification_settings to authenticated;

create or replace function public.validate_notification_settings()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists validate_notification_settings on public.notification_settings;
create trigger validate_notification_settings before insert or update on public.notification_settings for each row execute function public.validate_notification_settings();
revoke all on function public.validate_notification_settings() from public, anon, authenticated;

-- Pending phone verification codes. Server-only: no client role can read or write this table.
create table if not exists public.phone_verifications (
  user_id uuid primary key references auth.users (id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  code_hash text not null,
  code_salt text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  sent_count integer not null default 1,
  window_started_at timestamptz not null default now(),
  last_sent_at timestamptz not null default now()
);
alter table public.phone_verifications enable row level security;
alter table public.phone_verifications force row level security;
revoke all on public.phone_verifications from anon, authenticated;

-- Counts one try at a phone verification code in a single statement, so guesses sent at the same
-- moment can't all read the same count. Returns the pending code, or nothing once it has expired
-- or the tries have run out. Server-only.
create or replace function public.claim_phone_code_attempt(p_user uuid, p_max_attempts integer)
returns setof public.phone_verifications language sql set search_path = '' as $$
  update public.phone_verifications set attempts = attempts + 1
   where user_id = p_user and attempts < p_max_attempts and expires_at > now()
  returning *;
$$;
revoke all on function public.claim_phone_code_attempt(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_phone_code_attempt(uuid, integer) to service_role;

-- The delivery schedule and log. One row per task, channel and reminder time.
create table if not exists public.task_reminders (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  scheduled_at timestamptz not null,
  timezone text not null default 'UTC',
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  next_attempt_at timestamptz not null,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  locked_at timestamptz,
  sent_at timestamptz,
  recipient text check (recipient is null or char_length(recipient) <= 120),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) <= 200),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint task_reminders_sent_has_time check (status <> 'sent' or sent_at is not null)
);
-- A task never gets two live, sent or failed reminders for the same channel and time; this is
-- what stops a reminder being sent twice when its task is edited after delivery.
create unique index if not exists task_reminders_once_idx on public.task_reminders (task_id, channel, scheduled_at) where status <> 'cancelled';
create index if not exists task_reminders_due_idx on public.task_reminders (next_attempt_at) where status = 'pending';
create index if not exists task_reminders_processing_idx on public.task_reminders (locked_at) where status = 'processing';
create index if not exists task_reminders_task_idx on public.task_reminders (task_id);
create index if not exists task_reminders_user_idx on public.task_reminders (user_id, scheduled_at desc);
alter table public.task_reminders enable row level security;
alter table public.task_reminders force row level security;
drop policy if exists "Users read their reminders" on public.task_reminders;
create policy "Users read their reminders" on public.task_reminders for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.task_reminders from anon, authenticated;
grant select on public.task_reminders to authenticated;

-- Bring one task's reminder rows in line with its current configuration. Idempotent.
-- Reminders go to the task's owner (tasks.user_id), at that owner's verified contacts only.
create or replace function public.sync_task_reminders(p_task_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  t public.tasks%rowtype;
  s public.notification_settings%rowtype;
  v_recipient uuid;
  tz text := 'UTC';
  target timestamptz;
  preferred text;
  wanted text[] := array[]::text[];
  reason text;
  ch text;
begin
  select * into t from public.tasks where id = p_task_id;
  if not found then return; end if;
  -- An assigned task reminds its assignee; otherwise the person who created it.
  v_recipient := coalesce(t.assigned_to, t.user_id);
  select * into s from public.notification_settings where user_id = v_recipient;
  if found then tz := s.timezone; end if;

  if t.completed then reason := 'Task completed';
  elsif t.workspace_id is not null and not exists (
    select 1 from public.workspace_members m where m.workspace_id = t.workspace_id and m.user_id = v_recipient
  ) then reason := 'No longer a member of this space';
  elsif t.reminder_mode = 'none' then reason := 'Reminder turned off';
  elsif t.reminder_mode = 'custom' then target := t.reminder_at;
  elsif t.due_at is null then reason := 'Task has no due date';
  elsif t.reminder_offset_minutes = 1440 then
    -- "1 day before" means the same local time on the previous calendar day, so DST is respected.
    target := ((t.due_at at time zone tz) - interval '1 day') at time zone tz;
  else target := t.due_at - make_interval(mins => t.reminder_offset_minutes);
  end if;

  -- Late-reminder policy: a reminder whose time has passed is still sent while the task's
  -- deadline (or, without one, the reminder time) is less than an hour in the past.
  if target is not null and now() > greatest(target, coalesce(t.due_at, target)) + interval '1 hour' then
    target := null; reason := 'Reminder time had already passed';
  end if;

  if target is not null then
    preferred := case when t.reminder_channel = 'default' then coalesce(s.default_channel, 'email') else t.reminder_channel end;
    if preferred in ('email', 'both') and coalesce(s.email_enabled, true) then wanted := array_append(wanted, 'email'); end if;
    if preferred in ('sms', 'both') and coalesce(s.sms_enabled, false) then wanted := array_append(wanted, 'sms'); end if;
    if cardinality(wanted) = 0 then target := null; reason := 'This delivery method is turned off in notification settings'; end if;
  end if;

  update public.task_reminders as r
     set status = 'cancelled', last_error = coalesce(reason, 'Rescheduled'), locked_at = null, updated_at = now()
   where r.task_id = t.id and r.status = 'pending'
     and (target is null or r.user_id <> v_recipient or r.scheduled_at <> target or not (r.channel = any (wanted)));

  if target is not null then
    foreach ch in array wanted loop
      insert into public.task_reminders (task_id, user_id, channel, scheduled_at, next_attempt_at, timezone)
      values (t.id, v_recipient, ch, target, target, tz)
      on conflict (task_id, channel, scheduled_at) where status <> 'cancelled' do nothing;
    end loop;
  end if;
end;
$$;
revoke all on function public.sync_task_reminders(uuid) from public, anon, authenticated;

create or replace function public.tasks_sync_reminders()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.sync_task_reminders(new.id);
  return null;
end;
$$;
revoke all on function public.tasks_sync_reminders() from public, anon, authenticated;
drop trigger if exists sync_reminders_after_insert on public.tasks;
create trigger sync_reminders_after_insert after insert on public.tasks for each row execute function public.tasks_sync_reminders();
drop trigger if exists sync_reminders_after_update on public.tasks;
create trigger sync_reminders_after_update after update on public.tasks for each row
  when (old.due_at is distinct from new.due_at or old.completed is distinct from new.completed
    or old.workspace_id is distinct from new.workspace_id or old.assigned_to is distinct from new.assigned_to or old.user_id is distinct from new.user_id
    or old.reminder_mode is distinct from new.reminder_mode or old.reminder_offset_minutes is distinct from new.reminder_offset_minutes
    or old.reminder_at is distinct from new.reminder_at or old.reminder_channel is distinct from new.reminder_channel)
  execute function public.tasks_sync_reminders();

-- When preferences change, reschedule that user's open reminders.
create or replace function public.notification_settings_resync()
returns trigger language plpgsql security definer set search_path = '' as $$
declare open_task uuid;
begin
  if tg_op = 'UPDATE' and (old.email_enabled, old.sms_enabled, old.default_channel, old.timezone)
    is not distinct from (new.email_enabled, new.sms_enabled, new.default_channel, new.timezone) then
    return null;
  end if;
  for open_task in select id from public.tasks where coalesce(assigned_to, user_id) = new.user_id and completed = false and reminder_mode <> 'none' loop
    perform public.sync_task_reminders(open_task);
  end loop;
  return null;
end;
$$;
revoke all on function public.notification_settings_resync() from public, anon, authenticated;
drop trigger if exists notification_settings_resync on public.notification_settings;
create trigger notification_settings_resync after insert or update on public.notification_settings for each row execute function public.notification_settings_resync();

create or replace function public.save_my_notification_settings(
  p_email_enabled boolean, p_sms_enabled boolean, p_default_channel text, p_default_offset_minutes integer, p_timezone text
) returns public.notification_settings language plpgsql security definer set search_path = '' as $$
declare saved public.notification_settings;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if coalesce(p_sms_enabled, false) and not exists (
    select 1 from public.notification_settings where user_id = auth.uid() and phone_e164 is not null and phone_verified_at is not null
  ) then
    raise exception 'Verify a phone number before turning on SMS reminders' using errcode = '22023';
  end if;
  insert into public.notification_settings (user_id, email_enabled, sms_enabled, default_channel, default_offset_minutes, timezone)
  values (auth.uid(), coalesce(p_email_enabled, true), coalesce(p_sms_enabled, false), coalesce(p_default_channel, 'email'), p_default_offset_minutes, coalesce(nullif(btrim(p_timezone), ''), 'UTC'))
  on conflict (user_id) do update set
    email_enabled = excluded.email_enabled, sms_enabled = excluded.sms_enabled, default_channel = excluded.default_channel,
    default_offset_minutes = excluded.default_offset_minutes, timezone = excluded.timezone
  returning * into saved;
  return saved;
end;
$$;
create or replace function public.remove_my_phone()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update public.notification_settings
     set phone_e164 = null, phone_verified_at = null, sms_enabled = false, default_channel = 'email'
   where user_id = auth.uid();
  delete from public.phone_verifications where user_id = auth.uid();
end;
$$;
revoke all on function public.save_my_notification_settings(boolean, boolean, text, integer, text), public.remove_my_phone() from public, anon;
grant execute on function public.save_my_notification_settings(boolean, boolean, text, integer, text), public.remove_my_phone() to authenticated;

-- Atomically claim due reminders for the scheduler. FOR UPDATE SKIP LOCKED plus the status
-- change to 'processing' means overlapping scheduler runs can never take the same row.
create or replace function public.claim_due_reminders(p_limit integer default 50)
returns table (
  reminder_id uuid, task_id uuid, user_id uuid, channel text, scheduled_at timestamptz, timezone text, attempt_count integer,
  task_title text, task_notes text, task_due_at timestamptz, task_priority text, task_completed boolean, workspace_name text,
  email text, email_confirmed boolean, display_name text, phone_e164 text, phone_verified boolean, email_enabled boolean, sms_enabled boolean
) language sql security definer set search_path = '' as $$
  -- A row left in 'processing' by a crashed run has an unknown outcome; fail it rather than risk a duplicate.
  update public.task_reminders
     set status = 'failed', last_error = 'The delivery run stopped before recording a result, so it was not retried to avoid a duplicate.', locked_at = null, updated_at = now()
   where status = 'processing' and locked_at < now() - interval '15 minutes';

  with due as (
    select r.id from public.task_reminders r
     where r.status = 'pending' and r.next_attempt_at <= now()
     order by r.next_attempt_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update of r skip locked
  ), claimed as (
    update public.task_reminders r
       set status = 'processing', locked_at = now(), attempt_count = r.attempt_count + 1, updated_at = now()
      from due where r.id = due.id
    returning r.id, r.task_id, r.user_id, r.channel, r.scheduled_at, r.timezone, r.attempt_count
  )
  select c.id, c.task_id, c.user_id, c.channel, c.scheduled_at, c.timezone, c.attempt_count,
         t.title, t.notes, t.due_at, t.priority, t.completed, w.name,
         u.email::text, u.email_confirmed_at is not null,
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), nullif(btrim(u.raw_user_meta_data ->> 'name'), ''), split_part(u.email, '@', 1)),
         s.phone_e164, s.phone_verified_at is not null, coalesce(s.email_enabled, true), coalesce(s.sms_enabled, false)
    from claimed c
    join public.tasks t on t.id = c.task_id
    join auth.users u on u.id = c.user_id
    left join public.notification_settings s on s.user_id = c.user_id
    left join public.workspaces w on w.id = t.workspace_id;
$$;
revoke all on function public.claim_due_reminders(integer) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(integer) to service_role;

-- The Edge Functions use the service role. Grant it exactly what they need instead of relying on
-- project default privileges, which newer Supabase projects no longer add to public tables.
grant usage on schema public to service_role;
grant select, insert, update on public.notification_settings to service_role;
grant select, insert, update, delete on public.phone_verifications to service_role;
grant select, update on public.task_reminders to service_role;
grant select on public.tasks, public.push_subscriptions to service_role;
grant delete on public.push_subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- Task field limits
--
-- The app caps notes at 4000 characters and steps at 100. Enforce that in the database too.
-- NOT VALID: checked for new and edited rows only, so existing rows are never rejected.
-- ---------------------------------------------------------------------------
do $$ begin
  alter table public.tasks add constraint tasks_notes_length_check check (char_length(notes) <= 4000) not valid;
exception when duplicate_object then null;
end; $$;
do $$ begin
  alter table public.tasks add constraint tasks_subtasks_length_check
    check (case when jsonb_typeof(subtasks) = 'array' then jsonb_array_length(subtasks) <= 100 else true end) not valid;
exception when duplicate_object then null;
end; $$;

-- ---------------------------------------------------------------------------
-- Shared space management
--
-- Members can list who is in a space. Only the owner can rename or delete a space, remove a
-- member, or list and revoke pending invitations. Members (not the owner) can leave.
-- When someone leaves or is removed, their tasks stay in the space for the others, and
-- sync_task_reminders stops sending them reminders for those tasks.
-- ---------------------------------------------------------------------------
create or replace function public.is_workspace_owner(target_workspace uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.workspace_members
                  where workspace_id = target_workspace and user_id = (select auth.uid()) and role = 'owner');
$$;
revoke all on function public.is_workspace_owner(uuid) from public, anon;
grant execute on function public.is_workspace_owner(uuid) to authenticated;

create or replace function public.list_workspace_members(p_workspace_id uuid)
returns table (user_id uuid, email text, role text, joined_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, m.role, m.created_at
    from public.workspace_members m
    join auth.users u on u.id = m.user_id
   where m.workspace_id = p_workspace_id and public.is_workspace_member(p_workspace_id)
   order by (m.role = 'owner') desc, m.created_at;
$$;

create or replace function public.list_workspace_invites(p_workspace_id uuid)
returns table (id uuid, invite_email text, invite_token uuid, expires_at timestamptz, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id, i.invite_email, i.invite_token, i.expires_at, i.created_at
    from public.workspace_invites i
   where i.workspace_id = p_workspace_id and i.accepted_at is null and i.expires_at > now()
     and public.is_workspace_owner(p_workspace_id)
   order by i.created_at desc;
$$;

create or replace function public.revoke_workspace_invite(p_invite_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare target_workspace uuid;
begin
  select workspace_id into target_workspace from public.workspace_invites where id = p_invite_id;
  if target_workspace is null or not public.is_workspace_owner(target_workspace) then
    raise exception 'Only the owner of this space can revoke its invitations';
  end if;
  delete from public.workspace_invites where id = p_invite_id and accepted_at is null;
end;
$$;

create or replace function public.rename_workspace(p_workspace_id uuid, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_workspace_owner(p_workspace_id) then raise exception 'Only the owner of this space can rename it'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then raise exception 'Invalid workspace name'; end if;
  update public.workspaces set name = btrim(p_name) where id = p_workspace_id;
end;
$$;

-- Deletes the space, its tasks (and their reminders), memberships and invitations.
create or replace function public.delete_workspace(p_workspace_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_workspace_owner(p_workspace_id) then raise exception 'Only the owner of this space can delete it'; end if;
  delete from public.workspaces where id = p_workspace_id;
end;
$$;

create or replace function public.remove_workspace_member(p_workspace_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_workspace_owner(p_workspace_id) then raise exception 'Only the owner of this space can remove members'; end if;
  if p_user_id = (select auth.uid()) then raise exception 'The owner cannot remove themselves. Delete the space or transfer it instead'; end if;
  delete from public.workspace_members where workspace_id = p_workspace_id and user_id = p_user_id and role = 'member';
  if not found then raise exception 'That person is not a member of this space'; end if;
  update public.tasks set assigned_to = null where workspace_id = p_workspace_id and assigned_to = p_user_id;
  perform public.sync_task_reminders(t.id) from public.tasks t where t.workspace_id = p_workspace_id and t.user_id = p_user_id;
end;
$$;

create or replace function public.leave_workspace(p_workspace_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if public.is_workspace_owner(p_workspace_id) then raise exception 'The owner cannot leave a space. Transfer it to another member or delete it'; end if;
  delete from public.workspace_members where workspace_id = p_workspace_id and user_id = (select auth.uid());
  if not found then raise exception 'You are not a member of this space'; end if;
  update public.tasks set assigned_to = null where workspace_id = p_workspace_id and assigned_to = (select auth.uid());
  perform public.sync_task_reminders(t.id) from public.tasks t where t.workspace_id = p_workspace_id and t.user_id = (select auth.uid());
end;
$$;

revoke all on function public.list_workspace_members(uuid), public.list_workspace_invites(uuid), public.revoke_workspace_invite(uuid),
  public.rename_workspace(uuid, text), public.delete_workspace(uuid), public.remove_workspace_member(uuid, uuid), public.leave_workspace(uuid)
  from public, anon;
grant execute on function public.list_workspace_members(uuid), public.list_workspace_invites(uuid), public.revoke_workspace_invite(uuid),
  public.rename_workspace(uuid, text), public.delete_workspace(uuid), public.remove_workspace_member(uuid, uuid), public.leave_workspace(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Shared spaces: details, assignment, moving tasks, ownership, invitations, account deletion
-- ---------------------------------------------------------------------------

-- Optional description and accent colour. Existing spaces get '' and 'pine'.
alter table public.workspaces add column if not exists description text not null default '';
alter table public.workspaces add column if not exists color text not null default 'pine';
do $$ begin
  alter table public.workspaces add constraint workspaces_description_check check (char_length(description) <= 280) not valid;
exception when duplicate_object then null;
end; $$;
do $$ begin
  alter table public.workspaces add constraint workspaces_color_check check (color in ('pine', 'marigold', 'brick', 'sky', 'plum', 'slate')) not valid;
exception when duplicate_object then null;
end; $$;

create index if not exists tasks_workspace_idx on public.tasks (workspace_id) where workspace_id is not null;
create index if not exists tasks_assigned_to_idx on public.tasks (assigned_to) where assigned_to is not null;
grant update (assigned_to) on public.tasks to authenticated;

-- Moving a task between Personal and spaces, and assigning it, are checked here so that direct
-- API calls get the same rules as the app:
--   * only the person who created a task can move it (others in a space can still edit it);
--   * moving clears the assignee unless the same update assigns someone in the new space;
--   * a task can only be assigned to a member of its space (never a personal task).
create or replace function public.tasks_guard_space_fields()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    if (select auth.uid()) is not null and (select auth.uid()) <> old.user_id then
      raise exception 'Only the person who created this task can move it' using errcode = '42501';
    end if;
    if new.assigned_to is not distinct from old.assigned_to then new.assigned_to := null; end if;
  end if;
  if new.assigned_to is not null and (new.workspace_id is null or not exists (
    select 1 from public.workspace_members m where m.workspace_id = new.workspace_id and m.user_id = new.assigned_to
  )) then
    raise exception 'A task can only be assigned to a member of its space' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.tasks_guard_space_fields() from public, anon, authenticated;
drop trigger if exists tasks_guard_space_fields on public.tasks;
create trigger tasks_guard_space_fields before insert or update of workspace_id, assigned_to on public.tasks
  for each row execute function public.tasks_guard_space_fields();

create or replace function public.create_space(p_name text, p_description text default '', p_color text default 'pine')
returns uuid language plpgsql security definer set search_path = '' as $$
declare new_workspace_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then raise exception 'Invalid workspace name'; end if;
  if char_length(coalesce(p_description, '')) > 280 then raise exception 'Invalid space description'; end if;
  if coalesce(p_color, 'pine') not in ('pine', 'marigold', 'brick', 'sky', 'plum', 'slate') then raise exception 'Invalid space colour'; end if;
  insert into public.workspaces (name, owner_id, description, color)
  values (btrim(p_name), auth.uid(), btrim(coalesce(p_description, '')), coalesce(p_color, 'pine')) returning id into new_workspace_id;
  insert into public.workspace_members (workspace_id, user_id, role) values (new_workspace_id, auth.uid(), 'owner');
  return new_workspace_id;
end;
$$;

create or replace function public.update_workspace(p_workspace_id uuid, p_name text, p_description text, p_color text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_workspace_owner(p_workspace_id) then raise exception 'Only the owner of this space can change its details'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then raise exception 'Invalid workspace name'; end if;
  if char_length(coalesce(p_description, '')) > 280 then raise exception 'Invalid space description'; end if;
  if coalesce(p_color, 'pine') not in ('pine', 'marigold', 'brick', 'sky', 'plum', 'slate') then raise exception 'Invalid space colour'; end if;
  update public.workspaces set name = btrim(p_name), description = btrim(coalesce(p_description, '')), color = coalesce(p_color, 'pine')
   where id = p_workspace_id;
end;
$$;

create or replace function public.transfer_workspace_ownership(p_workspace_id uuid, p_new_owner uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_workspace_owner(p_workspace_id) then raise exception 'Only the owner of this space can transfer it'; end if;
  if p_new_owner = (select auth.uid()) then raise exception 'You already own this space'; end if;
  if not exists (select 1 from public.workspace_members where workspace_id = p_workspace_id and user_id = p_new_owner) then
    raise exception 'That person is not a member of this space';
  end if;
  update public.workspace_members set role = 'member' where workspace_id = p_workspace_id and user_id = (select auth.uid());
  update public.workspace_members set role = 'owner' where workspace_id = p_workspace_id and user_id = p_new_owner;
  update public.workspaces set owner_id = p_new_owner where id = p_workspace_id;
end;
$$;

-- Leaving or being removed also clears that person's assignments in the space.


-- Invitations: one live invitation per email and space (inviting again renews it and returns the
-- same link), no invitations for people already in the space, and clear reasons when a link fails.


-- Account deletion keeps other people's shared work:
--   * a space the person owns passes to its longest-standing other member, or is deleted if they were alone in it;
--   * tasks they added to spaces stay there, owned by the space's owner. If nobody else is assigned to such a
--     task, its reminder is turned off, so the new owner isn't emailed about someone else's task.
-- Personal tasks are still deleted with the account.
create or replace function public.preserve_shared_work(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owned uuid;
  heir uuid;
begin
  for owned in select id from public.workspaces where owner_id = p_user_id loop
    select m.user_id into heir from public.workspace_members m
     where m.workspace_id = owned and m.user_id <> p_user_id order by m.created_at, m.user_id limit 1;
    if heir is null then
      delete from public.workspaces where id = owned;
    else
      update public.workspace_members set role = 'owner' where workspace_id = owned and user_id = heir;
      update public.workspace_members set role = 'member' where workspace_id = owned and user_id = p_user_id;
      update public.workspaces set owner_id = heir where id = owned;
    end if;
  end loop;
  update public.tasks t
     set user_id = w.owner_id,
         reminder_mode = case when t.assigned_to is null or t.assigned_to = p_user_id then 'none' else t.reminder_mode end
    from public.workspaces w
   where t.workspace_id = w.id and t.user_id = p_user_id and w.owner_id <> p_user_id;
end;
$$;
revoke all on function public.preserve_shared_work(uuid) from public, anon, authenticated;

create or replace function public.preserve_shared_work_on_user_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.preserve_shared_work(old.id);
  return old;
end;
$$;
revoke all on function public.preserve_shared_work_on_user_delete() from public, anon, authenticated;
-- Also covers accounts deleted from the Supabase dashboard. If this project can't add triggers to
-- auth.users, in-app account deletion still preserves shared work through delete_my_account().
do $$ begin
  drop trigger if exists preserve_shared_work on auth.users;
  create trigger preserve_shared_work before delete on auth.users for each row execute function public.preserve_shared_work_on_user_delete();
exception when insufficient_privilege then
  raise notice 'Could not add the account-deletion trigger to auth.users; delete_my_account() still preserves shared work.';
end; $$;

create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'Sign in first'; end if;
  -- The app asks for the password and signs in again just before this, so a sign-in older than
  -- ten minutes means someone is using a leftover session.
  if coalesce(nullif(auth.jwt() ->> 'iat', '')::bigint, 0) < extract(epoch from now())::bigint - 600 then
    raise exception 'Enter your password again to delete your account' using errcode = '42501';
  end if;
  perform public.preserve_shared_work(me);
  delete from auth.users where id = me;
end;
$$;
revoke all on function public.delete_my_account() from public, anon, authenticated;
grant execute on function public.delete_my_account() to authenticated;

revoke all on function public.create_space(text, text, text), public.update_workspace(uuid, text, text, text), public.transfer_workspace_ownership(uuid, uuid)
  from public, anon;
grant execute on function public.create_space(text, text, text), public.update_workspace(uuid, text, text, text), public.transfer_workspace_ownership(uuid, uuid)
  to authenticated;

-- Membership changes reach open apps live (a removed member's app notices straight away).
do $$ begin
  alter publication supabase_realtime add table public.workspace_members;
exception when duplicate_object or undefined_object then null;
end; $$;
do $$ begin
  alter publication supabase_realtime add table public.workspaces;
exception when duplicate_object or undefined_object then null;
end; $$;

-- Keep already-open clients up to date when the Supabase Realtime extension is enabled.
do $$
begin
  alter publication supabase_realtime add table public.tasks;
exception when duplicate_object then null;
end;
$$;
do $$
begin
  alter publication supabase_realtime add table public.task_reminders;
exception when duplicate_object then null;
end;
$$;


-- ---------------------------------------------------------------------------
-- AI assistant daily limit
--
-- The ai-assist Edge Function counts each person's AI requests per UTC day, so one account can't
-- run up the AI bill. Server-only: no client role can read or write this table.
-- ---------------------------------------------------------------------------
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  requests integer not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
alter table public.ai_usage force row level security;
revoke all on public.ai_usage from anon, authenticated;

-- Counts one request and returns today's new total, or null once p_limit is reached. One
-- statement, so two requests at the same moment can't both slip past the limit. Rows older than
-- a week are cleared on the way.
create or replace function public.claim_ai_request(p_user uuid, p_limit integer)
returns integer language sql set search_path = '' as $$
  with cleared as (
    delete from public.ai_usage where user_id = p_user and day < (now() at time zone 'utc')::date - 7
  )
  insert into public.ai_usage as usage (user_id, day, requests)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set requests = usage.requests + 1
    where usage.requests < p_limit
  returning usage.requests;
$$;
revoke all on function public.claim_ai_request(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_ai_request(uuid, integer) to service_role;

-- Gives back a request that failed on the AI provider's side, so it doesn't count. Server-only.
create or replace function public.refund_ai_request(p_user uuid)
returns void language sql set search_path = '' as $$
  update public.ai_usage set requests = greatest(requests - 1, 0)
   where user_id = p_user and day = (now() at time zone 'utc')::date;
$$;
revoke all on function public.refund_ai_request(uuid) from public, anon, authenticated;
grant execute on function public.refund_ai_request(uuid) to service_role;
grant select, insert, update, delete on public.ai_usage to service_role;

-- ---------------------------------------------------------------------------
-- Smart features: time estimates, completion times and the weekly email digest
-- ---------------------------------------------------------------------------

-- How long a task should take, in minutes (optional). "Plan my day" fits tasks into the day with it.
alter table public.tasks add column if not exists estimate_minutes integer;
alter table public.tasks drop constraint if exists tasks_estimate_minutes_check;
alter table public.tasks add constraint tasks_estimate_minutes_check check (estimate_minutes is null or estimate_minutes between 1 and 1440);
grant update (estimate_minutes) on public.tasks to authenticated;

-- When a task was completed, kept by the database (clients can't set it). The weekly digest and
-- space summaries count what was finished this week with it.
alter table public.tasks add column if not exists completed_at timestamptz;
create or replace function public.track_completed_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.completed_at := case when new.completed then now() end;
  elsif new.completed is distinct from old.completed then
    new.completed_at := case when new.completed then now() end;
  else
    new.completed_at := old.completed_at;
  end if;
  return new;
end;
$$;
drop trigger if exists track_completed_at on public.tasks;
create trigger track_completed_at before insert or update on public.tasks for each row execute function public.track_completed_at();
revoke all on function public.track_completed_at() from public, anon, authenticated;

-- The weekly digest is off unless the person turns it on. Kept apart from notification_settings,
-- whose changes reschedule every reminder.
create table if not exists public.weekly_digests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null default false,
  last_sent_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.weekly_digests enable row level security;
alter table public.weekly_digests force row level security;
drop policy if exists "Users read their weekly digest setting" on public.weekly_digests;
create policy "Users read their weekly digest setting" on public.weekly_digests for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.weekly_digests from anon, authenticated;
grant select on public.weekly_digests to authenticated;
grant select, insert, update on public.weekly_digests to service_role;

create or replace function public.set_weekly_digest(p_enabled boolean)
returns public.weekly_digests language plpgsql security definer set search_path = '' as $$
declare saved public.weekly_digests;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  insert into public.weekly_digests (user_id, enabled) values (auth.uid(), coalesce(p_enabled, false))
  on conflict (user_id) do update set enabled = excluded.enabled, updated_at = now()
  returning * into saved;
  return saved;
end;
$$;
revoke all on function public.set_weekly_digest(boolean) from public, anon;
grant execute on function public.set_weekly_digest(boolean) to authenticated;

-- People whose digest is due: turned on, a confirmed email, Monday 08:00-08:59 in their own time
-- zone, and none sent in the last six days. Marks them as sent in the same statement, so
-- overlapping runs never send twice. Server-only; p_now exists for tests.
create or replace function public.claim_weekly_digests(p_limit integer default 100, p_now timestamptz default now())
returns table (user_id uuid, email text, timezone text)
language sql security definer set search_path = '' as $$
  with due as (
    select d.user_id from public.weekly_digests d
    join auth.users u on u.id = d.user_id
    left join public.notification_settings s on s.user_id = d.user_id
    cross join lateral (select p_now at time zone coalesce(s.timezone, 'UTC') as local_now) l
    where d.enabled and u.email is not null and u.email_confirmed_at is not null
      and extract(isodow from l.local_now) = 1 and extract(hour from l.local_now) = 8
      and (d.last_sent_at is null or d.last_sent_at < p_now - interval '6 days')
    limit p_limit
    for update of d skip locked
  )
  update public.weekly_digests as d set last_sent_at = p_now
  from due, auth.users u left join public.notification_settings s on s.user_id = u.id
  where d.user_id = due.user_id and u.id = due.user_id
  returning d.user_id, u.email::text, coalesce(s.timezone, 'UTC');
$$;
revoke all on function public.claim_weekly_digests(integer, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_weekly_digests(integer, timestamptz) to service_role;
