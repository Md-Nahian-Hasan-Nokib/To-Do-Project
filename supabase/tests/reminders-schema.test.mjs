// Loads supabase/schema.sql into PGlite (Postgres in WebAssembly) with stubs for Supabase's auth
// schema and roles, then checks the reminder triggers, claiming, policies and privileges.
// Run with: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const schemaPath = process.argv[2] || fileURLToPath(new URL('../schema.sql', import.meta.url));
const db = new PGlite();
let failures = 0;
const check = (name, condition, detail = '') => { console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  ${detail}`}`); if (!condition) failures += 1; };
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const expectError = async (name, sql, pattern) => {
  try { await db.exec(sql); check(name, false, 'no error raised'); }
  catch (error) { check(name, pattern.test(error.message), error.message); }
};

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  grant usage on schema auth to authenticated, service_role;
  create table auth.users (id uuid primary key, email varchar(255), email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  grant execute on function auth.uid(), auth.jwt() to authenticated, anon, service_role;
  create publication supabase_realtime;
  grant usage on schema public to anon, authenticated, service_role;
`);
await db.exec(readFileSync(schemaPath, 'utf8'));
// Running the migration twice must succeed (the project re-runs it after every pull).
await db.exec(readFileSync(schemaPath, 'utf8'));
check('schema.sql applies twice without errors', true);
// No extra grants here: the schema itself must give the service role what the Edge Functions use.

const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
await db.exec(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('${U1}', 'one@example.com', now(), '{"full_name":"User One"}'), ('${U2}', 'two@example.com', null, '{}');`);

const rows = (taskId) => q(`select channel, status, scheduled_at, last_error from public.task_reminders where task_id = $1 order by created_at, channel`, [taskId]);
const live = async (taskId) => (await rows(taskId)).filter((row) => row.status === 'pending');
const insertTask = async (fields) => (await one(`insert into public.tasks (user_id, title, ${Object.keys(fields).join(', ')}) values ('${U1}', 'Task', ${Object.keys(fields).map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(fields))).id;

// 1. Creation
const t1 = await insertTask({ due_at: new Date(Date.now() + 2 * 3600e3).toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 15 });
let r = await rows(t1);
check('creating a task with a reminder schedules one email reminder', r.length === 1 && r[0].channel === 'email' && r[0].status === 'pending', JSON.stringify(r));
const due1 = (await one(`select due_at from public.tasks where id = $1`, [t1])).due_at;
check('reminder time is due_at minus the offset', r[0].scheduled_at.getTime() === due1.getTime() - 15 * 60e3);

// 2. Unrelated edits do not churn
await db.query(`update public.tasks set title = 'Renamed', notes = 'x' where id = $1`, [t1]);
check('editing title or notes leaves the schedule alone', (await rows(t1)).length === 1);

// 3. Reschedule
await db.query(`update public.tasks set due_at = due_at + interval '1 hour' where id = $1`, [t1]);
r = await rows(t1);
check('rescheduling cancels the old reminder and creates a new one', r.length === 2 && r[0].status === 'cancelled' && r[0].last_error === 'Rescheduled' && r[1].status === 'pending', JSON.stringify(r));

// 4. Complete / reopen
await db.query(`update public.tasks set completed = true where id = $1`, [t1]);
check('completing a task cancels its pending reminders', (await live(t1)).length === 0 && (await rows(t1)).some((row) => row.last_error === 'Task completed'));
await db.query(`update public.tasks set completed = false where id = $1`, [t1]);
check('reopening a task schedules its reminder again', (await live(t1)).length === 1);

// 5. Turning the reminder off
await db.query(`update public.tasks set reminder_mode = 'none', reminder_offset_minutes = null where id = $1`, [t1]);
check('turning the reminder off cancels it', (await live(t1)).length === 0 && (await rows(t1)).some((row) => row.last_error === 'Reminder turned off'));

// 6. Claiming is atomic and never duplicates; sent reminders are not re-created
const t2 = await insertTask({ due_at: new Date(Date.now() + 3600e3).toISOString(), reminder_mode: 'custom', reminder_at: new Date(Date.now() - 60e3).toISOString() });
const claimed = await q(`select * from public.claim_due_reminders(50)`);
const mine = claimed.filter((row) => row.task_id === t2);
check('a due reminder is claimed with task and contact details', mine.length === 1 && mine[0].email === 'one@example.com' && mine[0].email_confirmed === true && mine[0].display_name === 'User One' && mine[0].attempt_count === 1, JSON.stringify(mine));
check('a second claim does not return the same reminder', (await q(`select * from public.claim_due_reminders(50)`)).length === 0);
await db.query(`update public.task_reminders set status = 'sent', sent_at = now() where task_id = $1`, [t2]);
await db.query(`update public.tasks set reminder_mode = 'none', reminder_at = null where id = $1`, [t2]);
const sentAt = (await one(`select scheduled_at from public.task_reminders where task_id = $1`, [t2])).scheduled_at;
await db.query(`update public.tasks set reminder_mode = 'custom', reminder_at = $2 where id = $1`, [t2, sentAt.toISOString()]);
r = await rows(t2);
check('re-saving an already-sent reminder time does not send it again', r.length === 1 && r[0].status === 'sent', JSON.stringify(r));

// 7. Late-reminder policy
const t3 = await insertTask({ due_at: new Date(Date.now() - 30 * 60e3).toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 15 });
check('a reminder for a deadline 30 minutes ago is still scheduled (sent at once)', (await live(t3)).length === 1);
const t4 = await insertTask({ due_at: new Date(Date.now() - 2 * 3600e3).toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 15 });
check('a reminder for a deadline 2 hours ago is not scheduled', (await live(t4)).length === 0);
const t5 = await insertTask({ due_at: new Date(Date.now() + 2 * 3600e3).toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 1440 });
check('"1 day before" a deadline 2 hours away is scheduled (time already passed, deadline ahead)', (await live(t5)).length === 1);

// 8. Settings: SMS requires a verified phone; default channel changes reschedule
await expectError('SMS cannot be enabled without a verified phone', `insert into public.notification_settings (user_id, sms_enabled) values ('${U1}', true)`, /notification_settings_sms_needs_phone/);
await expectError('an unknown time zone is rejected', `insert into public.notification_settings (user_id, timezone) values ('${U1}', 'Mars/Olympus')`, /Unknown time zone/);
await db.exec(`insert into public.notification_settings (user_id, timezone, phone_e164, phone_verified_at, sms_enabled, default_channel) values ('${U1}', 'America/New_York', '+8801712345678', now(), true, 'both')`);
r = await live(t3);
check('choosing Email and SMS by default adds SMS reminders to open tasks', r.length === 2 && r.some((row) => row.channel === 'sms'), JSON.stringify(r));
await db.exec(`update public.notification_settings set sms_enabled = false, default_channel = 'email' where user_id = '${U1}'`);
r = await rows(t3);
check('turning SMS off cancels pending SMS reminders', !r.some((row) => row.channel === 'sms' && row.status === 'pending') && r.some((row) => row.channel === 'sms' && row.status === 'cancelled'), JSON.stringify(r));
await db.exec(`update public.notification_settings set email_enabled = false where user_id = '${U1}'`);
check('turning email off cancels pending email reminders', (await live(t3)).length === 0);
await db.exec(`update public.notification_settings set email_enabled = true where user_id = '${U1}'`);

// 9. Daylight saving: "1 day before" keeps the local clock time
const t6 = await insertTask({ due_at: '2027-03-14T16:00:00Z', reminder_mode: 'offset', reminder_offset_minutes: 1440 }); // 12:00 EDT, the day DST starts
r = await live(t6);
check('"1 day before" across a DST change keeps the same local time (23 hours earlier)', r.length === 1 && r[0].scheduled_at.toISOString() === '2027-03-13T17:00:00.000Z', JSON.stringify(r));

// 10. Constraints
await expectError('an offset reminder needs an offset', `insert into public.tasks (user_id, title, reminder_mode) values ('${U1}', 'x', 'offset')`, /tasks_reminder_mode_check/);
await expectError('only supported offsets are accepted', `insert into public.tasks (user_id, title, reminder_mode, reminder_offset_minutes) values ('${U1}', 'x', 'offset', 7)`, /tasks_reminder_offset_check/);
await expectError('unknown channels are rejected', `insert into public.tasks (user_id, title, reminder_channel) values ('${U1}', 'x', 'pigeon')`, /tasks_reminder_channel_check/);

// 11. Abandoned processing rows are failed, not resent
const t7 = await insertTask({ reminder_mode: 'custom', reminder_at: new Date(Date.now() - 60e3).toISOString() });
await db.query(`update public.task_reminders set status = 'processing', locked_at = now() - interval '20 minutes' where task_id = $1`, [t7]);
await q(`select * from public.claim_due_reminders(50)`);
r = await rows(t7);
check('a reminder stuck in processing is marked failed instead of resent', r[0].status === 'failed' && /not retried/.test(r[0].last_error), JSON.stringify(r));

// 12. Retry: a reminder put back to pending with a future next_attempt_at is not claimed early
const t8 = await insertTask({ reminder_mode: 'custom', reminder_at: new Date(Date.now() - 60e3).toISOString() });
await db.query(`update public.task_reminders set attempt_count = 1, next_attempt_at = now() + interval '5 minutes' where task_id = $1`, [t8]);
check('a retry waits for next_attempt_at', !(await q(`select * from public.claim_due_reminders(50)`)).some((row) => row.task_id === t8));
await db.query(`update public.task_reminders set next_attempt_at = now() - interval '1 second' where task_id = $1`, [t8]);
const retried = (await q(`select * from public.claim_due_reminders(50)`)).find((row) => row.task_id === t8);
check('a retry is claimed once due and counts the attempt', retried?.attempt_count === 2, JSON.stringify(retried));

// 13. Deleting a task removes its reminders
await db.query(`delete from public.tasks where id = $1`, [t3]);
check('deleting a task removes its reminders', (await rows(t3)).length === 0);

// 14. Row-level security and privileges, as Supabase's authenticated role
const t9 = await insertTask({ due_at: new Date(Date.now() + 5 * 3600e3).toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 60 });
await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${U2}', false);`);
check('another user cannot read your reminders', (await q(`select * from public.task_reminders`)).length === 0);
check('another user cannot read your notification settings', (await q(`select * from public.notification_settings`)).length === 0);
await expectError('users cannot insert reminder rows directly', `insert into public.task_reminders (task_id, user_id, channel, scheduled_at, next_attempt_at) values ('${t9}', '${U2}', 'email', now(), now())`, /permission denied/);
await expectError('users cannot run the scheduler claim', `select * from public.claim_due_reminders(50)`, /permission denied/);
await expectError('users cannot set a phone number directly', `update public.notification_settings set phone_e164 = '+8801700000000', phone_verified_at = now()`, /permission denied/);
await expectError('SMS cannot be enabled through the settings function without a verified phone', `select public.save_my_notification_settings(true, true, 'sms', 15, 'Asia/Dhaka')`, /Verify a phone number/);
const saved = await one(`select (public.save_my_notification_settings(true, false, 'email', 30, 'Asia/Dhaka')).*`);
check('a user can save their own preferences through the settings function', saved.user_id === U2 && saved.default_offset_minutes === 30 && saved.timezone === 'Asia/Dhaka', JSON.stringify(saved));
await db.exec(`select set_config('request.jwt.claim.sub', '${U1}', false);`);
check('the owner can read their reminders', (await q(`select * from public.task_reminders where task_id = '${t9}'`)).length === 1);
await db.exec(`update public.tasks set reminder_offset_minutes = 30 where id = '${t9}'`);
check('the owner can change reminder settings on their task, which reschedules it', (await q(`select * from public.task_reminders where task_id = '${t9}' and status = 'pending'`))[0]?.scheduled_at.getTime() === (await one(`select due_at from public.tasks where id = '${t9}'`)).due_at.getTime() - 30 * 60e3);
await db.exec(`select public.remove_my_phone();`);
const afterRemove = await one(`select phone_e164, sms_enabled, default_channel from public.notification_settings`);
check('removing the phone turns SMS off', afterRemove.phone_e164 === null && afterRemove.sms_enabled === false && afterRemove.default_channel === 'email', JSON.stringify(afterRemove));
await db.exec(`reset role;`);

// 15. The service role (used by the Edge Functions) has the table access the functions need
await db.exec(`set role service_role;`);
try {
  await db.exec(`select phone_e164, phone_verified_at, last_test_sent_at from public.notification_settings limit 1`);
  await db.exec(`update public.notification_settings set last_test_sent_at = now() where user_id = '${U1}'`);
  await db.exec(`insert into public.notification_settings (user_id, last_test_sent_at) values ('${U2}', now()) on conflict (user_id) do update set last_test_sent_at = excluded.last_test_sent_at`);
  await db.exec(`insert into public.phone_verifications (user_id, phone_e164, code_hash, code_salt, expires_at) values ('${U1}', '+8801712345678', 'h', 's', now() + interval '10 minutes')`);
  await db.exec(`update public.phone_verifications set attempts = 1 where user_id = '${U1}'; delete from public.phone_verifications where user_id = '${U1}'`);
  await db.exec(`update public.task_reminders set updated_at = now() where task_id = '${t9}'`);
  await db.exec(`select * from public.claim_due_reminders(5)`);
  check('the service role can read and write the tables the Edge Functions use', true);
} catch (error) { check('the service role can read and write the tables the Edge Functions use', false, error.message); }
await db.exec(`reset role;`);

// 16. Task field limits
await expectError('notes longer than 4000 characters are rejected', `insert into public.tasks (user_id, title, notes) values ('${U1}', 'x', repeat('a', 4001))`, /tasks_notes_length_check/);
await expectError('more than 100 steps are rejected', `insert into public.tasks (user_id, title, subtasks) values ('${U1}', 'x', (select jsonb_agg(jsonb_build_object('id', g::text, 'title', 's', 'completed', false)) from generate_series(1, 101) g))`, /tasks_subtasks_length_check/);

// 17. Shared space management
const asUser = (id) => db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false);`);
await asUser(U1);
const ws = (await one(`select public.create_workspace('Flat 4B') as id`)).id;
await db.exec(`reset role; insert into public.workspace_members (workspace_id, user_id, role) values ('${ws}', '${U2}', 'member');`);
const sharedTask = (await one(`insert into public.tasks (user_id, title, workspace_id, due_at, reminder_mode, reminder_offset_minutes) values ('${U2}', 'Buy milk', '${ws}', now() + interval '3 hours', 'offset', 15) returning id`)).id;
check('a member’s task in a space gets a reminder', (await live(sharedTask)).length === 1);

await asUser(U2);
const members = await q(`select * from public.list_workspace_members('${ws}')`);
check('members can list everyone in the space, owner first', members.length === 2 && members[0].role === 'owner' && members[0].email === 'one@example.com', JSON.stringify(members));
check('a member cannot list pending invitations', (await q(`select * from public.list_workspace_invites('${ws}')`)).length === 0);
await expectError('a member cannot rename the space', `select public.rename_workspace('${ws}', 'Mine now')`, /Only the owner/);
await expectError('a member cannot delete the space', `select public.delete_workspace('${ws}')`, /Only the owner/);
await expectError('a member cannot remove others', `select public.remove_workspace_member('${ws}', '${U1}')`, /Only the owner/);

await asUser(U1);
await db.exec(`select public.create_workspace_invite('${ws}', 'friend@example.com')`);
let invites = await q(`select * from public.list_workspace_invites('${ws}')`);
check('the owner can list pending invitations with their link token', invites.length === 1 && invites[0].invite_email === 'friend@example.com' && invites[0].invite_token, JSON.stringify(invites));
await db.exec(`select public.revoke_workspace_invite('${invites[0].id}')`);
check('the owner can revoke an invitation', (await q(`select * from public.list_workspace_invites('${ws}')`)).length === 0);
await db.exec(`select public.rename_workspace('${ws}', '  Flat 4C  ')`);
check('the owner can rename the space (trimmed)', (await one(`select name from public.workspaces where id = '${ws}'`)).name === 'Flat 4C');
await expectError('a blank name is rejected', `select public.rename_workspace('${ws}', '   ')`, /Invalid workspace name/);
await expectError('the owner cannot remove themselves', `select public.remove_workspace_member('${ws}', '${U1}')`, /cannot remove themselves/);
await expectError('the owner cannot leave their own space', `select public.leave_workspace('${ws}')`, /cannot leave/);
await db.exec(`select public.remove_workspace_member('${ws}', '${U2}')`);
await db.exec(`reset role;`);
r = await rows(sharedTask);
check('removing a member keeps their tasks but cancels their reminders', r.length === 1 && r[0].status === 'cancelled' && r[0].last_error === 'No longer a member of this space', JSON.stringify(r));
await db.exec(`update public.tasks set due_at = due_at + interval '1 hour' where id = '${sharedTask}'`);
check('rescheduling a departed member’s task does not remind them again', (await live(sharedTask)).length === 0);

await asUser(U2);
check('a former member can no longer list the space’s members', (await q(`select * from public.list_workspace_members('${ws}')`)).length === 0);
await expectError('a non-member cannot leave', `select public.leave_workspace('${ws}')`, /not a member/);
await db.exec(`reset role; insert into public.workspace_members (workspace_id, user_id, role) values ('${ws}', '${U2}', 'member');`);
await asUser(U2);
await db.exec(`select public.leave_workspace('${ws}')`);
await db.exec(`reset role;`);
check('a member can leave a space', (await q(`select 1 from public.workspace_members where workspace_id = '${ws}' and user_id = '${U2}'`)).length === 0);

await asUser(U1);
await db.exec(`select public.delete_workspace('${ws}')`);
await db.exec(`reset role;`);
check('deleting a space removes it and its tasks', (await q(`select 1 from public.workspaces where id = '${ws}'`)).length === 0 && (await q(`select 1 from public.tasks where id = '${sharedTask}'`)).length === 0);

// 18. Spaces: details, assignment, moving, invitations, ownership and account deletion
const [A, B, C, D] = ['aaaaaaaa-0000-0000-0000-00000000000a', 'bbbbbbbb-0000-0000-0000-00000000000b', 'cccccccc-0000-0000-0000-00000000000c', 'dddddddd-0000-0000-0000-00000000000d'];
await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ('${A}', 'a@example.com', now()), ('${B}', 'b@example.com', now()), ('${C}', 'c@example.com', now()), ('${D}', 'd@example.com', now());`);
// Let tests choose the signed-in email, which accept_workspace_invite checks.
await db.exec(`create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;`);
// iat is when the person signed in; delete_my_account() wants a recent one.
const signIn = (id, email, iat = Math.floor(Date.now() / 1000)) => db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false); select set_config('request.jwt.claims', '${JSON.stringify({ email: email || '', iat })}', false);`);
const asAdmin = () => db.exec('reset role;');
const pending = async (taskId) => q(`select user_id, status from public.task_reminders where task_id = $1 and status = 'pending'`, [taskId]);

await signIn(A, 'a@example.com');
const space = (await one(`select public.create_space('Study group', '  Thesis work  ', 'sky') as id`)).id;
const created = await one(`select name, description, color, owner_id from public.workspaces where id = '${space}'`);
check('a space can be created with a description and colour', created.description === 'Thesis work' && created.color === 'sky' && created.owner_id === A, JSON.stringify(created));
await expectError('an unknown colour is rejected', `select public.create_space('X', '', 'neon')`, /Invalid space colour/);

// Invitations
const token1 = (await one(`select public.create_workspace_invite('${space}', 'B@Example.com') as t`)).t;
const token2 = (await one(`select public.create_workspace_invite('${space}', 'b@example.com') as t`)).t;
await expectError('members cannot read invitations directly', `select * from public.workspace_invites`, /permission denied/);
await asAdmin();
check('inviting the same email twice reuses one invitation', token1 === token2 && (await q(`select 1 from public.workspace_invites where workspace_id = '${space}'`)).length === 1);
await signIn(A, 'a@example.com');
await expectError('the owner cannot invite someone already in the space', `select public.create_workspace_invite('${space}', 'a@example.com')`, /already a member/);
await signIn(C, 'c@example.com');
await expectError('an invitation cannot be accepted by a different email', `select public.accept_workspace_invite('${token1}')`, /different email address/);
await expectError('an unknown invitation token is rejected clearly', `select public.accept_workspace_invite('00000000-0000-0000-0000-000000000000')`, /invalid or was revoked/);
await signIn(B, 'b@example.com');
check('the invited email can accept', (await one(`select public.accept_workspace_invite('${token1}') as id`)).id === space);
check('opening the same invitation again is harmless', (await one(`select public.accept_workspace_invite('${token1}') as id`)).id === space);
await signIn(A, 'a@example.com');
const expiredToken = (await one(`select public.create_workspace_invite('${space}', 'c@example.com') as t`)).t;
await asAdmin(); await db.exec(`update public.workspace_invites set expires_at = now() - interval '1 minute' where invite_token = '${expiredToken}'`);
await signIn(C, 'c@example.com');
await expectError('an expired invitation explains itself', `select public.accept_workspace_invite('${expiredToken}')`, /has expired/);

// Privacy: an outsider sees nothing of the space
await asAdmin();
const shared = (await one(`insert into public.tasks (user_id, title, workspace_id, due_at, reminder_mode, reminder_offset_minutes) values ('${A}', 'Write chapter', '${space}', now() + interval '1 day', 'offset', 60) returning id`)).id;
const privateTask = (await one(`insert into public.tasks (user_id, title) values ('${A}', 'Diary') returning id`)).id;
await signIn(C, 'c@example.com');
check('an outsider cannot read a space’s tasks', (await q(`select 1 from public.tasks where id = '${shared}'`)).length === 0);
await expectError('an outsider cannot change a space', `select public.update_workspace('${space}', 'Mine', '', 'pine')`, /Only the owner/);
await signIn(B, 'b@example.com');
check('a member cannot read another member’s personal task', (await q(`select 1 from public.tasks where id = '${privateTask}'`)).length === 0);
await expectError('a member cannot promote themselves', `update public.workspace_members set role = 'owner' where user_id = '${B}'`, /permission denied/);
await expectError('a member cannot transfer the space', `select public.transfer_workspace_ownership('${space}', '${B}')`, /Only the owner/);

// Assignment
await expectError('a task cannot be assigned to someone outside the space', `update public.tasks set assigned_to = '${C}' where id = '${shared}'`, /member of its space/);
await db.exec(`update public.tasks set assigned_to = '${B}' where id = '${shared}'`);
let p1 = await pending(shared);
check('assigning a task moves its reminder to the assignee', p1.length === 1 && p1[0].user_id === B, JSON.stringify(p1));
await signIn(A, 'a@example.com');
await expectError('a personal task cannot be assigned', `update public.tasks set assigned_to = '${A}' where id = '${privateTask}'`, /member of its space/);

// Moving tasks
await signIn(B, 'b@example.com');
await expectError('only the task’s creator can move it out of a space', `update public.tasks set workspace_id = null where id = '${shared}'`, /Only the person who created/);
await signIn(A, 'a@example.com');
await db.exec(`update public.tasks set workspace_id = null where id = '${shared}'`);
await asAdmin();
const moved = await one(`select workspace_id, assigned_to from public.tasks where id = '${shared}'`);
p1 = await pending(shared);
check('moving a task to Personal clears its assignee and reminds the creator again', moved.workspace_id === null && moved.assigned_to === null && p1.length === 1 && p1[0].user_id === A, JSON.stringify({ moved, p1 }));
await signIn(A, 'a@example.com');
await db.exec(`update public.tasks set workspace_id = '${space}', assigned_to = '${B}' where id = '${shared}'`);
check('moving a task into a space can assign a member in the same step', (await one(`select assigned_to from public.tasks where id = '${shared}'`)).assigned_to === B);

// Ownership transfer
await db.exec(`select public.transfer_workspace_ownership('${space}', '${B}')`);
await asAdmin();
const roles = Object.fromEntries((await q(`select user_id, role from public.workspace_members where workspace_id = '${space}'`)).map((row) => [row.user_id, row.role]));
check('ownership transfer swaps the roles and the recorded owner', roles[A] === 'member' && roles[B] === 'owner' && (await one(`select owner_id from public.workspaces where id = '${space}'`)).owner_id === B, JSON.stringify(roles));
await signIn(A, 'a@example.com');
await expectError('the previous owner loses owner rights', `select public.update_workspace('${space}', 'Renamed', '', 'pine')`, /Only the owner/);
await signIn(B, 'b@example.com');
await db.exec(`select public.update_workspace('${space}', 'Study group 2', 'Final push', 'plum')`);
check('the new owner can edit the space details', (await one(`select color from public.workspaces where id = '${space}'`)).color === 'plum');

// Leaving clears your assignments
await db.exec(`select public.transfer_workspace_ownership('${space}', '${A}')`);
await db.exec(`select public.leave_workspace('${space}')`);
await asAdmin();
p1 = await pending(shared);
check('leaving a space unassigns you and the reminder returns to the creator', (await one(`select assigned_to from public.tasks where id = '${shared}'`)).assigned_to === null && p1.length === 1 && p1[0].user_id === A, JSON.stringify(p1));

// Account deletion keeps shared work
await db.exec(`insert into public.workspace_members (workspace_id, user_id, role) values ('${space}', '${C}', 'member'), ('${space}', '${D}', 'member');`);
const cTask = (await one(`insert into public.tasks (user_id, title, workspace_id, due_at, reminder_mode, reminder_offset_minutes) values ('${C}', 'Book room', '${space}', now() + interval '1 day', 'offset', 15) returning id`)).id;
const cPersonal = (await one(`insert into public.tasks (user_id, title) values ('${C}', 'C private') returning id`)).id;
await signIn(C, 'c@example.com', Math.floor(Date.now() / 1000) - 3600);
await expectError('deleting an account needs a recent sign-in', `select public.delete_my_account()`, /password again/);
await signIn(C, 'c@example.com');
const cSolo = (await one(`select public.create_space('Just me') as id`)).id;
await db.exec(`select public.delete_my_account()`);
await asAdmin();
const kept = await one(`select user_id, workspace_id, reminder_mode from public.tasks where id = '${cTask}'`);
check('a member’s deleted account keeps their shared task, now owned by the space owner, reminder off', kept?.user_id === A && kept.workspace_id === space && kept.reminder_mode === 'none', JSON.stringify(kept));
check('their personal tasks and solo spaces are deleted', (await q(`select 1 from public.tasks where id = '${cPersonal}'`)).length === 0 && (await q(`select 1 from public.workspaces where id = '${cSolo}'`)).length === 0);
check('the new owner is not reminded about the inherited task', (await pending(cTask)).length === 0);

await db.exec(`delete from auth.users where id = '${A}'`);
const after = await one(`select owner_id from public.workspaces where id = '${space}'`);
check('when an owner’s account is deleted, the space passes to the longest-standing member', after?.owner_id === D && (await one(`select role from public.workspace_members where workspace_id = '${space}' and user_id = '${D}'`)).role === 'owner', JSON.stringify(after));
check('the departed owner’s shared tasks stay in the space', (await one(`select user_id from public.tasks where id = '${shared}'`))?.user_id === D);

// AI assistant daily limit
await db.exec(`set role service_role;`);
const claims = [];
for (let i = 0; i < 3; i += 1) claims.push((await one(`select public.claim_ai_request('${D}', 2) as total`)).total);
check('the AI limit counts requests and stops at the daily limit', JSON.stringify(claims) === '[1,2,null]', JSON.stringify(claims));
await db.exec(`reset role;`);
await asUser(D);
await expectError('people can’t read or reset their own AI usage', `select * from public.ai_usage`, /permission denied/);
await expectError('people can’t call the AI limit function directly', `select public.claim_ai_request('${D}', 1000)`, /permission denied/);
await db.exec(`reset role;`);

// A failed AI request is given back
await db.exec(`set role service_role; select public.refund_ai_request('${D}');`);
check('a failed AI request is given back', (await one(`select public.claim_ai_request('${D}', 2) as total`)).total === 2);
await db.exec(`reset role;`);
await asUser(D);
await expectError('people can’t give back their own AI requests', `select public.refund_ai_request('${D}')`, /permission denied/);
await db.exec(`reset role;`);

// Phone codes: each try is counted in one statement
await db.exec(`insert into public.phone_verifications (user_id, phone_e164, code_hash, code_salt, expires_at) values ('${D}', '+8801712345678', 'h', 's', now() + interval '10 minutes')`);
await db.exec(`set role service_role;`);
const tries = [];
for (let i = 0; i < 6; i += 1) tries.push((await q(`select attempts from public.claim_phone_code_attempt('${D}', 5)`))[0]?.attempts ?? null);
check('a phone code allows five tries, then none', JSON.stringify(tries) === '[1,2,3,4,5,null]', JSON.stringify(tries));
await db.exec(`reset role; update public.phone_verifications set attempts = 0, expires_at = now() - interval '1 second' where user_id = '${D}'; set role service_role;`);
check('an expired phone code allows no tries', (await q(`select * from public.claim_phone_code_attempt('${D}', 5)`)).length === 0);
await db.exec(`reset role;`);
await asUser(D);
await expectError('people can’t count phone code tries themselves', `select * from public.claim_phone_code_attempt('${D}', 5)`, /permission denied/);
await db.exec(`reset role;`);

// Browser push: one browser, whoever is signed in on it
const endpoint = 'https://push.example.com/abc';
const subscription = JSON.stringify({ endpoint, keys: { p256dh: 'k', auth: 'a' } });
await asUser(B);
await db.exec(`select public.save_push_subscription('${endpoint}', '${subscription}')`);
await db.exec(`select public.save_push_subscription('${endpoint}', '${subscription}')`);
await asUser(D);
await db.exec(`select public.save_push_subscription('${endpoint}', '${subscription}')`);
await expectError('a push subscription must match its endpoint', `select public.save_push_subscription('https://push.example.com/other', '${subscription}')`, /Invalid push subscription/);
await expectError('a push endpoint must be https', `select public.save_push_subscription('http://push.example.com/abc', '{"endpoint":"http://push.example.com/abc"}')`, /Invalid push subscription/);
await db.exec(`reset role;`);
const owners = await q(`select user_id from public.push_subscriptions where endpoint = '${endpoint}'`);
check('a browser’s push subscription moves to whoever signs in on it', owners.length === 1 && owners[0].user_id === D, JSON.stringify(owners));
await db.exec(`set role anon;`);
await expectError('signed-out visitors can’t save push subscriptions', `select public.save_push_subscription('${endpoint}', '${subscription}')`, /permission denied/);
await db.exec(`reset role;`);

// Browser push follows each task's reminder
const pushTask = async (fields) => (await one(`insert into public.tasks (user_id, title, ${Object.keys(fields).join(', ')}) values ('${D}', 'Push', ${Object.keys(fields).map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(fields))).id;
const minutes = (n) => new Date(Date.now() + n * 60e3).toISOString();
const pushDue = await pushTask({ due_at: minutes(10), reminder_mode: 'offset', reminder_offset_minutes: 15 });
const pushLater = await pushTask({ due_at: minutes(60), reminder_mode: 'offset', reminder_offset_minutes: 15 });
const pushOff = await pushTask({ due_at: minutes(-5) });
const pushStale = await pushTask({ due_at: minutes(-180), reminder_mode: 'offset', reminder_offset_minutes: 0 });
const pushCustom = await pushTask({ due_at: minutes(120), reminder_mode: 'custom', reminder_at: minutes(-2) });
const pushRecentOverdue = await pushTask({ due_at: minutes(-30), reminder_mode: 'offset', reminder_offset_minutes: 60 });
await db.exec(`set role service_role;`);
const pushed = (await q(`select id from public.claim_due_tasks()`)).map((row) => row.id);
await db.exec(`reset role;`);
check('push fires once a task’s reminder time arrives', pushed.includes(pushDue) && pushed.includes(pushCustom) && pushed.includes(pushRecentOverdue), JSON.stringify(pushed));
check('push waits for reminders that aren’t due yet', !pushed.includes(pushLater));
check('push skips tasks whose reminder is off', !pushed.includes(pushOff));
check('push skips reminders more than an hour late', !pushed.includes(pushStale));
await db.exec(`set role service_role;`);
check('push fires only once per reminder', (await q(`select id from public.claim_due_tasks()`)).length === 0);
await db.exec(`reset role; update public.tasks set reminder_offset_minutes = 30 where id = '${pushDue}'; set role service_role;`);
check('changing the reminder arms push again', (await q(`select id from public.claim_due_tasks()`)).map((row) => row.id).includes(pushDue));
await db.exec(`reset role;`);

// Time estimates and completion times
const est = (await one(`insert into public.tasks (user_id, title, estimate_minutes) values ('${D}', 'Estimate me', 45) returning id, estimate_minutes, completed_at`));
check('a task can carry a time estimate', est.estimate_minutes === 45 && est.completed_at === null);
await expectError('an estimate must be 1 to 1440 minutes', `insert into public.tasks (user_id, title, estimate_minutes) values ('${D}', 'x', 0)`, /tasks_estimate_minutes_check/);
await db.exec(`update public.tasks set completed = true where id = '${est.id}'`);
const doneAt = (await one(`select completed_at from public.tasks where id = '${est.id}'`)).completed_at;
check('completing a task records when', doneAt instanceof Date && Date.now() - doneAt.getTime() < 60e3);
await db.exec(`update public.tasks set title = 'Renamed', completed_at = now() - interval '3 days' where id = '${est.id}'`);
check('the completion time can’t be rewritten', (await one(`select completed_at from public.tasks where id = '${est.id}'`)).completed_at.getTime() === doneAt.getTime());
await db.exec(`update public.tasks set completed = false where id = '${est.id}'`);
check('reopening a task clears its completion time', (await one(`select completed_at from public.tasks where id = '${est.id}'`)).completed_at === null);
await asUser(D);
await db.exec(`update public.tasks set estimate_minutes = 30 where id = '${est.id}'`);
await expectError('people can’t set the completion time themselves', `update public.tasks set completed_at = now() where id = '${est.id}'`, /permission denied/);
await db.exec(`reset role;`);
check('people can change their task’s estimate', (await one(`select estimate_minutes from public.tasks where id = '${est.id}'`)).estimate_minutes === 30);

// Weekly digest: off until turned on, sent once on Monday morning in the person's time zone
await asUser(B);
check('the weekly digest is off until turned on', (await q(`select * from public.weekly_digests`)).length === 0);
const digest = await one(`select (public.set_weekly_digest(true)).*`);
check('people can turn the weekly digest on', digest.enabled === true && digest.user_id === B);
await expectError('people can’t mark their digest as sent', `update public.weekly_digests set last_sent_at = now()`, /permission denied/);
await expectError('people can’t claim digests', `select * from public.claim_weekly_digests()`, /permission denied/);
await db.exec(`reset role; insert into public.notification_settings (user_id, timezone) values ('${B}', 'Asia/Dhaka') on conflict (user_id) do update set timezone = excluded.timezone;`);
await db.exec(`set role service_role;`);
const sundayEvening = await q(`select * from public.claim_weekly_digests(100, '2026-12-13T14:00:00Z')`); // Sun 20:00 in Dhaka
const mondayMorning = await q(`select * from public.claim_weekly_digests(100, '2026-12-14T02:30:00Z')`); // Mon 08:30 in Dhaka
const sameMorning = await q(`select * from public.claim_weekly_digests(100, '2026-12-14T02:45:00Z')`);
const nextMonday = await q(`select * from public.claim_weekly_digests(100, '2026-12-21T02:10:00Z')`);
await db.exec(`reset role;`);
check('the digest waits for Monday 8am in the person’s time zone', sundayEvening.length === 0 && mondayMorning.length === 1 && mondayMorning[0].email === 'b@example.com' && mondayMorning[0].timezone === 'Asia/Dhaka', JSON.stringify(mondayMorning));
check('the digest is sent once a week', sameMorning.length === 0 && nextMonday.length === 1);
await asUser(B);
await db.exec(`select public.set_weekly_digest(false)`);
await db.exec(`reset role; set role service_role;`);
check('a digest that was turned off isn’t sent', (await q(`select * from public.claim_weekly_digests(100, '2026-12-28T02:10:00Z')`)).length === 0);
await db.exec(`reset role;`);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
