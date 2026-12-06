// Email delivery.
//
//   EMAIL_PROVIDER  resend | brevo | smtp
//   EMAIL_API_KEY   the provider's API key (resend, brevo)
//   EMAIL_FROM      sender, e.g. "Daylight <reminders@your-domain.com>" (must be verified with the provider)
//   EMAIL_REPLY_TO  optional reply-to address
//
// smtp sends through a mailbox you own, e.g. Gmail with an App Password. It needs no domain, which
// matters because Brevo and Resend refuse free sender addresses such as @gmail.com.
// Supabase Edge Functions block outbound ports 25 and 587, so use implicit TLS on port 465.
//   SMTP_HOST       e.g. smtp.gmail.com
//   SMTP_PORT       465 (default)
//   SMTP_USER       the mailbox login, e.g. you@gmail.com (EMAIL_FROM should use the same address)
//   SMTP_PASSWORD   for Gmail, a 16-character App Password, not the account password

// @ts-types="npm:@types/nodemailer@6.4.17"
import nodemailer from 'npm:nodemailer@6.9.16';
import { type DeliveryResult, env, failed, isRetryableStatus, postWithTimeout, readBody, sanitizeError, sent } from './delivery.ts';

// unsubscribeUrl becomes a List-Unsubscribe header. Gmail and Yahoo treat mail without one as more
// likely to be spam, and show their own "Unsubscribe" link so people use it instead of "Report spam".
export type EmailMessage = { to: string; toName?: string; subject: string; html: string; text: string; idempotencyKey?: string; unsubscribeUrl?: string | null };

function extraHeaders(message: EmailMessage): Record<string, string> {
  return message.unsubscribeUrl && /^https:\/\//.test(message.unsubscribeUrl) ? { 'List-Unsubscribe': `<${message.unsubscribeUrl}>` } : {};
}

// A mail server signs (DKIM) and authorises (SPF) only its own mailbox. If EMAIL_FROM names another
// address than SMTP_USER, the message fails DMARC alignment and goes to spam (or Gmail rewrites the
// From). So send from the login address, and keep the configured address as Reply-To.
export function smtpSender(from: string, user: string, replyTo: string) {
  const sender = parseAddress(from)!;
  const login = user.trim();
  const configuredReplyTo = replyTo ? parseAddress(replyTo) : null;
  if (!isValidEmail(login) || sender.email.toLowerCase() === login.toLowerCase()) return { sender, replyTo: configuredReplyTo };
  return { sender: { name: sender.name, email: login }, replyTo: configuredReplyTo || sender };
}

const PROVIDERS = ['resend', 'brevo', 'smtp'] as const;
type Provider = typeof PROVIDERS[number];

export function emailConfig() {
  const provider = env('EMAIL_PROVIDER').toLowerCase() as Provider;
  const apiKey = env('EMAIL_API_KEY');
  const from = env('EMAIL_FROM');
  const smtp = { host: env('SMTP_HOST'), port: Number(env('SMTP_PORT') || 465), user: env('SMTP_USER'), password: env('SMTP_PASSWORD').replace(/\s/g, '') };
  const missing = [
    !PROVIDERS.includes(provider) && 'EMAIL_PROVIDER (resend, brevo or smtp)',
    provider !== 'smtp' && !apiKey && 'EMAIL_API_KEY',
    provider === 'smtp' && !smtp.host && 'SMTP_HOST',
    provider === 'smtp' && !(Number.isInteger(smtp.port) && smtp.port > 0) && 'SMTP_PORT',
    provider === 'smtp' && !smtp.user && 'SMTP_USER',
    provider === 'smtp' && !smtp.password && 'SMTP_PASSWORD',
    !parseAddress(from) && 'EMAIL_FROM',
  ].filter(Boolean) as string[];
  return { provider, apiKey, from, smtp, replyTo: env('EMAIL_REPLY_TO'), missing, configured: missing.length === 0 };
}

// Brevo and Resend accept a send from these domains and then drop it (they cannot authenticate
// them), so the app would report "sent" for an email that never arrives. Refuse up front instead.
const FREE_MAILBOX_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com']);

export function freeSenderProblem(provider: string, from: string): string | null {
  const domain = parseAddress(from)?.email.split('@')[1]?.toLowerCase();
  if (provider === 'smtp' || !domain || !FREE_MAILBOX_DOMAINS.has(domain)) return null;
  return `${provider === 'brevo' ? 'Brevo' : 'Resend'} can’t send from a free address like @${domain}. Set EMAIL_PROVIDER=smtp to send through that mailbox, or use an address on your own domain.`;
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
  const freeSender = freeSenderProblem(config.provider, config.from);
  if (freeSender) return failed(freeSender);
  if (config.provider === 'smtp') return sendWithSmtp(config, message);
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
      ...(message.unsubscribeUrl ? { headers: extraHeaders(message) } : {}),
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
      ...(message.unsubscribeUrl ? { headers: extraHeaders(message) } : {}),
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

type SmtpError = { code?: string; responseCode?: number; response?: string; command?: string; message?: string };

// SMTP has no idempotency key. Only failures where the message cannot have been accepted are
// retried: the server could not be reached, or it answered with a temporary 4xx code before
// accepting the message. A dropped connection or timeout mid-send is not retried, to avoid duplicates.
export function smtpOutcome(error: SmtpError): { error: string; retryable: boolean } {
  const code = error.code || '';
  const status = error.responseCode;
  if (code === 'EAUTH') return { error: `The mail server refused the login (${status || code}). For Gmail, use an App Password and check SMTP_USER.`, retryable: false };
  const detail = sanitizeError(error.response || error.message || code || 'unknown error').slice(0, 300);
  if (code === 'ECONNECTION' || code === 'EDNS') return { error: `Could not connect to the mail server: ${detail}`, retryable: true };
  if (status && status >= 400 && status < 500) return { error: `The mail server deferred the email (${status}): ${detail}`, retryable: true };
  if (status && status >= 500) return { error: `The mail server rejected the email (${status}): ${detail}`, retryable: false };
  return { error: `Sending stopped part way (${code || 'unknown'}): ${detail}. Not retried, to avoid a duplicate email.`, retryable: false };
}

async function sendWithSmtp(config: Config, message: EmailMessage): Promise<DeliveryResult> {
  const { sender, replyTo } = smtpSender(config.from, config.smtp.user, config.replyTo);
  const transport = nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465,
    auth: { user: config.smtp.user, pass: config.smtp.password },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  try {
    const info = await transport.sendMail({
      from: sender.name ? { name: sender.name, address: sender.email } : sender.email,
      to: message.toName ? { name: message.toName.slice(0, 70), address: message.to } : message.to,
      subject: message.subject, html: message.html, text: message.text,
      ...(replyTo ? { replyTo: replyTo.email } : {}),
      headers: extraHeaders(message),
    });
    if (info.rejected?.length) return failed('The mail server rejected the recipient address.');
    return sent(typeof info.messageId === 'string' ? info.messageId : null);
  } catch (error) {
    const outcome = smtpOutcome(error as SmtpError);
    return failed(outcome.error, outcome.retryable);
  } finally {
    transport.close();
  }
}
