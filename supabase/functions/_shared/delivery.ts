// Shared delivery primitives for the email and SMS providers.

export type DeliveryResult =
  | { ok: true; providerMessageId: string | null }
  | { ok: false; retryable: boolean; error: string };

export const sent = (providerMessageId: string | null = null): DeliveryResult => ({ ok: true, providerMessageId });
export const failed = (error: string, retryable = false): DeliveryResult => ({ ok: false, retryable, error: sanitizeError(error) });

export const env = (name: string) => (Deno.env.get(name) || '').trim();

/**
 * fetch with a timeout. A timeout is reported separately from a connection failure because
 * the request may already have reached the provider: only idempotent providers should retry it.
 */
export async function postWithTimeout(url: string, init: RequestInit, timeoutMs = 10000): Promise<
  { kind: 'response'; response: Response } | { kind: 'timeout' } | { kind: 'network'; error: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, method: init.method || 'POST', signal: controller.signal });
    return { kind: 'response', response };
  } catch (error) {
    if (controller.signal.aborted) return { kind: 'timeout' };
    return { kind: 'network', error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

/** Classify an HTTP status from a provider: rate limits and server errors are worth retrying. */
export const isRetryableStatus = (status: number) => status === 408 || status === 429 || status >= 500;

export async function readBody(response: Response): Promise<{ json: Record<string, unknown> | null; text: string }> {
  const text = await response.text().catch(() => '');
  try { return { json: JSON.parse(text), text }; } catch { return { json: null, text }; }
}

/** Remove addresses, phone numbers and long tokens from provider errors before they are stored or logged. */
export function sanitizeError(message: string): string {
  return String(message || 'Unknown error')
    .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[email]')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '[number]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '[email]';
  const visible = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${visible}${'•'.repeat(Math.max(1, Math.min(6, local.length - visible.length)))}@${domain}`;
}

export function maskPhone(phone: string): string {
  if (phone.length <= 7) return '•••';
  return `${phone.slice(0, 4)}${'•'.repeat(phone.length - 7)}${phone.slice(-3)}`;
}

/** Constant-time string comparison for shared secrets. */
export function safeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0;
}
