import { describe, expect, it } from 'vitest';
import { parseWhen, toAsciiDigits } from './dateParser';
import { accuracy, tokenize, trainNaiveBayes } from './naiveBayes';
import { categoryModel, readTasks, suggestStepsFor, taskTypeModel, understandTask } from './index';
import { HELD_OUT_CATEGORIES, HELD_OUT_TASK_TYPES } from './heldOut';
import { CATEGORY_EXAMPLES, GENERIC_STEPS, TASK_TYPES } from './trainingData';

// Monday 7 December 2026, 21:40 local time.
const now = new Date(2026, 11, 7, 21, 40);
const at = (month, day, hour = 23, minute = 59, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const due = (text) => parseWhen(text, now, { locale: 'en-GB' }).due?.getTime() ?? null;

describe('date and time parser', () => {
  it.each([
    ['today', at(12, 7)],
    ['tomorrow', at(12, 8)],
    ['tomorrow at 8pm', at(12, 8, 20, 0)],
    ['day after tomorrow 9:30am', at(12, 9, 9, 30)],
    ['friday 5pm', at(12, 11, 17, 0)],
    ['next friday', at(12, 11)],
    ['by 15th', at(12, 15)],
    ['on 1 Jan', at(1, 1, 23, 59, 2027)],
    ['December 20 at noon', at(12, 20, 12, 0)],
    ['in 3 days', at(12, 10)],
    ['at 7am', at(12, 8, 7, 0)],
    ['at 11pm', at(12, 7, 23, 0)],
    ['আগামীকাল সকাল ১০টায়', at(12, 8, 10, 0)],
    ['পরশু', at(12, 9)],
  ])('reads “%s”', (text, expected) => {
    expect(due(text)).toBe(expected);
  });

  it('finds no date where there is none', () => {
    expect(parseWhen('Buy milk', now).due).toBeNull();
    expect(parseWhen('Read chapter 4', now).due).toBeNull();
  });

  it('reads repeats and marks where the date words are', () => {
    const result = parseWhen('gym every morning at 7am', now, { locale: 'en-GB' });
    expect(result.repeat).toBe('daily');
    expect(result.due.getTime()).toBe(at(12, 8, 7, 0));
    expect(result.spans.length).toBeGreaterThan(0);
    expect(parseWhen('water plants every week', now).repeat).toBe('weekly');
    expect(parseWhen('pay rent every month', now).repeat).toBe('monthly');
  });

  it('converts Bangla digits', () => {
    expect(toAsciiDigits('১২:৩০')).toBe('12:30');
  });
});

describe('Naive Bayes classifier', () => {
  it('learns from examples and says how sure it is', () => {
    const model = trainNaiveBayes([
      { text: 'buy apples', label: 'shop' }, { text: 'buy bread', label: 'shop' },
      { text: 'run five km', label: 'sport' }, { text: 'swim laps', label: 'sport' },
    ]);
    expect(model.predict('buy bananas and apples').label).toBe('shop');
    expect(model.predict('swim and run').label).toBe('sport');
    expect(model.predict('qwerty')).toBeNull();
    const { confidence, scores } = model.predict('buy apples');
    expect(confidence).toBeGreaterThan(0.5);
    expect(scores.reduce((sum, score) => sum + score.probability, 0)).toBeCloseTo(1);
  });

  it('drops stop words and stems words', () => {
    expect(tokenize('Studying for the exams')).toEqual(['study', 'exam']);
  });

  it('labels at least 85% of tasks it has never seen with the right category', () => {
    expect(accuracy(categoryModel, HELD_OUT_CATEGORIES)).toBeGreaterThanOrEqual(0.85);
  });

  it('labels at least 85% of tasks it has never seen with the right task type', () => {
    expect(accuracy(taskTypeModel, HELD_OUT_TASK_TYPES)).toBeGreaterThanOrEqual(0.85);
  });

  it('keeps training and held-out tasks apart', () => {
    const training = new Set(CATEGORY_EXAMPLES.map((example) => example.text.toLowerCase()));
    expect(HELD_OUT_CATEGORIES.filter((example) => training.has(example.text.toLowerCase()))).toEqual([]);
  });
});

describe('understandTask', () => {
  const read = (text, categories = []) => understandTask(text, { now, categories, locale: 'en-GB' });

  it('pulls the title, due date, priority and category out of plain words', () => {
    const draft = read('submit lab report next friday 5pm, important', ['Study', 'Work']);
    expect(draft).toMatchObject({ title: 'Submit lab report', priority: 'high', category: 'Study', repeat_rule: 'none', completed: false });
    expect(new Date(draft.due_at).getTime()).toBe(at(12, 11, 17, 0));
  });

  it('removes lead-ins like “remind me to”', () => {
    expect(read('Remind me to call mom tomorrow at 8pm').title).toBe('Call mom');
    expect(read('urgent: fix the login bug')).toMatchObject({ title: 'Fix the login bug', priority: 'high' });
    expect(read('clean my room someday')).toMatchObject({ title: 'Clean my room', priority: 'low', due_at: null });
  });

  it('turns “X is due” into “Finish X”', () => {
    expect(read('The physics assignment is due on Thursday').title).toBe('Finish physics assignment');
  });

  it('turns “title: a, b and c” into steps', () => {
    const draft = read('Plan trip: book hotel, buy tickets and pack bag');
    expect(draft.title).toBe('Plan trip');
    expect(draft.subtasks.map((step) => step.title)).toEqual(['Book hotel', 'Buy tickets', 'Pack bag']);
  });

  it('reads repeats', () => {
    expect(read('water the plants every day')).toMatchObject({ title: 'Water the plants', repeat_rule: 'daily' });
    expect(read('প্রতি শুক্রবার বাজার করা')).toMatchObject({ title: 'বাজার করা', repeat_rule: 'weekly' });
  });

  it('understands Bangla', () => {
    const draft = read('আগামীকাল সকাল ১০টায় ল্যাব রিপোর্ট জমা দিতে হবে');
    expect(draft.title).toBe('ল্যাব রিপোর্ট জমা দিতে হবে');
    expect(new Date(draft.due_at).getTime()).toBe(at(12, 8, 10, 0));
  });

  it('uses the person’s own category names, and leaves the category empty when unsure', () => {
    expect(read('pay electricity bill', ['Money']).category).toBe('Money');
    expect(read('pay electricity bill').category).toBe('Finance');
    expect(read('xyz qwerty').category).toBe('');
  });
});

describe('readTasks', () => {
  it('finds the tasks in a message and skips the greetings', () => {
    const drafts = readTasks(`Hi everyone,
Just a reminder that the CSE 3411 project proposal is due this Thursday at 11:59 pm.
Also, the midterm exam will be held next Sunday at 10am. Please bring your ID cards.
The lab quiz is on 15 December.
Thanks,
Dr. Rahman`, { now, locale: 'en-GB' });
    expect(drafts.map((draft) => draft.title)).toEqual(['Finish CSE 3411 project proposal', 'Midterm exam', 'Bring your ID cards', 'Lab quiz']);
    expect(new Date(drafts[0].due_at).getTime()).toBe(at(12, 10, 23, 59));
    expect(new Date(drafts[1].due_at).getTime()).toBe(at(12, 13, 10, 0));
  });

  it('reads a bulleted list, with [x] for done', () => {
    const drafts = readTasks('- buy milk\n- [x] call dad\n- pay rent friday\n* gym', { now });
    expect(drafts.map((draft) => [draft.title, draft.completed])).toEqual([['Buy milk', false], ['Call dad', true], ['Pay rent', false], ['Gym', false]]);
  });

  it('always reads one line as one task, and nothing from a greeting', () => {
    expect(readTasks('gym', { now }).map((draft) => draft.title)).toEqual(['Gym']);
    expect(readTasks('thanks', { now })).toEqual([]);
    expect(readTasks('   ', { now })).toEqual([]);
  });
});

describe('suggestStepsFor', () => {
  it('suggests steps for the kind of task', () => {
    expect(suggestStepsFor('Study for the chemistry final')).toMatchObject({ type: 'exam', steps: TASK_TYPES.exam.steps });
    expect(suggestStepsFor('Pay the water bill').type).toBe('bill');
    expect(suggestStepsFor('Apply for a job at Google').type).toBe('job');
  });

  it('leaves out steps the task already has', () => {
    const { steps } = suggestStepsFor('Pay the water bill', '', ['check the due date']);
    expect(steps).not.toContain('Check the due date');
    expect(steps).toHaveLength(TASK_TYPES.bill.steps.length - 1);
  });

  it('falls back to general steps when it can’t tell', () => {
    expect(suggestStepsFor('xyz qwerty')).toMatchObject({ type: null, steps: GENERIC_STEPS });
  });
});
