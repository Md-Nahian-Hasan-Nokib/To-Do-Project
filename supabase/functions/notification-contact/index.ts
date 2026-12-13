// Signed-in users call this through supabase.functions.invoke('notification-contact').
// The caller is identified from their access token; nothing in the request body can choose
// another user or an unverified destination.
//
//   { action: 'status' }                       which channels the server can deliver
//   { action: 'send-code', phone }            text a 6-digit code to a phone number
//   { action: 'confirm-code', code }          verify it; the number becomes the SMS destination
//   { action: 'send-test', channel }          send a test to the user's own verified email or phone

import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';
import { env, maskPhone, safeEqual, sanitizeError } from '../_shared/delivery.ts';
import { emailConfig, isValidEmail, sendEmail } from '../_shared/email.ts';
import { appLinks, testEmail, testSms, verificationSms } from '../_shared/messages.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { sendSms, smsConfig, smsUnsupportedReason } from '../_shared/sms.ts';

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_AFTER_MS = 60 * 1000;
const MAX_CODES_PER_DAY = 5;
const MAX_CODE_ATTEMPTS = 5;
const TEST_INTERVAL_MS = 60 * 1000;

const corsHeaders = {
  'Access-Control-Allow-Origin': env('APP_ORIGIN') || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const problem = (message: string, status = 400) => json({ error: message }, status);

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return problem('Method not allowed', 405);

  const supabase = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth, error: authError } = token ? await supabase.auth.getUser(token) : { data: { user: null }, error: null };
  if (authError || !auth.user) return problem('Sign in again to change notification settings.', 401);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return problem('Invalid request body.'); }

  try {
    switch (body.action) {
      case 'status': return status();
      case 'send-code': return await sendCode(supabase, auth.user, body.phone);
      case 'confirm-code': return await confirmCode(supabase, auth.user, body.code);
      case 'send-test': return await sendTest(supabase, auth.user, body.channel);
      default: return problem('Unknown action.');
    }
  } catch (error) {
    // Database errors from supabase-js are plain objects with code/message, not Error instances.
    const detail = error as { code?: string; message?: string };
    const code = typeof detail?.code === 'string' ? detail.code : 'unknown';
    const message = sanitizeError(detail?.message || String(error));
    console.error(JSON.stringify({ event: 'notification_contact.error', action: body.action, code, error: message }));
    const hint = code === '42501' ? ' The server role lacks table permissions: run the latest supabase/schema.sql.'
      : code === 'PGRST205' || code === '42P01' ? ' A table is missing: run the latest supabase/schema.sql.' : '';
    return problem(`The server couldn’t complete this (error ${code}).${hint}`, 500);
  }
});

function status() {
  const sms = smsConfig();
  const email = emailConfig();
  if (!email.configured) console.warn(JSON.stringify({ event: 'notification_contact.email_unconfigured', missing: email.missing }));
  if (!sms.configured) console.warn(JSON.stringify({ event: 'notification_contact.sms_unconfigured', missing: sms.missing }));
  return json({ email: { configured: email.configured }, sms: { configured: sms.configured, bangladeshOnly: sms.provider === 'alpha_sms' } });
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  // Rejection sampling avoids modulo bias.
  const buffer = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  do crypto.getRandomValues(buffer); while (buffer[0] >= limit);
  return String(buffer[0] % 1_000_000).padStart(6, '0');
}

async function sendCode(supabase: SupabaseClient, user: User, rawPhone: unknown) {
  if (!smsConfig().configured) return problem('SMS isn’t set up on this server yet, so phone numbers can’t be verified.', 503);
  const phone = normalizePhone(rawPhone);
  if (!phone) return problem('Enter a valid mobile number, for example 01712345678 or +8801712345678.');
  const unsupported = smsUnsupportedReason(phone);
  if (unsupported) return problem(unsupported);

  const now = Date.now();
  const { data: existing, error: readError } = await supabase.from('phone_verifications').select('sent_count,window_started_at,last_sent_at').eq('user_id', user.id).maybeSingle();
  if (readError) throw readError;
  let sentCount = 1;
  let windowStartedAt = new Date(now).toISOString();
  if (existing) {
    if (now - new Date(existing.last_sent_at).getTime() < RESEND_AFTER_MS) return problem('Wait a minute before requesting another code.', 429);
    const windowOpen = now - new Date(existing.window_started_at).getTime() < 86400000;
    if (windowOpen && existing.sent_count >= MAX_CODES_PER_DAY) return problem('Too many codes requested today. Try again tomorrow.', 429);
    if (windowOpen) { sentCount = existing.sent_count + 1; windowStartedAt = existing.window_started_at; }
  }

  const code = randomCode();
  const salt = crypto.randomUUID();
  const { error: saveError } = await supabase.from('phone_verifications').upsert({
    user_id: user.id, phone_e164: phone, code_salt: salt, code_hash: await sha256(`${salt}:${user.id}:${phone}:${code}`),
    expires_at: new Date(now + CODE_TTL_MS).toISOString(), attempts: 0, sent_count: sentCount, window_started_at: windowStartedAt, last_sent_at: new Date(now).toISOString(),
  }, { onConflict: 'user_id' });
  if (saveError) throw saveError;

  const result = await sendSms(phone, verificationSms(code));
  if (!result.ok) {
    console.error(JSON.stringify({ event: 'notification_contact.code_send_failed', error: result.error }));
    return problem('The verification code couldn’t be sent. Check the number, then try again in a minute.', 502);
  }
  return json({ sent: true, phone: maskPhone(phone) });
}

async function confirmCode(supabase: SupabaseClient, user: User, rawCode: unknown) {
  const code = typeof rawCode === 'string' ? rawCode.replace(/\s/g, '') : '';
  if (!/^\d{6}$/.test(code)) return problem('Enter the 6-digit code from the text message.');
  // Count this try before checking the code, in one statement, so guesses sent at the same moment
  // can't all get through on the same count.
  const { data: claimed, error: claimError } = await supabase.rpc('claim_phone_code_attempt', { p_user: user.id, p_max_attempts: MAX_CODE_ATTEMPTS });
  if (claimError) throw claimError;
  const pending = Array.isArray(claimed) ? claimed[0] : claimed;
  if (!pending) {
    const { data: existing, error: readError } = await supabase.from('phone_verifications').select('expires_at').eq('user_id', user.id).maybeSingle();
    if (readError) throw readError;
    if (!existing || new Date(existing.expires_at).getTime() <= Date.now()) return problem('That code has expired. Request a new one.');
    return problem('Too many incorrect attempts. Request a new code.', 429);
  }

  const matches = safeEqual(await sha256(`${pending.code_salt}:${user.id}:${pending.phone_e164}:${code}`), pending.code_hash);
  if (!matches) return problem(`That code isn’t right. ${Math.max(0, MAX_CODE_ATTEMPTS - pending.attempts)} attempts left.`);

  const { data: settings, error: saveError } = await supabase.from('notification_settings').upsert({
    user_id: user.id, phone_e164: pending.phone_e164, phone_verified_at: new Date().toISOString(), sms_enabled: true,
  }, { onConflict: 'user_id' }).select('*').single();
  if (saveError) throw saveError;
  await supabase.from('phone_verifications').delete().eq('user_id', user.id);
  return json({ verified: true, settings });
}

async function sendTest(supabase: SupabaseClient, user: User, channel: unknown) {
  if (channel !== 'email' && channel !== 'sms') return problem('Choose email or sms.');
  const { data: settings, error: readError } = await supabase.from('notification_settings').select('phone_e164,phone_verified_at,last_test_sent_at').eq('user_id', user.id).maybeSingle();
  if (readError) throw readError;
  if (channel === 'email' && (!user.email || !user.email_confirmed_at || !isValidEmail(user.email))) return problem('Confirm your account email address first.');
  if (channel === 'sms' && (!settings?.phone_e164 || !settings.phone_verified_at)) return problem('Verify a phone number first.');

  // Claim the test slot with a compare-and-set on the previous value, so repeated clicks cannot
  // send a burst of messages: only one request can move last_test_sent_at from the value it read.
  const nowIso = new Date().toISOString();
  if (settings) {
    const previous = settings.last_test_sent_at as string | null;
    const waitMs = previous ? TEST_INTERVAL_MS - (Date.now() - new Date(previous).getTime()) : 0;
    if (waitMs > 0) return json({ error: 'Wait a minute before sending another test.', retryAfter: Math.ceil(waitMs / 1000) }, 429);
    const update = supabase.from('notification_settings').update({ last_test_sent_at: nowIso }).eq('user_id', user.id);
    const { data: claimed, error } = await (previous ? update.eq('last_test_sent_at', previous) : update.is('last_test_sent_at', null)).select('user_id');
    if (error) throw error;
    if (!claimed?.length) return json({ error: 'Wait a minute before sending another test.', retryAfter: 60 }, 429);
  } else {
    const { error } = await supabase.from('notification_settings').insert({ user_id: user.id, last_test_sent_at: nowIso });
    if (error) throw error;
  }

  const { settingsUrl } = appLinks();
  const name = (user.user_metadata?.full_name as string) || (user.user_metadata?.name as string) || user.email!.split('@')[0];
  const result = channel === 'email'
    ? await sendEmail({ to: user.email!, ...testEmail(name, settingsUrl) })
    : await sendSms(settings!.phone_e164!, testSms());
  if (!result.ok) {
    console.error(JSON.stringify({ event: 'notification_contact.test_failed', channel, error: result.error }));
    return json({ sent: false, error: result.error }, 502);
  }
  return json({ sent: true });
}
