// Email delivery over HTTPS APIs. Supabase Edge Functions cannot reliably open outbound SMTP
// connections, so a transactional email API is used instead.
//
//   EMAIL_PROVIDER  resend | brevo
//   EMAIL_API_KEY   the provider's API key
//   EMAIL_FROM      sender, e.g. "Daylight <reminders@your-domain.com>" (must be verified with the provider)
//   EMAIL_REPLY_TO  optional reply-to address

import { type DeliveryResult, env, failed, isRetryableStatus, postWithTimeout, readBody, sent } from './delivery.ts';

export type EmailMessage = { to: string; toName?: string; subject: string; html: string; text: string; idempotencyKey?: string };

const PROVIDERS = ['resend', 'brevo'] as const;
type Provider = typeof PROVIDERS[number];

export function emailConfig() {
  const provider = env('EMAIL_PROVIDER').toLowerCase() as Provider;
  const apiKey = env('EMAIL_API_KEY');
  const from = env('EMAIL_FROM');
  const missing = [!PROVIDERS.includes(provider) && 'EMAIL_PROVIDER (resend or brevo)', !apiKey && 'EMAIL_API_KEY', !parseAddress(from) && 'EMAIL_FROM'].filter(Boolean) as string[];
  return { provider, apiKey, from, replyTo: env('EMAIL_REPLY_TO'), missing, configured: missing.length === 0 };
}

export const isValidEmail = (value: string) => value.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(value);

function parseAddress(value: string): { name: string; email: string } | null {
  const match = value.match(/^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/) || value.match(/^\s*()([^<>\s]+@[^<>\s]+)\s*$/);
  if (!match || !isValidEmail(match[2])) return null;
  return { name: (match[1] || '').trim(), email: match[2] };
}

export async function sendEmail(message: EmailMessage): Promise<DeliveryResult> {
  const config = emailConfig();
  if (!config.configured) return failed(`Email delivery is not configured on the server (missing ${config.missing.join(', ')}).`);
  if (!isValidEmail(message.to)) return failed('The account email address is not valid.');
  return config.provider === 'resend' ? sendWithResend(config, message) : sendWithBrevo(config, message);
}

type Config = ReturnType<typeof emailConfig>;

async function sendWithResend(config: Config, message: EmailMessage): Promise<DeliveryResult> {
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' };
  // Resend de-duplicates requests with the same key for 24 hours, so retries cannot double-send.
  if (message.idempotencyKey) headers['Idempotency-Key'] = message.idempotencyKey;
  const result = await postWithTimeout('https://api.resend.com/emails', {
    headers,
    body: JSON.stringify({
      from: config.from, to: [message.to], subject: message.subject, html: message.html, text: message.text,
      ...(config.replyTo ? { reply_to: config.replyTo } : {}),
    }),
  });
  if (result.kind === 'timeout') return failed('Resend did not answer within 10 seconds.', Boolean(message.idempotencyKey));
  if (result.kind === 'network') return failed(`Could not reach Resend: ${result.error}`, true);
  const { json, text } = await readBody(result.response);
  if (result.response.ok && typeof json?.id === 'string') return sent(json.id);
  const detail = typeof json?.message === 'string' ? json.message : text;
  return failed(`Resend rejected the email (HTTP ${result.response.status}): ${detail}`, isRetryableStatus(result.response.status));
}

async function sendWithBrevo(config: Config, message: EmailMessage): Promise<DeliveryResult> {
  const sender = parseAddress(config.from)!;
  const replyTo = config.replyTo ? parseAddress(config.replyTo) : null;
  const result = await postWithTimeout('https://api.brevo.com/v3/smtp/email', {
    headers: { 'api-key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: sender.email, ...(sender.name ? { name: sender.name } : {}) },
      to: [{ email: message.to, ...(message.toName ? { name: message.toName.slice(0, 70) } : {}) }],
      subject: message.subject, htmlContent: message.html, textContent: message.text,
      ...(replyTo ? { replyTo: { email: replyTo.email } } : {}),
    }),
  });
  // Brevo has no idempotency key, so a timed-out request is not retried: it may have been sent.
  if (result.kind === 'timeout') return failed('Brevo did not answer within 10 seconds. Not retried, to avoid a duplicate email.');
  if (result.kind === 'network') return failed(`Could not reach Brevo: ${result.error}`, true);
  const { json, text } = await readBody(result.response);
  if (result.response.ok) return sent(typeof json?.messageId === 'string' ? json.messageId : null);
  const detail = typeof json?.message === 'string' ? json.message : text;
  return failed(`Brevo rejected the email (HTTP ${result.response.status}): ${detail}`, isRetryableStatus(result.response.status));
}
