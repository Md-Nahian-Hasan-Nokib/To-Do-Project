import { describe, expect, it } from 'vitest';
import { buildExport, exportOrder, fileSlug, localStamp } from './exportTasks';
import { parseImport } from './importTasks';

const due = new Date(2026, 11, 20, 17, 0).toISOString();
const TASKS = [
  { id: 't1', title: 'Pay rent', completed: true, created_at: '2026-12-01T00:00:00.000Z', due_at: null, priority: 'normal', category: '', notes: '', subtasks: [], repeat_rule: 'none', workspace_id: null },
  {
    id: 't2', title: 'Submit lab report, part 2', completed: false, created_at: '2026-12-02T00:00:00.000Z', due_at: due, priority: 'high', category: 'Learning',
    notes: 'Upload the "final" PDF\nto the portal', subtasks: [{ id: 's1', title: 'Outline', completed: true }, { id: 's2', title: 'Draft', completed: false }],
    repeat_rule: 'weekly', workspace_id: 'w1', assigned_to: 'u1',
  },
  { id: 't3', title: '=HYPERLINK("http://evil")', completed: false, created_at: '2026-12-03T00:00:00.000Z', due_at: null, priority: 'low', category: '', notes: '', subtasks: [], repeat_rule: 'none', workspace_id: null },
];
const context = {
  title: 'Daylight · All my lists',
  spaceName: (id) => (id ? 'Thesis group' : 'Personal'),
  assigneeName: (id) => (id === 'u1' ? 'Me' : 'Another member'),
  formatDue: () => 'Sun, Dec 20, 5:00 PM',
};

describe('buildExport', () => {
  it('writes a spreadsheet that Daylight imports back with every detail', () => {
    const csv = buildExport(TASKS, 'csv', context);
    expect(csv.startsWith('﻿Title,Due,Priority,Category,Notes,Completed,Steps,Repeat,Space,Assigned to,Created\r\n')).toBe(true);
    expect(csv).toContain('Thesis group,Me,');

    const { drafts } = parseImport(csv, 'export.csv');
    expect(drafts.map((draft) => draft.title)).toEqual(['Submit lab report, part 2', '=HYPERLINK("http://evil")', 'Pay rent']);
    expect(drafts[0]).toMatchObject({
      due_at: due, priority: 'high', category: 'Learning', notes: 'Upload the "final" PDF\nto the portal', completed: false, repeat_rule: 'weekly',
      subtasks: [{ title: 'Outline', completed: true }, { title: 'Draft', completed: false }],
    });
    expect(drafts[2]).toMatchObject({ completed: true, priority: 'normal' });
  });

  it('stops spreadsheet apps from running a task title as a formula', () => {
    expect(buildExport(TASKS, 'csv', context)).toContain('"\'=HYPERLINK(""http://evil"")"');
  });

  it('writes a readable checklist grouped by list, with steps and notes', () => {
    const text = buildExport(TASKS, 'txt', context);
    expect(text).toContain('== Thesis group ==');
    expect(text).toContain('[ ] Submit lab report, part 2  (due Sun, Dec 20, 5:00 PM · high priority · Learning)');
    expect(text).toContain('      [x] Outline');
    expect(text).toContain('      to the portal');
    expect(text).toContain('[x] Pay rent');
  });

  it('puts only tasks with a due date into the calendar file, escaped and folded', () => {
    const ics = buildExport(TASKS, 'ics', context);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).toContain('UID:t2@daylight');
    expect(ics).toContain(`DTSTART:${new Date(due).toISOString().replace(/[-:]/g, '').replace('.000', '')}`);
    expect(ics).toContain('SUMMARY:Submit lab report\\, part 2');
    expect(ics).toContain('RRULE:FREQ=WEEKLY');
    expect(ics.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75)).toBe(true);
  });

  it('keeps the JSON backup as the full task records', () => {
    expect(JSON.parse(buildExport(TASKS, 'json', context))).toEqual(TASKS);
  });
});

describe('export helpers', () => {
  it('orders unfinished tasks by due date before done ones', () => {
    expect([...TASKS].sort(exportOrder).map((task) => task.id)).toEqual(['t2', 't3', 't1']);
  });

  it('makes safe file names and local time stamps', () => {
    expect(fileSlug('Flat 4B — Chores!')).toBe('flat-4b-chores');
    expect(fileSlug('অধ্যয়ন')).toBe('tasks');
    expect(localStamp(due)).toBe('2026-12-20 17:00');
  });
});
