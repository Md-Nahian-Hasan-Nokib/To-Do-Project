// A multinomial Naive Bayes text classifier, the classic model behind early spam filters.
// It learns how often each word appears in each label's examples, then picks the label that makes
// a new text's words most likely. Small, fast to train in the browser, and easy to explain.

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'in', 'on', 'at', 'by', 'with', 'my', 'our', 'your', 'me', 'i', 'we',
  'is', 'are', 'be', 'it', 'this', 'that', 'from', 'up', 'some', 'all', 'about', 'into', 'need', 'have', 'has',
  'আমার', 'আমাদের', 'এবং', 'ও', 'করে', 'জন্য', 'থেকে', 'একটা', 'একটি',
]);

const BANGLA = /[ঀ-৿]/;

// Light stemming so "exams", "studying" and "submitted" meet "exam", "study" and "submit".
function stem(token) {
  if (BANGLA.test(token)) return token.length > 3 ? token.replace(/(?:ের|এর|কে|তে|টা|টি|গুলো|র|য়|ে)$/u, '') : token;
  if (token.length <= 4) return token;
  return token.replace(/(?:ies)$/, 'y').replace(/(?:ing|ed|es|s)$/, '').replace(/(.)\1$/, '$1');
}

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [])
    .filter((token) => !STOP_WORDS.has(token) && !/^\d+$/.test(token))
    .map(stem)
    .filter((token) => token.length > 1);
}

/**
 * Trains on [{ text, label }] examples. Returns a model with predict(text) -> { label, confidence,
 * scores } where confidence is the probability of the winning label (0-1), or null when the text
 * has no word the model has seen.
 */
export function trainNaiveBayes(examples, { smoothing = 1 } = {}) {
  const labels = [...new Set(examples.map((example) => example.label))];
  const wordCounts = Object.fromEntries(labels.map((label) => [label, new Map()]));
  const totals = Object.fromEntries(labels.map((label) => [label, 0]));
  const vocabulary = new Set();
  for (const { text, label } of examples) {
    for (const token of tokenize(text)) {
      wordCounts[label].set(token, (wordCounts[label].get(token) || 0) + 1);
      totals[label] += 1;
      vocabulary.add(token);
    }
  }
  const vocabularySize = vocabulary.size;

  return {
    labels,
    vocabularySize,
    predict(text) {
      const tokens = tokenize(text).filter((token) => vocabulary.has(token));
      if (!tokens.length) return null;
      // Equal priors: every label starts as likely as the others, whatever its number of examples.
      const logScores = labels.map((label) => tokens.reduce(
        (sum, token) => sum + Math.log(((wordCounts[label].get(token) || 0) + smoothing) / (totals[label] + smoothing * vocabularySize)),
        0,
      ));
      const best = Math.max(...logScores);
      const weights = logScores.map((score) => Math.exp(score - best));
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      const scores = labels.map((label, index) => ({ label, probability: weights[index] / total })).sort((a, b) => b.probability - a.probability);
      return { label: scores[0].label, confidence: scores[0].probability, scores };
    },
  };
}

/** Share of held-out examples the model labels correctly. */
export function accuracy(model, examples) {
  const correct = examples.filter(({ text, label }) => model.predict(text)?.label === label).length;
  return examples.length ? correct / examples.length : 0;
}
