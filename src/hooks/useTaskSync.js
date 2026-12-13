import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { taskColumns } from '../lib/tasksApi';
import { isNetworkFailure, isRetryableFailure, readQueuedChanges, taskQueueKey } from '../lib/taskUtils';

/**
 * Row-level security turns an update you aren't allowed to make into one that changes nothing,
 * without an error. Asking for the changed rows back shows it: none means the change didn't happen.
 */
export const NOT_CHANGED = { code: 'DAYLIGHT_NOT_CHANGED', message: 'This task was deleted, or you can no longer change it.' };
const refusedWhenNothingChanged = (result) => (!result.error && Array.isArray(result.data) && result.data.length === 0 ? { ...result, error: NOT_CHANGED } : result);

/** Send one queued or immediate change to Supabase. `returning` asks for the saved row back. */
export function runTaskOperation(operation, { returning = false } = {}) {
  const tasks = supabase.from('tasks');
  if (operation.type === 'insert') return returning ? tasks.insert(operation.row).select(taskColumns()).single() : tasks.insert(operation.row);
  if (operation.type === 'update') return tasks.update(operation.changes).eq('id', operation.id).select('id').then(refusedWhenNothingChanged);
  if (operation.type === 'delete') return tasks.delete().eq('id', operation.id);
  return Promise.resolve({ error: null });
}

const describe = (error) => [error?.code, error?.message].filter(Boolean).join(': ') || 'unknown error';

/**
 * Online/offline state and the browser-local queue of task changes.
 *
 * `persist(operation)` saves a change now, or queues it when the browser is offline or the request
 * fails for network reasons. `flush()` replays the queue in order. A change the server rejects for
 * good (for example, a task in a space you were removed from) is dropped and reported instead of
 * blocking every later change, which is what used to happen.
 */
export default function useTaskSync(userId, { onFlushed, onError }) {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(() => readQueuedChanges(userId).length);
  const callbacks = useRef({ onFlushed, onError });
  useEffect(() => { callbacks.current = { onFlushed, onError }; });
  const flushing = useRef(false);

  const writeQueue = useCallback((queue) => {
    try { window.localStorage.setItem(taskQueueKey(userId), JSON.stringify(queue)); } catch { return false; }
    setPendingSyncCount(queue.length);
    return true;
  }, [userId]);

  const enqueue = useCallback((...operations) => {
    const queue = readQueuedChanges(userId);
    const queuedAt = new Date().toISOString();
    operations.forEach((operation) => queue.push({ ...operation, queued_at: queuedAt }));
    if (writeQueue(queue)) return true;
    callbacks.current.onError?.('This browser couldn’t save the offline change. Free up browser storage, then retry.');
    return false;
  }, [userId, writeQueue]);

  /** Returns { error, queued, data }. A queued change has no error. */
  const persist = useCallback(async (operation, options) => {
    const queueIt = () => (enqueue(operation) ? { error: null, queued: true } : { error: { message: 'The change couldn’t be stored on this device.' }, queued: false });
    if (!navigator.onLine) return queueIt();
    let result;
    try { result = await runTaskOperation(operation, options); }
    catch (thrown) { result = { error: thrown }; }
    if (result.error && isNetworkFailure(result.error)) return queueIt();
    return { error: result.error || null, queued: false, data: result.data };
  }, [enqueue]);

  const flush = useCallback(async () => {
    if (!navigator.onLine || flushing.current) return;
    const queue = readQueuedChanges(userId);
    if (!queue.length) { setPendingSyncCount(0); return; }
    flushing.current = true;
    const remaining = [];
    const dropped = [];
    let blocked = false;
    try {
      for (const operation of queue) {
        if (blocked) { remaining.push(operation); continue; }
        let result;
        try { result = await runTaskOperation(operation); }
        catch (thrown) { result = { error: thrown }; }
        if (!result.error || (operation.type === 'insert' && result.error.code === '23505')) continue;
        if (isRetryableFailure(result)) { blocked = true; remaining.push(operation); }
        else dropped.push(result.error);
      }
    } finally { flushing.current = false; }
    writeQueue(remaining);
    const { onError: reportError, onFlushed: flushed } = callbacks.current;
    if (dropped.length) {
      reportError?.(`${dropped.length} offline ${dropped.length === 1 ? 'change was' : 'changes were'} rejected by the server and discarded (${describe(dropped[0])}). Your list now shows what’s saved.`);
    } else if (remaining.length) {
      reportError?.('Some offline changes are still waiting to sync. Check your connection, then retry.');
    }
    if (!remaining.length) await flushed?.({ hadErrors: dropped.length > 0 });
  }, [userId, writeQueue]);

  useEffect(() => {
    const onOffline = () => setIsOnline(false);
    const onOnline = () => { setIsOnline(true); void flush(); };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    const timer = navigator.onLine ? window.setTimeout(() => { void flush(); }, 0) : null;
    return () => { window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); if (timer) window.clearTimeout(timer); };
  }, [flush]);

  return { isOnline, pendingSyncCount, enqueue, persist, flush };
}
