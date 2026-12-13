import { useEffect, useState } from 'react';
import { supabase } from '../supabaseClient';
import { vapidKeyBytes } from '../lib/taskUtils';

export const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';

/**
 * Saves this browser's subscription for the signed-in person, taking it over from whoever used the
 * browser before. Older databases without save_push_subscription() use a plain upsert.
 */
async function saveSubscription(subscription) {
  const { error } = await supabase.rpc('save_push_subscription', { p_endpoint: subscription.endpoint, p_subscription: subscription.toJSON() });
  if (!error || !/PGRST202|42883|save_push_subscription/i.test(`${error.code || ''} ${error.message || ''}`)) return error;
  return (await supabase.from('push_subscriptions').upsert({ endpoint: subscription.endpoint, subscription: subscription.toJSON() }, { onConflict: 'endpoint' })).error;
}

/** Browser push reminders for this device: subscribe, unsubscribe, and explain failures. */
export default function usePushReminders({ onError, onNotice }) {
  const [enabled, setEnabled] = useState(false);
  const [pushError, setPushError] = useState('');

  useEffect(() => {
    // Reflect this browser's push subscription in the settings switch. One that isn't yours was left
    // by someone who used this browser before without signing out, so it's dropped: their
    // reminders must not show up for you.
    let active = true;
    (async () => {
      const registration = await navigator.serviceWorker?.getRegistration?.('/');
      const subscription = await registration?.pushManager?.getSubscription();
      if (!subscription || !VAPID_PUBLIC_KEY) return;
      const { data, error } = await supabase.from('push_subscriptions').select('endpoint').eq('endpoint', subscription.endpoint).maybeSingle();
      if (!active) return;
      if (error || data) setEnabled(true); // When it can't be checked (offline), trust the browser.
      else await subscription.unsubscribe();
    })().catch(() => {});
    return () => { active = false; };
  }, []);

  const report = (message) => { onError(message); setPushError(message); };

  const toggle = async () => {
    setPushError('');
    if (enabled) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
      }
      setEnabled(false);
      onNotice('Reminders turned off.');
      return;
    }
    if (!VAPID_PUBLIC_KEY || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      report('Push reminders need VITE_VAPID_PUBLIC_KEY in .env.local and a browser that supports push notifications.');
      return;
    }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') {
      report('Notifications are blocked. Allow them in your browser’s site settings to turn on reminders.');
      return;
    }
    let stage = 'browser permission';
    try {
      const registration = await navigator.serviceWorker.ready;
      stage = 'browser push subscription';
      const applicationServerKey = vapidKeyBytes(VAPID_PUBLIC_KEY);
      let subscription = await registration.pushManager.getSubscription();
      const existingKey = subscription?.options?.applicationServerKey;
      const keyMatches = existingKey && new Uint8Array(existingKey).every((byte, index) => byte === applicationServerKey[index]) && existingKey.byteLength === applicationServerKey.length;
      if (subscription && !keyMatches) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      stage = 'saving the subscription in Supabase';
      const saveError = await saveSubscription(subscription);
      if (saveError) throw saveError;
      onError(''); setPushError('');
      setEnabled(true);
      onNotice('Reminders on. You’ll get a notification when a task is due.');
    } catch (failure) {
      const detail = `${failure?.name || ''} ${failure?.message || ''}`;
      if (/NotAllowedError/i.test(detail)) report('Your browser blocked push notifications. Allow notifications for this site in browser settings, then retry.');
      else if (/InvalidAccessError|applicationServerKey|VAPID/i.test(detail)) report('The VAPID public key was rejected. Check VITE_VAPID_PUBLIC_KEY in .env.local, then restart Vite.');
      else if (/42P01|PGRST205|push_subscriptions|permission denied|42501/i.test(detail)) report('Supabase couldn’t save your push subscription. Run the latest supabase/schema.sql in the Supabase SQL Editor, then retry.');
      else if (failure?.name === 'AbortError' && stage === 'browser push subscription') report('Your browser’s push service stopped the subscription before Supabase was contacted. Open Daylight in a regular Chrome or Edge tab (not an IDE preview or private window), allow notifications, and retry.');
      else if (failure?.name === 'AbortError') report(`The browser stopped while ${stage}. Check your connection, then retry.`);
      else report(`Push setup failed while ${stage} (${failure?.name || 'unknown error'}). Check the latest Supabase schema, then retry.`);
    }
  };

  /** On sign-out: this browser stops getting your reminders, before the next person signs in. */
  const release = async () => {
    try {
      const registration = await navigator.serviceWorker?.getRegistration?.('/');
      const subscription = await registration?.pushManager?.getSubscription();
      if (!subscription) return;
      await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
      await subscription.unsubscribe();
    } catch { /* Signing out goes ahead; the next sign-in drops a subscription that isn't theirs. */ }
  };

  return { enabled, toggle, release, pushError, clearPushError: () => setPushError('') };
}
