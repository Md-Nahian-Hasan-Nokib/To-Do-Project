import { useCallback, useEffect, useRef } from 'react';

export const UNDO_WINDOW_MS = 6000;

/**
 * Deletes that can be undone for a few seconds.
 *
 * `schedule(tasks)` hides the tasks right away and deletes them on the server once the undo window
 * closes. `undo(batchId)` cancels that. If the page is closed or the user signs out inside the window,
 * the deletes go into the offline queue (so they still happen) and are also sent straight away.
 * `isHidden(id)` lets server refreshes skip tasks that are waiting to be deleted.
 */
export default function useUndoableDelete({ commit, enqueue }) {
  const batches = useRef(new Map());
  const hidden = useRef(new Set());
  const handlers = useRef({ commit, enqueue });
  useEffect(() => { handlers.current = { commit, enqueue }; });

  const release = useCallback((batch) => { batch.tasks.forEach((task) => hidden.current.delete(task.id)); }, []);

  const finish = useCallback(async (batchId) => {
    const batch = batches.current.get(batchId);
    if (!batch) return;
    batches.current.delete(batchId);
    window.clearTimeout(batch.timer);
    try { await handlers.current.commit(batch.tasks); }
    finally { release(batch); }
  }, [release]);

  const schedule = useCallback((tasks) => {
    const batchId = crypto.randomUUID();
    tasks.forEach((task) => hidden.current.add(task.id));
    const timer = window.setTimeout(() => { void finish(batchId); }, UNDO_WINDOW_MS);
    batches.current.set(batchId, { tasks, timer });
    return batchId;
  }, [finish]);

  /** Returns the tasks to restore, or null when the window has already closed. */
  const undo = useCallback((batchId) => {
    const batch = batches.current.get(batchId);
    if (!batch) return null;
    batches.current.delete(batchId);
    window.clearTimeout(batch.timer);
    release(batch);
    return batch.tasks;
  }, [release]);

  const isHidden = useCallback((id) => hidden.current.has(id), []);

  useEffect(() => {
    const flushAll = () => {
      if (!batches.current.size) return;
      const pending = [...batches.current.values()];
      batches.current.clear();
      pending.forEach((batch) => window.clearTimeout(batch.timer));
      const tasks = pending.flatMap((batch) => batch.tasks);
      // Queue first: localStorage writes finish even while the page is closing.
      handlers.current.enqueue(...tasks.map((task) => ({ type: 'delete', id: task.id })));
      void Promise.resolve(handlers.current.commit(tasks, { background: true })).catch(() => {});
    };
    window.addEventListener('pagehide', flushAll);
    return () => { window.removeEventListener('pagehide', flushAll); flushAll(); };
  }, []);

  return { schedule, undo, isHidden };
}
