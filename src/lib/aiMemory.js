// What the built-in assistant learns from the person: each time they choose a category for a
// task, the title and category are kept here, in this browser only, and the assistant's
// category model trains on them too. Nothing is sent anywhere. Reset from the AI insights dialog.

export const MAX_EXAMPLES = 300;
const key = (userId) => `daylight-ai-corrections:${userId}`;

export function readCorrections(userId) {
  try {
    const value = JSON.parse(window.localStorage.getItem(key(userId)) || '[]');
    return Array.isArray(value) ? value.filter((item) => item && typeof item.text === 'string' && typeof item.label === 'string') : [];
  } catch { return []; }
}

/** Remembers that `text` belongs in `label`. The latest choice for the same title wins. */
export function rememberCategory(userId, text, label) {
  const title = String(text || '').trim().slice(0, 160);
  const category = String(label || '').trim().slice(0, 32);
  if (!userId || !title || !category) return;
  const kept = readCorrections(userId).filter((item) => item.text.toLowerCase() !== title.toLowerCase());
  kept.push({ text: title, label: category, at: Date.now() });
  try { window.localStorage.setItem(key(userId), JSON.stringify(kept.slice(-MAX_EXAMPLES))); } catch { /* Learning is best effort. */ }
}

export function clearCorrections(userId) {
  try { window.localStorage.removeItem(key(userId)); } catch { /* Nothing stored. */ }
}
