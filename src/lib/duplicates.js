// Spots a new task that looks like one already open ("Pay electricity bill" and "pay the
// electricity bill"), so the person can check before adding it twice.

const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'my', 'and', 'on', 'at', 'by', 'in']);
const words = (text) => (String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [])
  .filter((word) => !STOP.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, '') : word));

/** Share of words two titles have in common (0 to 1). */
export function titleSimilarity(a, b) {
  const left = new Set(words(a));
  const right = new Set(words(b));
  if (!left.size || !right.size) return 0;
  const shared = [...left].filter((word) => right.has(word)).length;
  return shared / new Set([...left, ...right]).size;
}

/** The open task whose title is closest to `title`, if it is close enough to be the same thing. */
export function findDuplicate(title, tasks, { threshold = 0.75 } = {}) {
  const typed = words(title);
  if (typed.length < 2 && String(title || '').trim().length < 6) return null;
  let best = null;
  for (const task of tasks) {
    if (task.completed) continue;
    const score = titleSimilarity(title, task.title);
    if (score >= threshold && (!best || score > best.score)) best = { task, score };
  }
  return best?.task || null;
}
