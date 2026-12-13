import { beforeEach, describe, expect, it } from 'vitest';
import { parseSearch } from './smartSearch';
import { findDuplicate, titleSimilarity } from './duplicates';
import { openWorkload, suggestAssignee } from './workload';
import { MAX_EXAMPLES, clearCorrections, readCorrections, rememberCategory } from './aiMemory';
import { catchUpPlan, minutesFor, modelReport, planDay, summarizeSpace, understandTask } from './assistant';
import { describeProposal, proposalChanges } from './chatApi';
import { estimateLabel } from './taskUtils';

// Wednesday 16 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 16, 10, 0);
const at = (days, hour = 12, minute = 0) => { const date = new Date(NOW); date.setDate(date.getDate() + days); date.setHours(hour, minute, 0, 0); return date.toISOString(); };
const task = (fields) => ({ id: fields.title, completed: false, priority: 'normal', due_at: null, ...fields });

describe('search in plain words', () => {
  const tasks = [
    task({ title: 'Pay rent', due_at: at(-2), priority: 'high' }),
    task({ title: 'Lab report', due_at: at(0, 17) }),
    task({ title: 'Call bank', due_at: at(1) }),
    task({ title: 'Read novel' }),
    task({ title: 'Old essay', due_at: at(-5), completed: true }),
    task({ title: 'Team sync', due_at: at(8) }),
  ];
  const titles = (query) => { const search = parseSearch(query); return tasks.filter((item) => search.matches(item, NOW)).map((item) => item.title); };

  it('turns phrases into filters and says what it understood', () => {
    expect(parseSearch('overdue high priority').labels).toEqual(['high priority', 'overdue']);
    expect(titles('overdue high priority')).toEqual(['Pay rent']);
    expect(titles('due today')).toEqual(['Lab report']);
    expect(titles('tomorrow')).toEqual(['Call bank']);
    expect(titles('tasks with no date')).toEqual(['Read novel']);
    expect(titles('done')).toEqual(['Old essay']);
    expect(titles('next week')).toEqual(['Team sync']);
  });

  it('understands Bangla and keeps the leftover words as a text search', () => {
    expect(titles('আজ')).toEqual(['Lab report']);
    expect(titles('this week bank')).toEqual(['Call bank']);
  });

  it('stays a plain text search when no phrase is recognised', () => {
    const search = parseSearch('novel');
    expect(search.labels).toEqual([]);
    expect(tasks.filter((item) => search.matches(item, NOW)).map((item) => item.title)).toEqual(['Read novel']);
  });

  it('doesn’t read part of a word as a phrase', () => {
    expect(parseSearch('todays').labels).toEqual([]);
    expect(parseSearch('lately').labels).toEqual([]);
  });
});

describe('duplicate check', () => {
  const open = [task({ title: 'Pay the electricity bill' }), task({ title: 'Buy milk', completed: true })];
  it('finds an open task with nearly the same title', () => {
    expect(findDuplicate('pay electricity bills', open)?.title).toBe('Pay the electricity bill');
    expect(titleSimilarity('Pay the electricity bill', 'Pay the water bill')).toBeLessThan(0.75);
    expect(findDuplicate('Pay the water bill', open)).toBeNull();
  });
  it('ignores finished tasks and very short titles', () => {
    expect(findDuplicate('Buy milk', open)).toBeNull();
    expect(findDuplicate('pay', open)).toBeNull();
  });
});

describe('fair assignment', () => {
  const members = [{ user_id: 'owner' }, { user_id: 'a' }, { user_id: 'b' }];
  it('suggests the member with the fewest open tasks', () => {
    const tasks = [task({ title: '1', assigned_to: 'owner' }), task({ title: '2', assigned_to: 'owner' }), task({ title: '3', assigned_to: 'a' }), task({ title: '4', assigned_to: 'b', completed: true })];
    expect(Object.fromEntries(openWorkload(members, tasks))).toEqual({ owner: 2, a: 1, b: 0 });
    expect(suggestAssignee(members, tasks).member.user_id).toBe('b');
  });
  it('suggests nobody when the work is already even', () => {
    expect(suggestAssignee(members, [])).toBeNull();
    expect(suggestAssignee([{ user_id: 'solo' }], [])).toBeNull();
  });
});

describe('what the assistant learns from the person', () => {
  beforeEach(() => window.localStorage.clear());

  it('keeps the latest category for each title, in this browser, up to a limit', () => {
    rememberCategory('u1', 'Thesis meeting with supervisor', 'Thesis');
    rememberCategory('u1', 'thesis meeting with supervisor', 'Research');
    expect(readCorrections('u1')).toEqual([expect.objectContaining({ text: 'thesis meeting with supervisor', label: 'Research' })]);
    expect(readCorrections('u2')).toEqual([]);
    for (let index = 0; index < MAX_EXAMPLES + 20; index += 1) rememberCategory('u1', `Task ${index}`, 'Other');
    expect(readCorrections('u1')).toHaveLength(MAX_EXAMPLES);
    clearCorrections('u1');
    expect(readCorrections('u1')).toEqual([]);
  });

  it('uses the person’s own category names once it has learned them', () => {
    const before = understandTask('Draft chapter 3 of the thesis', { now: NOW, categories: ['Thesis'] });
    expect(before.category).not.toBe('Thesis');
    const personal = ['Thesis chapter 1 draft', 'Thesis chapter 2 edits', 'Send thesis draft to supervisor', 'Thesis literature notes', 'Format the thesis chapter']
      .map((text, index) => ({ text, label: 'Thesis', at: index }));
    expect(understandTask('Draft chapter 3 of the thesis', { now: NOW, categories: ['Thesis'], personal }).category).toBe('Thesis');
    const report = modelReport(personal);
    expect(report.personalExamples).toBe(5);
    expect(report.learnedCategories).toEqual(['Thesis']);
    expect(report.categoryAccuracy).toBeGreaterThan(0.85);
  });
});

describe('estimates and reminder suggestions', () => {
  it('suggests how long a task takes and how early to remind, from its kind', () => {
    const exam = understandTask('Study for the physics midterm on Friday', { now: NOW });
    expect(exam.estimate_minutes).toBe(180);
    expect(exam.suggested_reminder).toBe(1440);
    const meeting = understandTask('Meeting with the project team tomorrow 3pm', { now: NOW });
    expect(meeting.suggested_reminder).toBe(15);
    expect(minutesFor({ title: 'Anything', estimate_minutes: 25 })).toBe(25);
  });
});

describe('plan my day', () => {
  it('puts overdue and due-today work first and stops when the day is full', () => {
    const tasks = [
      task({ title: 'Read a novel' }),
      task({ title: 'Pay the gas bill', due_at: at(-1) }),
      task({ title: 'Submit lab report', due_at: at(0, 17), estimate_minutes: 120 }),
      task({ title: 'Prepare for the final exam', due_at: at(2), estimate_minutes: 600 }),
      task({ title: 'Clean the room', priority: 'low' }),
      task({ title: 'Done already', due_at: at(0, 9), completed: true }),
    ];
    const plan = planDay(tasks, { now: NOW, endHour: 13 });
    expect(plan.items.map((item) => item.task.title)).toEqual(['Pay the gas bill', 'Submit lab report', 'Read a novel']);
    expect(plan.items[0].reason).toBe('Overdue');
    expect(plan.items[0].start.getHours()).toBe(10);
    expect(plan.items[1].start.getTime()).toBeGreaterThanOrEqual(plan.items[0].end.getTime());
    expect(plan.leftovers.map((item) => item.task.title)).toEqual(['Prepare for the final exam']);
  });

  it('plans the next two hours late at night', () => {
    const late = new Date(2026, 11, 16, 23, 10);
    const plan = planDay([task({ title: 'Reply to emails', due_at: at(0, 23, 50), estimate_minutes: 30 })], { now: late });
    expect(plan.items).toHaveLength(1);
  });
});

describe('catching up on overdue tasks', () => {
  it('spreads them over the coming days, urgent first, keeping their time of day', () => {
    const overdue = [
      task({ title: 'A', due_at: at(-3, 9) }), task({ title: 'B', due_at: at(-2, 18), priority: 'high' }),
      task({ title: 'C', due_at: at(-1, 20) }), task({ title: 'D', due_at: at(-1, 21) }),
    ];
    const plan = catchUpPlan(overdue, { now: NOW, perDay: 2 });
    expect(plan.map((item) => item.task.title)).toEqual(['B', 'A', 'C', 'D']);
    const dates = plan.map((item) => new Date(item.due_at));
    expect(dates[0].getDate()).toBe(16); expect(dates[0].getHours()).toBe(18); // today, 6pm
    expect(dates[1].getDate()).toBe(17); expect(dates[1].getHours()).toBe(9); // 9am already passed today
    expect(dates[2].getDate()).toBe(16); // today's second slot
    expect(dates[3].getDate()).toBe(17);
    expect(dates.every((date) => date > NOW)).toBe(true);
  });
});

describe('space summary', () => {
  it('sums up progress, what is late and who is busiest', () => {
    const lines = summarizeSpace([
      task({ title: 'Book the hall', due_at: at(-1), assigned_to: 'a' }),
      task({ title: 'Print posters', due_at: at(2), assigned_to: 'a' }),
      task({ title: 'Order food', priority: 'high' }),
      task({ title: 'Send invites', assigned_to: 'a' }),
      task({ title: 'Make the budget', completed: true, completed_at: at(-2) }),
    ], { now: NOW, people: new Map([['a', 'Nadia']]) });
    expect(lines[0]).toBe('4 open tasks, and 1 finished in the last 7 days.');
    expect(lines.join(' ')).toContain('1 task overdue, the oldest “Book the hall”.');
    expect(lines.join(' ')).toContain('Next up: “Print posters”');
    expect(lines.join(' ')).toContain('1 urgent task has nobody assigned.');
    expect(lines.join(' ')).toContain('Nadia has the most open work (3 tasks).');
  });
  it('says so when a space is empty', () => {
    expect(summarizeSpace([], { now: NOW })).toEqual(['This space has no tasks yet.']);
  });
});

describe('chat proposals', () => {
  it('turns an update into only the columns it changes', () => {
    expect(proposalChanges({ kind: 'update', priority: 'high', notes: null, title: null, due: null, clear_due: false })).toEqual({ priority: 'high' });
    expect(proposalChanges({ kind: 'update', clear_due: true })).toEqual({ due_at: null });
    expect(proposalChanges({ kind: 'update', due: '2026-12-15T09:00' })).toEqual({ due_at: new Date('2026-12-15T09:00').toISOString() });
  });

  it('describes each change in words for its confirmation card', () => {
    expect(describeProposal({ kind: 'delete', current_title: 'Old flyer' })).toBe('Delete “Old flyer”');
    expect(describeProposal({ kind: 'complete', current_title: 'Essay' })).toBe('Mark “Essay” done');
    expect(describeProposal({ kind: 'update', current_title: 'Essay', priority: 'low', clear_due: true })).toBe('Change “Essay”: remove the due date, low priority');
    expect(describeProposal({ kind: 'create', title: 'Buy milk', priority: 'high' })).toBe('Add “Buy milk”, high priority');
  });
});

describe('estimate labels', () => {
  it('reads naturally for any number of minutes', () => {
    expect(estimateLabel(45)).toBe('45 min');
    expect(estimateLabel(90)).toBe('1½ h');
    expect(estimateLabel(120)).toBe('2 h');
    expect(estimateLabel(100)).toBe('1 h 40 min');
  });
});
