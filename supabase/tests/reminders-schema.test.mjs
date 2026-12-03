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

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
