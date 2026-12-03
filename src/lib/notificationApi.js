import { supabase } from '../supabaseClient';

/**
 * Calls the notification-contact Edge Function.
 * Returns { data } on success, or { error: user-facing message, status, retryAfter } on failure.
 */
export async function callNotificationContact(action, payload = {}) {
  try {
    const { data, error } = await supabase.functions.invoke('notification-contact', { body: { action, ...payload } });
    if (!error) return { data };
    let body = null;
    try { body = await error.context?.json(); } catch { /* Not a JSON error body. */ }
    const status = error.context?.status;
    let message = body?.error || '';
    if (!message && /FunctionsFetchError|Failed to send|fetch/i.test(`${error.name} ${error.message}`)) message = 'Couldn’t reach the reminder service. Check your connection, then try again.';
    return { error: message || 'The request didn’t go through. Try again.', status, retryAfter: Number(body?.retryAfter) || undefined };
  } catch {
    return { error: 'Couldn’t reach the reminder service. Check your connection, then try again.' };
  }
}
