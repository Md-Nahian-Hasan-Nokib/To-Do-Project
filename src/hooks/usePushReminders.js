import { useEffect, useState } from 'react';
import { supabase } from '../supabaseClient';
import { vapidKeyBytes } from '../lib/taskUtils';

export const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';

/** Browser push reminders for this device: subscribe, unsubscribe, and explain failures. */
export default function usePushReminders({ onError, onNotice }) {
  const [enabled, setEnabled] = useState(false);
  const [pushError, setPushError] = useState('');

  useEffect(() => {
    // Reflect an existing browser push subscription in the settings switch.
    navigator.serviceWorker?.getRegistration?.('/')
      .then((registration) => registration?.pushManager?.getSubscription())
      .then((subscription) => { if (subscription && VAPID_PUBLIC_KEY) setEnabled(true); })
      .catch(() => {});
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
      const { error: saveError } = await supabase.from('push_subscriptions').upsert({ endpoint: subscription.endpoint, subscription: subscription.toJSON() }, { onConflict: 'endpoint' });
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

  return { enabled, toggle, pushError, clearPushError: () => setPushError('') };
}
