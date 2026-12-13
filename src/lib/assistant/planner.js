// Planning helpers of the built-in assistant. Plain rules, no network: they work offline and for
// free, and they are the fallback when Gemini isn't available.

import { minutesFor } from './models';

const MINUTE = 60000;
const DAY = 86400000;
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

const startOfDay = (date) => { const copy = new Date(date); copy.setHours(0, 0, 0, 0); return copy; };
const roundUpTo = (date, minutes) => new Date(Math.ceil(date.getTime() / (minutes * MINUTE)) * minutes * MINUTE);
const daysBetween = (from, to) => Math.round((startOfDay(to) - startOfDay(from)) / DAY);

/** Why a task belongs in today's plan, and how urgent it is (lower is sooner). */
function urgency(task, now) {
  const due = task.due_at ? new Date(task.due_at) : null;
  if (due && due < now) return { rank: 0, reason: 'Overdue' };
  if (due && daysBetween(now, due) === 0) return { rank: 1, reason: `Due today at ${due.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` };
  if (!due && task.priority === 'high') return { rank: 2, reason: 'High priority' };
  if (due && daysBetween(now, due) === 1) return { rank: 3, reason: 'Due tomorrow' };
  if (due && daysBetween(now, due) <= 3) return { rank: 4, reason: `Due in ${daysBetween(now, due)} days` };
  if (!due && task.priority !== 'low') return { rank: 5, reason: 'No deadline: fits in the time left' };
  return null;
}

/**
 * An order for today's work that fits the time left before `endHour` (default 22:00), most urgent
 * first: overdue, due today, high priority, then due soon. Each task gets its own estimate, or the
 * typical time for its kind. Returns { items: [{ task, start, end, minutes, reason }], leftovers }.
 */
export function planDay(tasks, { now = new Date(), endHour = 22, startHour = 8, maxItems = 10 } = {}) {
  const dayStart = new Date(now); dayStart.setHours(startHour, 0, 0, 0);
  let cursor = roundUpTo(now > dayStart ? now : dayStart, 15);
  let dayEnd = new Date(now); dayEnd.setHours(endHour, 0, 0, 0);
  if (dayEnd - cursor < 60 * MINUTE) dayEnd = new Date(cursor.getTime() + 120 * MINUTE); // Late at night: plan the next two hours.

  const candidates = tasks
    .filter((task) => !task.completed)
    .map((task) => ({ task, minutes: Math.min(minutesFor(task), 240), ...urgency(task, now) }))
    .filter((item) => item.reason)
    .sort((a, b) => a.rank - b.rank
      || (a.task.due_at && b.task.due_at ? new Date(a.task.due_at) - new Date(b.task.due_at) : 0)
      || (PRIORITY_RANK[a.task.priority] ?? 1) - (PRIORITY_RANK[b.task.priority] ?? 1));

  const items = [];
  const leftovers = [];
  for (const candidate of candidates) {
    const end = new Date(cursor.getTime() + candidate.minutes * MINUTE);
    const fits = end <= dayEnd || items.length === 0;
    if (fits && items.length < maxItems) {
      items.push({ task: candidate.task, start: cursor, end, minutes: candidate.minutes, reason: candidate.reason });
      cursor = roundUpTo(end, 5);
    } else if (candidate.rank <= 4) leftovers.push({ task: candidate.task, reason: candidate.reason });
  }
  return { items, leftovers, endsAt: items.length ? items[items.length - 1].end : null };
}

/**
 * New dates for overdue tasks, spread over the coming days so no day gets more than `perDay`:
 * high priority first, then the longest overdue. Each keeps its time of day; one that would land
 * in the past (or within half an hour) moves to the next day. Returns [{ task, due_at }].
 */
export function catchUpPlan(overdue, { now = new Date(), perDay = 3 } = {}) {
  const sorted = [...overdue].filter((task) => !task.completed && task.due_at)
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1) || new Date(a.due_at) - new Date(b.due_at));
  const perDayCount = new Map();
  const earliest = now.getTime() + 30 * MINUTE;
  return sorted.map((task) => {
    const old = new Date(task.due_at);
    for (let offset = 0; offset < 60; offset += 1) {
      const candidate = startOfDay(now);
      candidate.setDate(candidate.getDate() + offset);
      candidate.setHours(old.getHours(), old.getMinutes(), 0, 0);
      if (candidate.getTime() < earliest || (perDayCount.get(offset) || 0) >= perDay) continue;
      perDayCount.set(offset, (perDayCount.get(offset) || 0) + 1);
      return { task, due_at: candidate.toISOString() };
    }
    return { task, due_at: task.due_at };
  });
}

/**
 * A short account of a shared space: progress this week, what's late or coming up, and who has
 * the most open work. `people` maps user ids to display names. Returns a list of sentences.
 */
export function summarizeSpace(tasks, { now = new Date(), people = new Map() } = {}) {
  const open = tasks.filter((task) => !task.completed);
  const weekAgo = now.getTime() - 7 * DAY;
  const doneThisWeek = tasks.filter((task) => task.completed && task.completed_at && new Date(task.completed_at).getTime() >= weekAgo).length;
  const overdue = open.filter((task) => task.due_at && new Date(task.due_at) < now);
  const soon = open.filter((task) => task.due_at && new Date(task.due_at) >= now && new Date(task.due_at) - now <= 7 * DAY)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at));
  const unassignedUrgent = open.filter((task) => !task.assigned_to && (task.priority === 'high' || overdue.includes(task)));
  const load = new Map();
  open.forEach((task) => { if (task.assigned_to) load.set(task.assigned_to, (load.get(task.assigned_to) || 0) + 1); });
  const busiest = [...load.entries()].sort((a, b) => b[1] - a[1])[0];
  const name = (id) => people.get(id) || 'A member';
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  const lines = [];
  if (!tasks.length) return ['This space has no tasks yet.'];
  lines.push(`${plural(open.length, 'open task')}${doneThisWeek ? `, and ${doneThisWeek} finished in the last 7 days` : ''}.`);
  if (overdue.length) lines.push(`${plural(overdue.length, 'task')} overdue, the oldest “${overdue.sort((a, b) => new Date(a.due_at) - new Date(b.due_at))[0].title}”.`);
  if (soon.length) lines.push(`Next up: “${soon[0].title}”, due ${new Date(soon[0].due_at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}${soon.length > 1 ? `, then ${plural(soon.length - 1, 'more task')} this week` : ''}.`);
  if (unassignedUrgent.length) lines.push(`${plural(unassignedUrgent.length, 'urgent task')} ${unassignedUrgent.length === 1 ? 'has' : 'have'} nobody assigned.`);
  if (busiest && busiest[1] >= 3) lines.push(`${name(busiest[0])} has the most open work (${busiest[1]} tasks).`);
  if (!overdue.length && !unassignedUrgent.length && open.length) lines.push('Nothing is late. Good going.');
  return lines;
}
