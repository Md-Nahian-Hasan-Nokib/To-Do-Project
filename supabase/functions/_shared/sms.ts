// SMS delivery.
//
//   SMS_PROVIDER = alpha_sms   Alpha SMS / sms.net.bd: Bangladeshi gateway with local operator routes.
//                               Bangladeshi mobile numbers only.
//     SMS_API_KEY              API key from the Alpha SMS panel
//     SMS_SENDER_ID            optional approved sender ID (masking); the gateway default is used otherwise
//
//   SMS_PROVIDER = twilio      Twilio: international numbers.
//     TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
//     TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID

import { type DeliveryResult, env, failed, isRetryableStatus, postWithTimeout, readBody, sent } from './delivery.ts';
import { isBangladeshMobile } from './phone.ts';

const PROVIDERS = ['alpha_sms', 'twilio'] as const;
type Provider = typeof PROVIDERS[number];

export function smsConfig() {
  const provider = env('SMS_PROVIDER').toLowerCase() as Provider;
  const missing: string[] = [];
  if (!PROVIDERS.includes(provider)) missing.push('SMS_PROVIDER (alpha_sms or twilio)');
  if (provider === 'alpha_sms' && !env('SMS_API_KEY')) missing.push('SMS_API_KEY');
  if (provider === 'twilio') {
    if (!env('TWILIO_ACCOUNT_SID')) missing.push('TWILIO_ACCOUNT_SID');
    if (!env('TWILIO_AUTH_TOKEN')) missing.push('TWILIO_AUTH_TOKEN');
    if (!env('TWILIO_FROM') && !env('TWILIO_MESSAGING_SERVICE_SID')) missing.push('TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID');
  }
  return { provider, missing, configured: missing.length === 0 };
}

/** Whether the configured gateway can deliver to this number. Returns an explanation when it cannot. */
export function smsUnsupportedReason(e164: string): string | null {
  const { provider } = smsConfig();
  if (provider === 'alpha_sms' && !isBangladeshMobile(e164)) return 'This SMS gateway only delivers to Bangladeshi mobile numbers (+8801XXXXXXXXX).';
  return null;
}

export async function sendSms(to: string, body: string): Promise<DeliveryResult> {
  const config = smsConfig();
  if (!config.configured) return failed(`SMS delivery is not configured on the server (missing ${config.missing.join(', ')}).`);
  const unsupported = smsUnsupportedReason(to);
  if (unsupported) return failed(unsupported);
  return config.provider === 'alpha_sms' ? sendWithAlphaSms(to, body) : sendWithTwilio(to, body);
}

// Alpha SMS error codes that can clear up on their own: 409 unknown server error, 417 insufficient balance.
const ALPHA_RETRYABLE = new Set([409, 417]);
const ALPHA_ERRORS: Record<number, string> = {
  400: 'missing or invalid parameter', 403: 'no permission', 405: 'authorization required (check SMS_API_KEY)', 409: 'unknown gateway error',
  410: 'account expired', 411: 'reseller account expired or suspended', 413: 'invalid sender ID', 414: 'message is empty',
  415: 'message is too long', 416: 'no valid number found', 417: 'insufficient SMS balance', 420: 'content blocked',
};

async function sendWithAlphaSms(to: string, body: string): Promise<DeliveryResult> {
  const form = new URLSearchParams({ api_key: env('SMS_API_KEY'), msg: body, to: to.replace(/^\+/, '') });
  if (env('SMS_SENDER_ID')) form.set('sender_id', env('SMS_SENDER_ID'));
  const result = await postWithTimeout('https://api.sms.net.bd/sendsms', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form,
  });
  if (result.kind === 'timeout') return failed('The SMS gateway did not answer within 10 seconds. Not retried, to avoid a duplicate SMS.');
  if (result.kind === 'network') return failed(`Could not reach the SMS gateway: ${result.error}`, true);
  const { json, text } = await readBody(result.response);
  if (!result.response.ok) return failed(`SMS gateway error (HTTP ${result.response.status}): ${text}`, isRetryableStatus(result.response.status));
  const code = Number(json?.error);
  if (json && code === 0) {
    const data = json.data as Record<string, unknown> | undefined;
    return sent(data?.request_id != null ? String(data.request_id) : null);
  }
  if (!json || Number.isNaN(code)) return failed(`Unexpected SMS gateway response: ${text}`);
  const detail = ALPHA_ERRORS[code] || (typeof json.msg === 'string' ? json.msg : 'unknown error');
  return failed(`SMS gateway rejected the message (error ${code}: ${detail}).`, ALPHA_RETRYABLE.has(code));
}

// Twilio error codes for permanent problems with the recipient or account.
const TWILIO_PERMANENT = new Set([21211, 21408, 21610, 21612, 21614, 21606, 20003]);

async function sendWithTwilio(to: string, body: string): Promise<DeliveryResult> {
  const sid = env('TWILIO_ACCOUNT_SID');
  const form = new URLSearchParams({ To: to, Body: body });
  if (env('TWILIO_MESSAGING_SERVICE_SID')) form.set('MessagingServiceSid', env('TWILIO_MESSAGING_SERVICE_SID'));
  else form.set('From', env('TWILIO_FROM'));
  const result = await postWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    headers: { Authorization: `Basic ${btoa(`${sid}:${env('TWILIO_AUTH_TOKEN')}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  if (result.kind === 'timeout') return failed('Twilio did not answer within 10 seconds. Not retried, to avoid a duplicate SMS.');
  if (result.kind === 'network') return failed(`Could not reach Twilio: ${result.error}`, true);
  const { json, text } = await readBody(result.response);
  if (result.response.ok && typeof json?.sid === 'string') return sent(json.sid);
  const code = Number(json?.code);
  const detail = typeof json?.message === 'string' ? json.message : text;
  const retryable = !TWILIO_PERMANENT.has(code) && isRetryableStatus(result.response.status);
  return failed(`Twilio rejected the message (HTTP ${result.response.status}${code ? `, code ${code}` : ''}): ${detail}`, retryable);
}
