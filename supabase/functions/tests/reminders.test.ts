// Run with: deno test --allow-env supabase/functions/tests
import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { failed, maskEmail, maskPhone, safeEqual, sanitizeError, sent } from '../_shared/delivery.ts';
import { emailConfig, freeSenderProblem, sendEmail, smtpOutcome, smtpSender } from '../_shared/email.ts';
import { dueWording, formatDeadline, reminderEmail, reminderSms } from '../_shared/messages.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { sendSms } from '../_shared/sms.ts';
import { decideOutcome, isStale, MAX_ATTEMPTS } from '../send-task-reminders/policy.ts';

const now = new Date('2026-12-05T02:00:00Z'); // 8:00 AM in Dhaka (UTC+6)

Deno.test('normalizes Bangladeshi and international phone numbers', () => {
  assertEquals(normalizePhone('01712345678'), '+8801712345678');
  assertEquals(normalizePhone('+880 1712-345678'), '+8801712345678');
  assertEquals(normalizePhone('8801712345678'), '+8801712345678');
  assertEquals(normalizePhone('00447911123456'), '+447911123456');
  assertEquals(normalizePhone('01212345678'), null); // not a mobile prefix
  assertEquals(normalizePhone('+88017123'), null);
  assertEquals(normalizePhone('call me'), null);
  assertEquals(normalizePhone(42), null);
});

Deno.test('retries temporary failures with backoff and stops after the attempt limit', () => {
  const first = decideOutcome(failed('HTTP 503', true), 1, now);
  assertEquals(first.status, 'pending');
  if (first.status === 'pending') assertEquals(first.nextAttemptAt, '2026-12-05T02:01:00.000Z');
  const third = decideOutcome(failed('HTTP 503', true), 3, now);
  if (third.status === 'pending') assertEquals(third.nextAttemptAt, '2026-12-05T02:15:00.000Z');
  const last = decideOutcome(failed('HTTP 503', true), MAX_ATTEMPTS, now);
  assertEquals(last.status, 'failed');
  if (last.status === 'failed') assertStringIncludes(last.error, 'gave up after 4 attempts');
});

Deno.test('does not retry permanent failures and records successes', () => {
  assertEquals(decideOutcome(failed('Invalid recipient', false), 1, now).status, 'failed');
  assertEquals(decideOutcome(sent('msg-1'), 1, now), { status: 'sent', providerMessageId: 'msg-1' });
});

Deno.test('drops reminders that come due more than an hour after the deadline', () => {
  assert(!isStale({ scheduled_at: '2026-12-05T01:59:00Z', task_due_at: '2026-12-05T02:14:00Z' }, now));
  // A "1 day before" reminder created two hours before the deadline is still sent.
  assert(!isStale({ scheduled_at: '2026-12-04T04:00:00Z', task_due_at: '2026-12-05T04:00:00Z' }, now));
  assert(isStale({ scheduled_at: '2026-12-04T23:00:00Z', task_due_at: '2026-12-05T00:30:00Z' }, now));
  assert(isStale({ scheduled_at: '2026-12-05T00:30:00Z', task_due_at: null }, now));
});

Deno.test('describes deadlines in the user’s time zone', () => {
  assertEquals(formatDeadline('2026-12-05T04:00:00Z', 'Asia/Dhaka'), 'December 5, 2026, at 10:00 AM (GMT+6)');
  assertEquals(dueWording('2026-12-05T02:15:00Z', now, 'Asia/Dhaka'), 'is due in 15 minutes');
  assertEquals(dueWording('2026-12-05T04:00:00Z', now, 'Asia/Dhaka'), 'is due today at 10:00 AM');
  assertEquals(dueWording('2026-12-06T04:00:00Z', now, 'Asia/Dhaka'), 'is due tomorrow at 10:00 AM');
  assertEquals(dueWording('2026-12-05T02:00:30Z', now, 'Asia/Dhaka'), 'is due now');
  // Invalid zones fall back to UTC instead of throwing.
  assertMatch(formatDeadline('2026-12-05T04:00:00Z', 'Not/AZone'), /4:00 AM \(UTC\)/);
});

Deno.test('builds a reminder email that escapes task content', () => {
  const email = reminderEmail({
    name: 'Nahian', title: 'Submit <script>alert(1)</script> report', notes: 'Bring the\nprinted copy', dueAt: '2026-12-05T04:00:00Z',
    priority: 'high', workspaceName: null, timezone: 'Asia/Dhaka', now, taskUrl: 'https://app.example.com/?task=abc', settingsUrl: 'https://app.example.com/?settings=notifications',
  });
  assertEquals(email.subject, 'Task reminder: Submit <script>alert(1)</script> report');
  assert(!email.html.includes('<script>'));
  assertStringIncludes(email.html, '&lt;script&gt;');
  assertStringIncludes(email.html, 'Bring the<br>printed copy');
  assertStringIncludes(email.html, 'href="https://app.example.com/?task=abc"');
  assertStringIncludes(email.text, '- Deadline: December 5, 2026, at 10:00 AM (GMT+6)');
  assertStringIncludes(email.text, '- Priority: High');
  assertStringIncludes(email.text, 'is due today at 10:00 AM');
});

Deno.test('keeps reminder SMS short', () => {
  const sms = reminderSms({ title: 'Submit Final Assignment', dueAt: '2026-12-05T04:00:00Z', now, timezone: 'Asia/Dhaka' });
  assertEquals(sms, 'Task reminder: "Submit Final Assignment" is due today at 10:00 AM. Please complete it on time.');
  const long = reminderSms({ title: 'x'.repeat(300), dueAt: '2026-12-06T04:00:00Z', now, timezone: 'Asia/Dhaka' });
  assert(long.length <= 160, `SMS was ${long.length} characters`);
});

Deno.test('removes personal data from stored errors and masks recipients', () => {
  assertEquals(sanitizeError('Invalid To +8801712345678 for person@example.com'), 'Invalid To [number] for [email]');
  assertEquals(maskEmail('person@example.com'), 'pe••••@example.com');
  assertEquals(maskPhone('+8801712345678'), '+880•••••••678');
  assert(safeEqual('secret', 'secret'));
  assert(!safeEqual('secret', 'secreT'));
  assert(!safeEqual('secret', 'secret-longer'));
});

function withEnv(values: Record<string, string>, run: () => void | Promise<void>) {
  return async () => {
    const previous = Object.fromEntries(Object.keys(values).map((key) => [key, Deno.env.get(key)]));
    Object.entries(values).forEach(([key, value]) => Deno.env.set(key, value));
    try { await run(); } finally {
      Object.entries(previous).forEach(([key, value]) => (value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value)));
    }
  };
}

function stubFetch(handler: (url: string, init: RequestInit) => Response) {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return Promise.resolve(handler(String(input), init));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

Deno.test('reports missing email configuration instead of pretending to send', withEnv({ EMAIL_PROVIDER: '', EMAIL_API_KEY: '', EMAIL_FROM: '' }, async () => {
  const result = await sendEmail({ to: 'person@example.com', subject: 's', html: 'h', text: 't' });
  assertEquals(result.ok, false);
  if (!result.ok) { assertStringIncludes(result.error, 'not configured'); assertEquals(result.retryable, false); }
}));

Deno.test('sends through Resend with an idempotency key', withEnv({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test', EMAIL_FROM: 'Daylight <reminders@example.com>' }, async () => {
  const fetchStub = stubFetch(() => Response.json({ id: 'email-123' }));
  try {
    const result = await sendEmail({ to: 'person@example.com', subject: 's', html: 'h', text: 't', idempotencyKey: 'task-reminder/1' });
    assertEquals(result, { ok: true, providerMessageId: 'email-123' });
    assertEquals(fetchStub.calls[0].url, 'https://api.resend.com/emails');
    assertEquals((fetchStub.calls[0].init.headers as Record<string, string>)['Idempotency-Key'], 'task-reminder/1');
  } finally { fetchStub.restore(); }
}));

Deno.test('treats Resend rate limits as retryable and validation errors as permanent', withEnv({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test', EMAIL_FROM: 'reminders@example.com' }, async () => {
  let status = 429;
  const fetchStub = stubFetch(() => Response.json({ message: 'slow down' }, { status }));
  try {
    const limited = await sendEmail({ to: 'person@example.com', subject: 's', html: 'h', text: 't' });
    assertEquals(limited.ok ? null : limited.retryable, true);
    status = 422;
    const invalid = await sendEmail({ to: 'person@example.com', subject: 's', html: 'h', text: 't' });
    assertEquals(invalid.ok ? null : invalid.retryable, false);
  } finally { fetchStub.restore(); }
}));

Deno.test('sends SMS through Alpha SMS and reads its error codes', withEnv({ SMS_PROVIDER: 'alpha_sms', SMS_API_KEY: 'key', SMS_SENDER_ID: '' }, async () => {
  let reply: Record<string, unknown> = { error: 0, msg: 'Request successfully submitted', data: { request_id: 4521 } };
  const fetchStub = stubFetch(() => Response.json(reply));
  try {
    assertEquals(await sendSms('+8801712345678', 'hello'), { ok: true, providerMessageId: '4521' });
    const form = new URLSearchParams(String(fetchStub.calls[0].init.body));
    assertEquals(form.get('to'), '8801712345678');
    assertEquals(form.get('msg'), 'hello');
    reply = { error: 416, msg: 'No valid number found' };
    const invalid = await sendSms('+8801712345678', 'hello');
    assertEquals(invalid.ok ? null : invalid.retryable, false);
    reply = { error: 417, msg: 'Insufficient balance' };
    const balance = await sendSms('+8801712345678', 'hello');
    assertEquals(balance.ok ? null : balance.retryable, true);
    const foreign = await sendSms('+447911123456', 'hello');
    assertEquals(foreign.ok, false);
    assertEquals(fetchStub.calls.length, 3); // the foreign number never reached the gateway
  } finally { fetchStub.restore(); }
}));

Deno.test('reports missing SMS configuration', withEnv({ SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_FROM: '', TWILIO_MESSAGING_SERVICE_SID: '' }, async () => {
  const result = await sendSms('+8801712345678', 'hello');
  assertEquals(result.ok, false);
  if (!result.ok) assertStringIncludes(result.error, 'TWILIO_ACCOUNT_SID');
}));

Deno.test('SMTP needs host, login and password but no API key', withEnv({ EMAIL_PROVIDER: 'smtp', EMAIL_API_KEY: '', EMAIL_FROM: 'Daylight <me@gmail.com>', SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'abcd efgh ijkl mnop' }, () => {
  const config = emailConfig();
  assertEquals(config.configured, true);
  assertEquals(config.smtp.port, 465);
  assertEquals(config.smtp.password, 'abcdefghijklmnop');
}));

Deno.test('sends SMTP mail from the login mailbox so SPF and DKIM align', () => {
  const mismatched = smtpSender('Daylight <reminders@example.com>', 'me@gmail.com', '');
  assertEquals(mismatched.sender, { name: 'Daylight', email: 'me@gmail.com' });
  assertEquals(mismatched.replyTo, { name: 'Daylight', email: 'reminders@example.com' });
  const matching = smtpSender('Daylight <Me@gmail.com>', 'me@gmail.com', '');
  assertEquals(matching.sender, { name: 'Daylight', email: 'Me@gmail.com' });
  assertEquals(matching.replyTo, null);
});

Deno.test('adds a List-Unsubscribe header to reminder emails', withEnv({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test', EMAIL_FROM: 'Daylight <reminders@example.com>' }, async () => {
  const fetchStub = stubFetch(() => Response.json({ id: 'email-1' }));
  try {
    await sendEmail({ to: 'person@example.com', subject: 's', html: 'h', text: 't', unsubscribeUrl: 'https://app.example.com/?settings=notifications' });
    assertEquals(JSON.parse(String(fetchStub.calls[0].init.body)).headers, { 'List-Unsubscribe': '<https://app.example.com/?settings=notifications>' });
  } finally { fetchStub.restore(); }
}));

Deno.test('reports each missing SMTP setting', withEnv({ EMAIL_PROVIDER: 'smtp', EMAIL_API_KEY: '', EMAIL_FROM: 'me@gmail.com', SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: '', SMTP_PASSWORD: '' }, () => {
  assertEquals(emailConfig().missing, ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD']);
}));

Deno.test('retries SMTP only when the message cannot have been accepted', () => {
  assertEquals(smtpOutcome({ code: 'EAUTH', responseCode: 535 }).retryable, false);
  assertStringIncludes(smtpOutcome({ code: 'EAUTH', responseCode: 535 }).error, 'App Password');
  assertEquals(smtpOutcome({ code: 'ECONNECTION', message: 'connect ECONNREFUSED' }).retryable, true);
  assertEquals(smtpOutcome({ code: 'EENVELOPE', responseCode: 452, response: '452 try later' }).retryable, true);
  assertEquals(smtpOutcome({ code: 'EMESSAGE', responseCode: 550, response: '550 rejected for person@example.com' }).retryable, false);
  assertStringIncludes(smtpOutcome({ code: 'EMESSAGE', responseCode: 550, response: '550 rejected for person@example.com' }).error, '[email]');
  assertEquals(smtpOutcome({ code: 'ETIMEDOUT' }).retryable, false);
});

Deno.test('refuses a Gmail sender on Brevo instead of reporting a send that will be dropped', () => {
  assertStringIncludes(freeSenderProblem('brevo', 'Daylight <someone@gmail.com>')!, 'EMAIL_PROVIDER=smtp');
  assertEquals(freeSenderProblem('smtp', 'Daylight <someone@gmail.com>'), null);
  assertEquals(freeSenderProblem('brevo', 'Daylight <reminders@example.com>'), null);
});
