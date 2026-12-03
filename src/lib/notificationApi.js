import { supabase } from '../supabaseClient';

/** Calls the notification-contact Edge Function and returns { data } or { error: user-facing message }. */
export async function callNotificationContact(action, payload = {}) {
  try {
    const { data, error } = await supabase.functions.invoke('notification-contact', { body: { action, ...payload } });
    if (!error) return { data };
    let message = '';
    try { message = (await error.context?.json())?.error || ''; } catch { /* Not a JSON error body. */ }
    if (!message && /FunctionsFetchError|Failed to send|fetch/i.test(`${error.name} ${error.message}`)) message = 'Couldn’t reach the notification service. Check that the notification-contact Edge Function is deployed.';
    return { error: message || 'The request didn’t go through. Try again.' };
  } catch {
    return { error: 'Couldn’t reach the notification service. Check your connection, then try again.' };
  }
}
