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
alter table public.tasks drop constraint if exists tasks_priority_check;
alter table public.tasks add constraint tasks_priority_check check (priority in ('low', 'normal', 'high'));
alter table public.tasks drop constraint if exists tasks_category_check;
alter table public.tasks add constraint tasks_category_check check (char_length(category) <= 32);
alter table public.tasks drop constraint if exists tasks_subtasks_check;
alter table public.tasks add constraint tasks_subtasks_check check (jsonb_typeof(subtasks) = 'array');
alter table public.tasks drop constraint if exists tasks_repeat_rule_check;
alter table public.tasks add constraint tasks_repeat_rule_check check (repeat_rule in ('none', 'daily', 'weekly', 'monthly'));
create unique index if not exists tasks_series_due_at_idx on public.tasks (series_id, due_at) where series_id is not null and due_at is not null;

create or replace function public.reset_due_reminder()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.due_at is distinct from old.due_at then new.reminder_sent_at := null; end if;
  return new;
end;
$$;
drop trigger if exists reset_due_reminder_on_reschedule on public.tasks;
create trigger reset_due_reminder_on_reschedule before update of due_at on public.tasks for each row execute function public.reset_due_reminder();
revoke all on function public.reset_due_reminder() from public, anon, authenticated;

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
declare new_invite_token uuid;
begin
  if not exists (select 1 from public.workspace_members where workspace_id = target_workspace_id and user_id = auth.uid() and role = 'owner') then raise exception 'Only the workspace owner can invite members'; end if;
  if target_email is null or char_length(target_email) > 254 or position('@' in target_email) < 2 then raise exception 'Invalid email address'; end if;
  insert into public.workspace_invites (workspace_id, invite_email, created_by) values (target_workspace_id, lower(btrim(target_email)), auth.uid()) returning invite_token into new_invite_token;
  return new_invite_token;
end;
$$;
create or replace function public.accept_workspace_invite(p_invite_token uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare invite public.workspace_invites%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in before accepting an invitation'; end if;
  select * into invite from public.workspace_invites where workspace_invites.invite_token = p_invite_token for update;
  if invite.id is null or invite.accepted_at is not null or invite.expires_at <= now() or invite.invite_email <> lower(coalesce(auth.jwt() ->> 'email', '')) then raise exception 'Invitation is invalid, expired, or addressed to another account'; end if;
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

create or replace function public.claim_due_tasks()
returns table (id uuid, user_id uuid, title text, due_at timestamptz)
language sql security definer set search_path = '' as $$
  with due as (
    select tasks.id from public.tasks
    where tasks.completed = false and tasks.due_at <= now() and tasks.reminder_sent_at is null
      and exists (select 1 from public.push_subscriptions where push_subscriptions.user_id = tasks.user_id)
    order by tasks.due_at
    limit 200
    for update skip locked
  )
  update public.tasks as tasks set reminder_sent_at = now()
  from due where tasks.id = due.id
  returning tasks.id, tasks.user_id, tasks.title, tasks.due_at;
$$;
revoke all on function public.claim_due_tasks() from public, anon, authenticated;
grant execute on function public.claim_due_tasks() to service_role;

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
  tz text := 'UTC';
  target timestamptz;
  preferred text;
  wanted text[] := array[]::text[];
  reason text;
  ch text;
begin
  select * into t from public.tasks where id = p_task_id;
  if not found then return; end if;
  select * into s from public.notification_settings where user_id = t.user_id;
  if found then tz := s.timezone; end if;

  if t.completed then reason := 'Task completed';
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
     and (target is null or r.scheduled_at <> target or not (r.channel = any (wanted)));

  if target is not null then
    foreach ch in array wanted loop
      insert into public.task_reminders (task_id, user_id, channel, scheduled_at, next_attempt_at, timezone)
      values (t.id, t.user_id, ch, target, target, tz)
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
  for open_task in select id from public.tasks where user_id = new.user_id and completed = false and reminder_mode <> 'none' loop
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

-- Let an authenticated user permanently remove their own account and cascaded tasks.
create or replace function public.delete_my_account()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.users where id = (select auth.uid());
$$;

revoke all on function public.delete_my_account() from public, anon, authenticated;
grant execute on function public.delete_my_account() to authenticated;
