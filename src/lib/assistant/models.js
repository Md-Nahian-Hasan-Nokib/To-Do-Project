// The built-in assistant's two Naive Bayes models, trained on trainingData.js when this module
// loads, plus the person's own model, trained on categories they chose themselves.

import { trainNaiveBayes } from './naiveBayes';
import { CATEGORY_EXAMPLES, DEFAULT_TASK_MINUTES, TASK_TYPE_EXAMPLES, TASK_TYPE_HINTS } from './trainingData';

// Smoothing 0.1 was chosen on the held-out tasks in heldOut.js: the same accuracy as 1, with
// confidence that separates right answers (about 0.9 on average) from wrong ones.
export const categoryModel = trainNaiveBayes(CATEGORY_EXAMPLES, { smoothing: 0.1 });
export const taskTypeModel = trainNaiveBayes(TASK_TYPE_EXAMPLES, { smoothing: 0.1 });

// Below this, a task's type is treated as unknown.
export const TASK_TYPE_CONFIDENCE = 0.5;

/** The task's kind (exam, bill, meeting…) when the model is fairly sure, otherwise null. */
export function taskTypeOf(text) {
  const prediction = taskTypeModel.predict(text);
  return prediction && prediction.confidence >= TASK_TYPE_CONFIDENCE ? prediction.label : null;
}

/** Typical minutes of work and reminder lead time for a task, from its kind. */
export function hintsFor(text) {
  const type = taskTypeOf(text);
  return type ? { type, ...TASK_TYPE_HINTS[type] } : { type: null, minutes: DEFAULT_TASK_MINUTES, reminder: null };
}

/** Minutes a task should take: its own estimate, or the typical time for its kind. */
export const minutesFor = (task) => task.estimate_minutes || hintsFor(`${task.title} ${task.notes || ''}`).minutes;

// The person's own examples count this many times as much as a built-in one.
const PERSONAL_WEIGHT = 3;
let personal = { key: '', model: null };

/**
 * A category model that has also learned from the person's own choices ({ text, label } examples,
 * kept in their browser), or null when there are none. Retrained only when the examples change.
 */
export function personalCategoryModel(examples) {
  if (!Array.isArray(examples) || !examples.length) return null;
  const key = `${examples.length}:${examples[examples.length - 1]?.at || ''}:${examples[0]?.text || ''}`;
  if (personal.key !== key) {
    const weighted = examples.flatMap(({ text, label }) => Array.from({ length: PERSONAL_WEIGHT }, () => ({ text, label })));
    personal = { key, model: trainNaiveBayes([...CATEGORY_EXAMPLES, ...weighted], { smoothing: 0.1 }) };
  }
  return personal.model;
}
