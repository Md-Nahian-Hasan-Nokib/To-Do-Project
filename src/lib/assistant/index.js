// Daylight's built-in assistant. It runs entirely in the browser: free, private and offline.
//
//   understandTask(text)       one typed task -> title, due date, repeat, priority, category, steps
//   readTasks(text)            a pasted message, email or list -> several tasks
//   suggestStepsFor(title)     steps for a task, from the task-type model's templates
//   planDay(tasks)             an order for today's work that fits the time left (planner.js)
//   catchUpPlan(overdue)       new dates that spread overdue tasks over the coming days
//   summarizeSpace(tasks)      a few sentences on how a shared space is doing
//   modelReport(examples)      how accurate the models are, for the AI insights dialog
//
// Dates and times come from rules (dateParser.js); category and task type come from two Naive Bayes
// models (models.js) trained on the examples in trainingData.js when this module loads. A third
// model also learns from the categories the person chose themselves, when they have any.

import { parseWhen } from './dateParser';
import { accuracy } from './naiveBayes';
import { categoryModel, hintsFor, personalCategoryModel, TASK_TYPE_CONFIDENCE, taskTypeModel } from './models';
import { GENERIC_STEPS, TASK_TYPES } from './trainingData';
import { HELD_OUT_CATEGORIES, HELD_OUT_TASK_TYPES } from './heldOut';

export { categoryModel, taskTypeModel, hintsFor, minutesFor, taskTypeOf } from './models';
export { catchUpPlan, planDay, summarizeSpace } from './planner';

// Below this, the assistant leaves the category empty instead of guessing.
const CATEGORY_CONFIDENCE = 0.6;
const MAX_TASKS = 50;

// Words that mark priority. They are taken out of the title.
const HIGH_PRIORITY = /(?<![\p{L}\p{M}])(?:urgent(?:ly)?|asap|a\.s\.a\.p\.?|important|high\s+priority|top\s+priority|critical|p1|জরুরি|জরুরী|খুব\s+গুরুত্বপূর্ণ|গুরুত্বপূর্ণ|এখনই)(?![\p{L}\p{M}])|!{2,}/giu;
const LOW_PRIORITY = /(?<![\p{L}\p{M}])(?:low\s+priority|no\s+rush|not\s+urgent|someday|whenever|if\s+(?:i\s+have\s+)?time|p4|সময়\s+পেলে)(?![\p{L}\p{M}])/giu;
// Openers that aren't part of the task itself.
const LEAD_INS = /^(?:(?:hi|hello|hey|dear)\s+(?:all|everyone|guys|team|class)?[,!.:]?\s*|(?:just\s+)?(?:a\s+)?(?:quick\s+)?reminder(?:\s+that|:)?\s*|fyi[,:]?\s*|note(?:\s+that)?[,:]?\s*|please\s+note(?:\s+that)?[,:]?\s*|also[,:]?\s*|and\s+|then\s+|so\s+|ok(?:ay)?[,:]?\s*|please\s+|pls\s+|(?:can|could)\s+you\s+(?:please\s+)?|(?:i\s+)?(?:need|have|got)\s+to\s+|i\s+must\s+|i\s+should\s+|must\s+|remind\s+me\s+to\s+|remember\s+to\s+|don'?t\s+forget\s+to\s+|do\s+not\s+forget\s+to\s+|to\s*do[:\s]+|task[:\s]+)+/iu;
// Leftover joining words at the edges once dates are removed: "Submit report by" -> "Submit report".
const TRAILING_JOINERS = /[\s,;:–—-]+(?:by|on|at|due|before|until|till|for|from|this|next|the|in|of|around|about|within|এর\s+মধ্যে|মধ্যে|এর|এ)?\s*$/iu;
const LEADING_JOINERS = /^\s*(?:[,;:–—-]+|(?:by|on|at|due|before|until|till|from)\s+)/iu;
const GREETING_ONLY = /^(?:hi|hello|hey|dear\b.*|thanks?(?:\s+you)?(?:\s+all)?|thank\s+you.*|regards.*|best(?:\s+regards)?.*|cheers.*|ok(?:ay)?|good\s+(?:morning|afternoon|evening|night).*|ধন্যবাদ.*|সবাইকে.*|আসসালামু\s+আলাইকুম.*|সালাম.*)[.!,]*$/iu;
const ACTION_HINT = /(?<![\p{L}\p{M}])(?:submit|finish|complete|bring|send|call|buy|pay|prepare|study|read|write|attend|book|meet|email|reply|clean|fix|register|apply|upload|print|collect|return|renew|practice|revise|review|check|join|go|visit|cook|order|deadline|due|need\s+to|have\s+to|must|don'?t\s+forget|remember|জমা|দিতে|করতে|কিনতে|পড়তে|যেতে|আনতে|পাঠাতে)(?![\p{L}\p{M}])/iu;

// The model's labels, matched to the categories this person already uses.
const CATEGORY_SYNONYMS = {
  Learning: ['learning', 'study', 'studies', 'university', 'uni', 'class', 'school', 'college', 'education', 'course', 'courses'],
  Work: ['work', 'job', 'office', 'career'],
  Health: ['health', 'fitness', 'gym', 'medical'],
  Shopping: ['shopping', 'groceries', 'errands', 'buy'],
  Finance: ['finance', 'money', 'bills', 'payments', 'budget'],
  Home: ['home', 'house', 'household', 'chores', 'family'],
  Personal: ['personal', 'life', 'family', 'friends', 'self'],
};

function categoryFor(text, categories, personal) {
  const model = personalCategoryModel(personal) || categoryModel;
  const prediction = model.predict(text);
  if (!prediction || prediction.confidence < CATEGORY_CONFIDENCE) return '';
  const synonyms = CATEGORY_SYNONYMS[prediction.label] || [prediction.label.toLowerCase()];
  return categories.find((category) => synonyms.includes(category.trim().toLowerCase())) || prediction.label;
}

const capitalise = (text) => text.charAt(0).toLocaleUpperCase() + text.slice(1);
const squash = (text) => text.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();

function cleanTitle(text, source = text) {
  let title = squash(text);
  for (let pass = 0; pass < 4; pass += 1) {
    const before = title;
    title = title.replace(LEAD_INS, '').replace(LEADING_JOINERS, '').replace(TRAILING_JOINERS, '').replace(/[\s,;:.!]+$/u, '');
    title = squash(title.replace(/\(\s*\)/g, ''));
    if (title === before) break;
  }
  // Once the date is gone, sentences from messages end in a verb: "The assignment is (due Friday)",
  // "The midterm will be held (on Sunday)". Keep the thing; a deadline makes it "Finish ...".
  const statement = title.match(/^(?:the\s+|our\s+|my\s+|your\s+)?(.+?)\s+(?:is|are|was|will\s+be(?:\s+held)?|(?:must|should)\s+be\s+submitted)(?:\s+due)?$/i);
  if (statement) title = /\b(?:due|deadline|submi)/i.test(source) ? `Finish ${statement[1]}` : statement[1];
  return capitalise(title).slice(0, 160);
}

/**
 * Understands one task written in plain words.
 * Returns a draft { title, due_at, priority, category, notes, completed, subtasks, repeat_rule, series_id }.
 */
export function understandTask(text, { now = new Date(), categories = [], locale, personal } = {}) {
  let source = String(text || '').trim();
  let steps = [];
  // "Plan trip: book hotel, buy tickets, pack" -> steps
  const list = source.match(/^(.{3,}?):\s*(.+)$/u);
  if (list && /[,;]|\s(?:and|এবং)\s/u.test(list[2])) {
    const parts = list[2].split(/\s*(?:[,;]|\s(?:and|then|এবং)\s)\s*/u).map((part) => squash(part)).filter(Boolean);
    if (parts.length >= 2) { source = list[1]; steps = parts.slice(0, 20).map((part) => capitalise(part).slice(0, 160)); }
  }

  let priority = 'normal';
  if (HIGH_PRIORITY.test(source)) priority = 'high';
  else if (LOW_PRIORITY.test(source)) priority = 'low';
  HIGH_PRIORITY.lastIndex = 0; LOW_PRIORITY.lastIndex = 0;
  const withoutPriority = source.replace(HIGH_PRIORITY, ' ').replace(LOW_PRIORITY, ' ');

  const when = parseWhen(withoutPriority, now, locale ? { locale } : undefined);
  let remaining = withoutPriority;
  for (const [start, end] of [...when.spans].reverse()) remaining = `${remaining.slice(0, start)} ${remaining.slice(end)}`;
  let title = cleanTitle(remaining, withoutPriority);
  if (!title) title = cleanTitle(source) || capitalise(squash(source)).slice(0, 160);

  const hints = hintsFor(title);
  return {
    title,
    due_at: when.due ? when.due.toISOString() : null,
    priority,
    category: categoryFor(title, categories, personal),
    notes: '',
    completed: false,
    subtasks: steps.map((step) => ({ title: step, completed: false })),
    repeat_rule: when.due ? when.repeat : 'none',
    series_id: null,
    // Suggestions from the task's kind: how long it takes, and how early to remind (minutes).
    estimate_minutes: hints.type ? hints.minutes : null,
    suggested_reminder: hints.reminder,
  };
}

const BULLET = /^\s*(?:[-*+•▪◦]|\d+[.)]|\[[ xX]\])\s+/u;

/**
 * Finds the tasks in a pasted message, email, outline or list. One short line is read as one task.
 * Returns task drafts (see understandTask), or [] when nothing looks like a task.
 */
export function readTasks(text, options = {}) {
  const source = String(text || '').trim();
  if (!source) return [];
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const single = lines.length === 1 && !/[.!?।]\s+\S/u.test(lines[0]);
  if (single) return GREETING_ONLY.test(lines[0]) ? [] : [understandTask(lines[0], options)];

  const segments = lines.flatMap((line) => {
    const bulleted = BULLET.test(line);
    const done = /^\s*(?:[-*+]\s+)?\[[xX]\]/.test(line);
    const body = line.replace(BULLET, '').replace(/^\[[ xX]\]\s*/, '');
    // Long lines can hold several sentences, each a possible task.
    return body.split(/(?<=[.!?।])\s+/u).map((sentence) => ({ text: sentence.trim(), bulleted, done }));
  });

  const drafts = [];
  for (const segment of segments) {
    const plain = segment.text.replace(/[.!?।]+$/u, '').trim();
    if (plain.length < 3 || GREETING_ONLY.test(plain) || /^#{1,6}\s/.test(plain)) continue;
    const draft = understandTask(plain, options);
    const looksLikeTask = segment.bulleted || Boolean(draft.due_at) || draft.priority === 'high' || ACTION_HINT.test(plain);
    if (!looksLikeTask || draft.title.length < 2) continue;
    drafts.push({ ...draft, completed: segment.done });
    if (drafts.length >= MAX_TASKS) break;
  }
  return drafts;
}

/**
 * Suggests steps for a task from the template of the task type the model predicts, leaving out
 * steps it already has. Returns { steps, type, confidence }.
 */
export function suggestStepsFor(title, notes = '', existing = []) {
  const prediction = taskTypeModel.predict(`${title} ${notes}`);
  const confident = prediction && prediction.confidence >= TASK_TYPE_CONFIDENCE;
  const template = confident ? TASK_TYPES[prediction.label].steps : GENERIC_STEPS;
  const have = new Set(existing.map((step) => step.trim().toLowerCase()));
  return {
    steps: template.filter((step) => !have.has(step.toLowerCase())),
    type: confident ? prediction.label : null,
    confidence: prediction?.confidence ?? 0,
  };
}

/**
 * How the built-in models do on tasks they never saw in training, and what the person's own
 * examples teach the category model. For the AI insights dialog.
 */
export function modelReport(personal = []) {
  const own = personalCategoryModel(personal);
  return {
    categoryAccuracy: accuracy(categoryModel, HELD_OUT_CATEGORIES),
    taskTypeAccuracy: accuracy(taskTypeModel, HELD_OUT_TASK_TYPES),
    personalAccuracy: own ? accuracy(own, HELD_OUT_CATEGORIES) : null,
    personalExamples: Array.isArray(personal) ? personal.length : 0,
    learnedCategories: [...new Set((personal || []).map((example) => example.label))].sort(),
  };
}
