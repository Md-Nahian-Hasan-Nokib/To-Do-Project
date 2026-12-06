import { describe, expect, it } from 'vitest';
import { parseDelimited, parseDue, parseImport, toTaskRows } from './importTasks';

const localIso = (...parts) => new Date(...parts).toISOString();

describe('parseImport', () => {
  it('reads a CSV with headers in any order, quoted commas and extra columns', () => {
    const csv = 'Notes,Task,Due Date,Priority,List,Done,Owner\n"Milk, eggs",Buy groceries,2026-12-20,High,Home,no,Sam\n,Pay rent,20/12/2026 9:30,low,,yes,Sam\n';
    const { format, drafts } = parseImport(csv, 'tasks.csv');
    expect(format).toBe('csv');
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({ title: 'Buy groceries', notes: 'Milk, eggs', priority: 'high', category: 'Home', completed: false, due_at: localIso(2026, 11, 20, 23, 59) });
    expect(drafts[1]).toMatchObject({ title: 'Pay rent', priority: 'low', completed: true, due_at: localIso(2026, 11, 20, 9, 30) });
  });

  it('reads semicolon and tab separated files, as Excel saves them in many regions', () => {
    expect(parseImport('title;due\nA;2026-01-05\n', 'x.csv').drafts[0].title).toBe('A');
    expect(parseImport('title\tpriority\nB\thigh\n', 'x.tsv').drafts[0]).toMatchObject({ title: 'B', priority: 'high' });
  });

  it('uses the first column as the task name when a CSV has no headers', () => {
    expect(parseImport('Wash car,tomorrow\nWalk dog,\n', 'list.csv').drafts.map((draft) => draft.title)).toEqual(['Wash car', 'Walk dog']);
  });

  it('counts rows without a title and dates it cannot read', () => {
    const result = parseImport('title,due\nGood,someday\n,2026-01-01\n', 'x.csv');
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0].due_at).toBeNull();
    expect(result.skipped).toBe(1);
    expect(result.unreadableDates).toBe(1);
  });

  it('turns Todoist-style sections into categories and skips notes', () => {
    const csv = 'TYPE,CONTENT,PRIORITY\nsection,Errands,\ntask,Post letter,4\nnote,Remember stamps,\n';
    expect(parseImport(csv, 'todoist.csv').drafts).toEqual([expect.objectContaining({ title: 'Post letter', category: 'Errands' })]);
  });

  it('reads a text or Markdown list with headings, checkboxes and indented steps', () => {
    const { format, drafts } = parseImport('# Work\n- [ ] Write report\n  - Outline\n  - [x] Gather data\n1. [x] Email boss\nPlain line', 'todo.md');
    expect(format).toBe('text');
    expect(drafts.map((draft) => [draft.title, draft.category, draft.completed])).toEqual([['Write report', 'Work', false], ['Email boss', 'Work', true], ['Plain line', 'Work', false]]);
    expect(drafts[0].subtasks).toEqual([{ title: 'Outline', completed: false }, { title: 'Gather data', completed: true }]);
  });

  it('treats pasted text with commas as a list, not a spreadsheet', () => {
    expect(parseImport('Buy milk, eggs and bread\nCall mum').drafts.map((draft) => draft.title)).toEqual(['Buy milk, eggs and bread', 'Call mum']);
  });

  it('still reads a Daylight JSON backup', () => {
    const backup = [{ id: 'x', title: 'Gym', due_at: '2026-12-01T10:00:00.000Z', priority: 'high', repeat_rule: 'weekly', series_id: 's1', subtasks: [{ id: 'a', title: 'Shoes', completed: true }] }];
    expect(parseImport(JSON.stringify(backup), 'daylight.json').drafts[0]).toMatchObject({ title: 'Gym', due_at: '2026-12-01T10:00:00.000Z', priority: 'high', repeat_rule: 'weekly', series_id: 's1', subtasks: [{ title: 'Shoes', completed: true }] });
  });

  it('reads a Google Tasks export, using each list name as the category', () => {
    const takeout = { kind: 'tasks#taskLists', items: [{ title: 'Uni', items: [{ title: 'Lab 3', status: 'needsAction', due: '2026-12-09T00:00:00.000Z', notes: 'Room 402' }, { title: 'Gone', deleted: true }, { title: 'Lab 2', status: 'completed' }] }] };
    expect(parseImport(JSON.stringify(takeout), 'Tasks.json').drafts).toEqual([
      expect.objectContaining({ title: 'Lab 3', category: 'Uni', notes: 'Room 402', completed: false, due_at: localIso(2026, 11, 9, 23, 59) }),
      expect.objectContaining({ title: 'Lab 2', category: 'Uni', completed: true }),
    ]);
  });

  it('drops a repeat rule when the task has no due date', () => {
    expect(parseImport('title,repeat\nStretch,daily\n', 'x.csv').drafts[0].repeat_rule).toBe('none');
  });

  it('explains empty, unreadable and oversized imports', () => {
    expect(() => parseImport('   ')).toThrow(/nothing to import/);
    expect(() => parseImport('[{', 'x.json')).toThrow(/couldn’t be read/);
    expect(() => parseImport('{"a":1}', 'x.json')).toThrow(/isn’t a list of tasks/);
    expect(() => parseImport(Array.from({ length: 501 }, (_, index) => `Task ${index}`).join('\n'))).toThrow(/up to 500/);
  });
});

describe('parseDue', () => {
  it('puts the day first unless the browser is set to US English', () => {
    expect(parseDue('05/06/2026', '', 'en-GB').value).toBe(localIso(2026, 5, 5, 23, 59));
    expect(parseDue('05/06/2026', '', 'en-US').value).toBe(localIso(2026, 4, 6, 23, 59));
    expect(parseDue('12/25/2026', '', 'en-GB').value).toBe(localIso(2026, 11, 25, 23, 59));
  });

  it('applies a separate time column and rejects impossible dates', () => {
    expect(parseDue('2026-03-02', '2:15 pm').value).toBe(localIso(2026, 2, 2, 14, 15));
    expect(parseDue('31/02/2026').unreadable).toBe(true);
    expect(parseDue('Dec 10').unreadable).toBe(true);
  });
});

describe('toTaskRows', () => {
  it('gives each row a new id and keeps repeating tasks of one series together', () => {
    const draft = { title: 'Gym', due_at: '2026-12-01T10:00:00.000Z', priority: 'normal', category: '', notes: '', completed: false, subtasks: [], repeat_rule: 'weekly', series_id: 's1' };
    const rows = toTaskRows([draft, { ...draft, completed: true }], 'space-1');
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(rows[0].series_id).toBe(rows[1].series_id);
    expect(rows[0].series_id).not.toBe('s1');
    expect(rows[0].workspace_id).toBe('space-1');
  });

  it('parses quoted fields that contain line breaks', () => {
    expect(parseDelimited('title,notes\nA,"line one\nline two"\n')).toEqual([['title', 'notes'], ['A', 'line one\nline two']]);
  });
});
