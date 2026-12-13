import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { digestEmail, digestSections, type DigestTask } from '../_shared/digest.ts';

const now = new Date('2026-12-14T02:00:00Z'); // Monday 08:00 in Asia/Dhaka
const task = (id: string, changes: Partial<DigestTask>): DigestTask => ({ id, title: `Task ${id}`, due_at: null, completed: false, completed_at: null, priority: 'normal', ...changes });

Deno.test('digest sections: overdue, next seven days and done last week', () => {
  const sections = digestSections([
    task('late', { due_at: '2026-12-12T10:00:00Z' }),
    task('soon', { due_at: '2026-12-16T10:00:00Z' }),
    task('later', { due_at: '2026-12-30T10:00:00Z' }),
    task('done', { completed: true, completed_at: '2026-12-10T10:00:00Z', due_at: '2026-12-01T10:00:00Z' }),
    task('old', { completed: true, completed_at: '2026-11-01T10:00:00Z' }),
    task('undated', {}),
  ], now);
  assertEquals(sections.overdue.map((item) => item.id), ['late']);
  assertEquals(sections.upcoming.map((item) => item.id), ['soon']);
  assertEquals(sections.done.map((item) => item.id), ['done']);
});

Deno.test('digest email: nothing to say sends nothing', () => {
  assertEquals(digestEmail({ overdue: [], upcoming: [], done: [] }, { name: '', timezone: 'UTC', appUrl: null, settingsUrl: null }), null);
});

Deno.test('digest email: escapes titles and links to settings', () => {
  const message = digestEmail(digestSections([task('x', { title: '<b>Lab</b> report', due_at: '2026-12-15T10:00:00Z' })], now), {
    name: '', timezone: 'Asia/Dhaka', appUrl: 'https://app.example/', settingsUrl: 'https://app.example/?settings=notifications',
  });
  assert(message);
  assertEquals(message.subject, 'Your week in Daylight: 1 task due this week');
  assertStringIncludes(message.html, '&lt;b&gt;Lab&lt;/b&gt; report');
  assert(!message.html.includes('<b>Lab'));
  assertStringIncludes(message.text, 'Turn off this weekly email: https://app.example/?settings=notifications');
  assertStringIncludes(message.text, 'Tue, Dec 15, 4:00 PM');
});
