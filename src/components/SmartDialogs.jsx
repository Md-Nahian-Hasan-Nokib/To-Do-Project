import { useCallback, useEffect, useRef, useState } from 'react';
import { Brain, CalendarClock, CalendarSync, Check, FileText, RefreshCw } from 'lucide-react';
import Dialog from './Dialog';
import { builtInAssistant } from '../lib/aiApi';
import { clearCorrections, readCorrections } from '../lib/aiMemory';
import { formatDueDate, formatTime, localDateKey } from '../lib/taskUtils';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** The latest version of a callback, for effects that should run on opening only, not on every change. */
function useLatest(callback) {
  const ref = useRef(callback);
  useEffect(() => { ref.current = callback; });
  return ref;
}
const engineNote = (engine) => (engine === 'gemini' ? 'Made with Google Gemini.' : 'Made by the built-in assistant, in your browser.');

// --- Plan my day ---------------------------------------------------------------------------------

const planKey = (userId, scope, day) => `daylight-plan:${userId}:${scope}:${day}`;
function readPlan(key) {
  try { const value = JSON.parse(window.localStorage.getItem(key) || 'null'); return value && Array.isArray(value.items) ? value : null; } catch { return null; }
}

/**
 * Today's plan: the most urgent open tasks in order, with times that fit before the evening.
 * The plan is kept in this browser for the rest of the day. Tasks in it without a due date can
 * be given the planned time as their due date.
 */
export function PlanDialog({ open, onClose, tasks, assistant, userId, scope, now, onSetTimes }) {
  const key = planKey(userId, scope, localDateKey(now));
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const makePlan = useCallback(async () => {
    setBusy(true); setError('');
    let result;
    try { result = await assistant.planDay(tasks, { now: new Date() }); } catch { result = { error: 'The plan couldn’t be made. Try again.' }; }
    setBusy(false);
    if (result.error) { setError(result.error); return; }
    const saved = {
      engine: result.note ? 'local' : assistant.engine, note: result.note || '',
      items: result.items.map((item) => ({ id: item.task.id, start: item.start.toISOString(), end: item.end.toISOString(), minutes: item.minutes, reason: item.reason })),
      leftovers: (result.leftovers || []).map((item) => ({ id: item.task.id, reason: item.reason })),
    };
    try { window.localStorage.setItem(key, JSON.stringify(saved)); } catch { /* Shown, just not kept. */ }
    setPlan(saved);
  }, [assistant, tasks, key]);

  // Plan once per opening (or show today's saved plan), not again on every task change.
  const latestMakePlan = useLatest(makePlan);
  useEffect(() => {
    if (!open) return undefined;
    const saved = readPlan(key);
    const timer = window.setTimeout(() => { if (saved) setPlan(saved); else latestMakePlan.current(); }, 0);
    return () => window.clearTimeout(timer);
  }, [open, key, latestMakePlan]);

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const items = (plan?.items || []).map((item) => ({ ...item, task: byId.get(item.id) })).filter((item) => item.task);
  const leftovers = (plan?.leftovers || []).map((item) => ({ ...item, task: byId.get(item.id) })).filter((item) => item.task && !item.task.completed);
  const undated = items.filter((item) => !item.task.due_at && !item.task.completed);

  return <Dialog open={open} onClose={onClose} busy={busy} size="wide" labelledBy="plan-dialog-title" title="Plan my day" icon={<CalendarClock size={19} aria-hidden="true" />}
    description="The most urgent work first, in an order that fits the rest of today. Nothing changes unless you choose to.">
    {busy && <p className="field-note" role="status">Planning…</p>}
    {error && <p className="form-message is-error" role="alert">{error}</p>}
    {!busy && plan && (items.length ? <ol className="plan-list" aria-label="Today’s plan">
      {items.map((item) => <li key={item.id} className={item.task.completed ? 'is-complete' : ''}>
        <span className="plan-time">{formatTime(item.start)}–{formatTime(item.end)}</span>
        <span className="plan-title">{item.task.completed && <Check size={14} aria-label="Done" />}{item.task.title}</span>
        {item.reason && <span className="plan-reason">{item.reason}</span>}
      </li>)}
    </ol> : <p className="field-note">Nothing urgent today. Enjoy the free time, or pick something from your list.</p>)}
    {!busy && leftovers.length > 0 && <p className="field-note">Didn’t fit today: {leftovers.map((item) => `“${item.task.title}”`).join(', ')}.</p>}
    {!busy && plan && <p className="field-note">{plan.note ? `Gemini wasn’t available (${plan.note}), so the built-in assistant made this plan.` : engineNote(plan.engine)}</p>}
    <div className="dialog-actions">
      <button type="button" className="button button-ghost" onClick={makePlan} disabled={busy}><RefreshCw size={15} aria-hidden="true" />Make a new plan</button>
      {undated.length > 0 && <button type="button" className="button button-quiet" disabled={busy} onClick={() => onSetTimes(undated.map((item) => ({ task: item.task, due_at: item.end })))}>
        Use the planned times as due dates ({undated.length})
      </button>}
      <button type="button" className="button button-primary" onClick={onClose}>Done</button>
    </div>
  </Dialog>;
}

// --- Catch up on overdue tasks -------------------------------------------------------------------

/** New dates for overdue tasks, a few per day, shown for the person to confirm. */
export function CatchUpDialog({ open, onClose, overdue, now, onApply }) {
  const [perDay, setPerDay] = useState(3);
  const [plan, setPlan] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    builtInAssistant().then((assistant) => {
      if (!active) return;
      if (!assistant) { setError('The built-in assistant couldn’t load. Check your connection, then try again.'); return; }
      setError('');
      setPlan(assistant.catchUpPlan(overdue, { now: new Date(), perDay }));
    });
    return () => { active = false; };
  }, [open, overdue, perDay]);

  const apply = async () => { setBusy(true); await onApply(plan); setBusy(false); };
  return <Dialog open={open} onClose={onClose} busy={busy} size="wide" labelledBy="catch-up-title" title="Catch up on overdue tasks" icon={<CalendarSync size={19} aria-hidden="true" />}
    description="Spread the overdue tasks over the coming days, most important first, so no day is overloaded. Each keeps its time of day, and its reminder moves with it.">
    <label className="field catch-up-per-day">
      <span className="field-label">Tasks per day</span>
      <select value={perDay} onChange={(event) => setPerDay(Number(event.target.value))}>{[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}</select>
    </label>
    {error && <p className="form-message is-error" role="alert">{error}</p>}
    <ul className="plan-list" aria-label="New due dates">
      {plan.map((item) => <li key={item.task.id}>
        <span className="plan-title">{item.task.title}</span>
        <span className="plan-reason">{formatDueDate(item.task.due_at, now)} → <strong>{formatDueDate(item.due_at, now)}</strong></span>
      </li>)}
    </ul>
    <div className="dialog-actions">
      <button type="button" className="button button-ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="button button-primary" onClick={apply} disabled={busy || !plan.length}>{busy ? 'Moving…' : `Reschedule ${plural(plan.length, 'task')}`}</button>
    </div>
  </Dialog>;
}

// --- Space summary -------------------------------------------------------------------------------

/** A short status update for a shared space, from Gemini or the built-in assistant. */
export function SpaceSummaryDialog({ open, onClose, spaceName, engine, summarize }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    let next;
    try { next = await summarize(); } catch { next = { error: 'The summary couldn’t be made. Try again.' }; }
    setResult(next); setBusy(false);
  }, [summarize]);
  const latestRun = useLatest(run);
  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => latestRun.current(), 0);
    return () => window.clearTimeout(timer);
  }, [open, latestRun]);

  return <Dialog open={open} onClose={onClose} busy={busy} labelledBy="space-summary-title" title={`How “${spaceName}” is doing`} icon={<FileText size={19} aria-hidden="true" />}>
    {busy && <p className="field-note" role="status">Summarising…</p>}
    {!busy && result?.error && <p className="form-message is-error" role="alert">{result.error}</p>}
    {!busy && result?.lines && <div className="space-summary">{result.lines.map((line) => <p key={line}>{line}</p>)}</div>}
    {!busy && result?.lines && <p className="field-note">{engineNote(engine)}{engine === 'gemini' ? ' Task titles, dates and member names in this space were sent to Google to write it.' : ''}</p>}
    <div className="dialog-actions">
      <button type="button" className="button button-ghost" onClick={run} disabled={busy}><RefreshCw size={15} aria-hidden="true" />Refresh</button>
      <button type="button" className="button button-primary" onClick={onClose}>Done</button>
    </div>
  </Dialog>;
}

// --- AI insights ---------------------------------------------------------------------------------

const percent = (value) => `${Math.round(value * 100)}%`;

/** Which AI is in use, how accurate the built-in models are, and what they learned from you. */
export function InsightsDialog({ open, onClose, engine, userId, onReset }) {
  const [report, setReport] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const assistant = await builtInAssistant();
    if (!assistant) { setFailed(true); return; }
    setFailed(false);
    setReport(assistant.modelReport(readCorrections(userId)));
  }, [userId]);
  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(load, 0);
    return () => window.clearTimeout(timer);
  }, [open, load]);
  const reset = () => { clearCorrections(userId); onReset?.(); load(); };

  return <Dialog open={open} onClose={onClose} labelledBy="ai-insights-title" title="AI assistant" icon={<Brain size={19} aria-hidden="true" />}
    description={engine === 'gemini' ? 'Google Gemini answers the AI buttons, with the built-in assistant as a backup when it can’t.' : 'The built-in assistant answers the AI buttons. It runs in your browser: free, offline and private.'}>
    {failed && <p className="form-message is-error" role="alert">The built-in assistant couldn’t load. Check your connection, then try again.</p>}
    {report && <dl className="insights">
      <div><dt>Category accuracy</dt><dd>{percent(report.categoryAccuracy)} on tasks it never saw in training</dd></div>
      <div><dt>Task-type accuracy</dt><dd>{percent(report.taskTypeAccuracy)} (used for suggested steps, time estimates and reminders)</dd></div>
      <div><dt>Learned from you</dt><dd>{report.personalExamples
        ? `${plural(report.personalExamples, 'task')} you gave a category${report.learnedCategories.length ? `: ${report.learnedCategories.slice(0, 8).join(', ')}${report.learnedCategories.length > 8 ? '…' : ''}` : ''}`
        : 'Nothing yet. Each time you choose a category for a task, it learns your categories.'}</dd></div>
      {report.personalAccuracy != null && <div><dt>With what it learned</dt><dd>{percent(report.personalAccuracy)} on the same standard tests</dd></div>}
    </dl>}
    <p className="field-note">What it learns from you stays in this browser and is never sent anywhere.</p>
    <div className="dialog-actions">
      <button type="button" className="button button-ghost" onClick={reset} disabled={!report?.personalExamples}>Forget what it learned</button>
      <button type="button" className="button button-primary" onClick={onClose}>Done</button>
    </div>
  </Dialog>;
}
