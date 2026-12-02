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
grant insert (id, user_id, title, completed, due_at, priority, category, notes, subtasks, repeat_rule, series_id, workspace_id), update (title, completed, due_at, priority, category, notes, subtasks, repeat_rule, series_id, workspace_id) on public.tasks to authenticated;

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

-- Keep already-open clients up to date when the Supabase Realtime extension is enabled.
do $$
begin
  alter publication supabase_realtime add table public.tasks;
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
