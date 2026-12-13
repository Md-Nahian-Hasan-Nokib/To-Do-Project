// Search in plain words: "due this week", "overdue high priority", "done yesterday", "no date",
// "আজ", "জরুরি". Recognised phrases become filters; the rest is matched as text, as before.

import { isOverdue, localDateKey, taskMatchesQuery } from './taskUtils';

const DAY = 86400000;
const startOfDay = (date) => { const copy = new Date(date); copy.setHours(0, 0, 0, 0); return copy; };
const dueWithin = (task, from, to) => Boolean(task.due_at) && new Date(task.due_at) >= from && new Date(task.due_at) < to;
const weekStart = (now) => { const start = startOfDay(now); start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); return start; }; // Monday

// Each rule: words to recognise (as whole phrases), a label for the "Showing" line, and a test.
const RULES = [
  { words: ['overdue', 'late', 'past due', 'বাকি পড়া', 'দেরি'], label: 'overdue', test: (task, now) => isOverdue(task, now) },
  { words: ['due today', 'today', 'আজ', 'আজকে'], label: 'due today', test: (task, now) => Boolean(task.due_at) && localDateKey(new Date(task.due_at)) === localDateKey(now) },
  { words: ['due tomorrow', 'tomorrow', 'আগামীকাল', 'কাল'], label: 'due tomorrow', test: (task, now) => Boolean(task.due_at) && localDateKey(new Date(task.due_at)) === localDateKey(new Date(now.getTime() + DAY)) },
  { words: ['due this week', 'this week', 'এই সপ্তাহে', 'এই সপ্তাহ'], label: 'due this week', test: (task, now) => dueWithin(task, weekStart(now), new Date(weekStart(now).getTime() + 7 * DAY)) },
  { words: ['due next week', 'next week', 'আগামী সপ্তাহে', 'আগামী সপ্তাহ'], label: 'due next week', test: (task, now) => dueWithin(task, new Date(weekStart(now).getTime() + 7 * DAY), new Date(weekStart(now).getTime() + 14 * DAY)) },
  { words: ['no date', 'no due date', 'undated', 'someday', 'without a date'], label: 'no due date', test: (task) => !task.due_at },
  { words: ['high priority', 'important', 'urgent', 'জরুরি', 'জরুরী', 'গুরুত্বপূর্ণ'], label: 'high priority', test: (task) => task.priority === 'high' },
  { words: ['low priority'], label: 'low priority', test: (task) => task.priority === 'low' },
  { words: ['done', 'completed', 'finished', 'শেষ'], label: 'done', test: (task) => task.completed },
  { words: ['open', 'not done', 'unfinished', 'to do', 'todo'], label: 'not done', test: (task) => !task.completed },
  { words: ['repeating', 'recurring', 'repeats'], label: 'repeating', test: (task) => Boolean(task.repeat_rule) && task.repeat_rule !== 'none' },
  { words: ['with reminder', 'has reminder', 'reminder on'], label: 'with a reminder', test: (task) => Boolean(task.reminder_mode) && task.reminder_mode !== 'none' },
];
const FILLER = /(?<![\p{L}\p{M}])(?:tasks?|show(?:\s+me)?|find|all|my|the|that\s+are|which\s+are|are|is|due|with|without|in)(?![\p{L}\p{M}])/giu;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits a search into recognised filters and leftover text.
 * Returns { labels, text, matches(task, now) }. With no recognised phrase, it is a plain text search.
 */
export function parseSearch(query) {
  let rest = ` ${String(query || '').toLowerCase()} `;
  const found = [];
  // Longer phrases first, so "due this week" wins over "this week" and "today".
  const phrases = RULES.flatMap((rule) => rule.words.map((word) => ({ word, rule }))).sort((a, b) => b.word.length - a.word.length);
  for (const { word, rule } of phrases) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{M}])${escape(word)}(?![\\p{L}\\p{M}])`, 'giu');
    if (pattern.test(rest)) {
      rest = rest.replace(pattern, ' ');
      if (!found.includes(rule)) found.push(rule);
    }
  }
  if (!found.length) return { labels: [], text: String(query || '').trim(), matches: (task) => taskMatchesQuery(task, query || '') };
  const text = rest.replace(FILLER, ' ').replace(/[,;&+]|\band\b|\bor\b/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    labels: found.map((rule) => rule.label),
    text,
    matches: (task, now = new Date()) => found.every((rule) => rule.test(task, now)) && taskMatchesQuery(task, text),
  };
}
