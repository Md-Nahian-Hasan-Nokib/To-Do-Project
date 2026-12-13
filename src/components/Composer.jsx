import { forwardRef, useMemo, useState } from 'react';
import { Mic, MicOff, Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import ReminderFields from './ReminderFields';
import { reminderColumns } from '../lib/reminders';
import { ESTIMATE_OPTIONS, estimateLabel, formatDueDate, toLocalDateTime } from '../lib/taskUtils';
import { findDuplicate } from '../lib/duplicates';
import { suggestAssignee } from '../lib/workload';
import useVoiceInput, { readVoiceLang, VOICE_LANG_KEY, VOICE_LANGUAGES } from '../hooks/useVoiceInput';

const PRIORITY_OPTIONS = [{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }];
const REMINDER_WORDS = { 0: 'at the deadline', 5: '5 minutes before', 15: '15 minutes before', 30: '30 minutes before', 60: '1 hour before', 1440: '1 day before' };

/**
 * The "add a task" form. It owns its draft state, validates it, and hands a ready-to-save task to
 * `onAdd`, which resolves to true when the task was accepted (then the form resets).
 */
// With `ai` ({ read(text), onManyTasks(drafts) }), a "Fill with AI" button reads the typed text: one task fills
// the form for the person to check, several open the import preview.
// `existingTasks` (the open list) lets it warn about a task that's already there; `onShowTask`
// opens that one. `showEstimate` adds the time estimate (needs the latest schema.sql).
const Composer = forwardRef(function Composer({ placeholder, defaultReminderChoice, settings, email, onOpenSettings, onAdd, onInvalid, assignees, userId, ai, existingTasks = [], onShowTask, showEstimate = false }, inputRef) {
  const [title, setTitle] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [priority, setPriority] = useState('normal');
  const [category, setCategory] = useState('');
  const [repeatRule, setRepeatRule] = useState('none');
  const [notes, setNotes] = useState('');
  const [reminderPick, setReminderPick] = useState(null);
  const [reminderAt, setReminderAt] = useState('');
  const [reminderChannel, setReminderChannel] = useState('default');
  const [assignedTo, setAssignedTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiFilled, setAiFilled] = useState(false);
  const [aiCategory, setAiCategory] = useState(null);
  const [aiReminder, setAiReminder] = useState(null);
  const [estimate, setEstimate] = useState('');
  const [voiceLang, setVoiceLang] = useState(readVoiceLang);
  const voice = useVoiceInput((spoken) => { setTitle((current) => (current.trim() ? `${current.trim()} ${spoken}` : spoken).slice(0, 160)); inputRef?.current?.focus(); });
  const chooseVoiceLang = (lang) => { setVoiceLang(lang); try { window.localStorage.setItem(VOICE_LANG_KEY, lang); } catch { /* Kept for this visit. */ } };

  // A task with nearly the same title that's still open.
  const duplicate = useMemo(() => (title.trim().length >= 4 ? findDuplicate(title, existingTasks) : null), [title, existingTasks]);
  // The member with the fewest open tasks, when the work isn't already even.
  const suggestion = useMemo(() => (assignees ? suggestAssignee(assignees, existingTasks) : null), [assignees, existingTasks]);

  // Until the user picks a reminder, a task with a due time gets their default reminder.
  const reminder = reminderPick ?? (dueAt ? defaultReminderChoice : 'none');
  const hasOptions = Boolean(assignedTo || dueAt || category || notes || steps.length || estimate || priority !== 'normal' || repeatRule !== 'none' || reminderPick !== null);
  const resetDetails = () => { setSteps([]); setAiFilled(false); setAiCategory(null); setAiReminder(null); setEstimate(''); setAssignedTo(''); setDueAt(''); setPriority('normal'); setCategory(''); setNotes(''); setRepeatRule('none'); setReminderPick(null); setReminderAt(''); setReminderChannel('default'); };

  const invalid = (message) => { onInvalid(message); setExpanded(true); };
  const submit = async (event) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    if (repeatRule !== 'none' && !dueAt) { invalid('Add a due date and time before setting a repeating schedule.'); return; }
    if (reminder === 'custom' && !reminderAt) { invalid('Choose when the custom reminder should be sent.'); return; }
    if (!['none', 'custom'].includes(reminder) && !dueAt) { invalid('Add a due date for this reminder, or choose a custom reminder time.'); return; }
    setBusy(true);
    try {
      const accepted = await onAdd({
        title: trimmed, dueAt: dueAt ? new Date(dueAt).toISOString() : null, priority, category: category.trim(), notes: notes.trim(), repeatRule, steps,
        reminder: reminderColumns(reminder, reminderAt, reminder === 'none' ? 'default' : reminderChannel),
        assignedTo: assignees && assignees.some((member) => member.user_id === assignedTo) ? assignedTo : null,
        estimateMinutes: showEstimate && estimate ? Number(estimate) : null,
        aiCategory,
      });
      if (accepted) { setTitle(''); setExpanded(false); resetDetails(); }
    } finally { setBusy(false); }
  };

  const fillWithAi = async () => {
    const text = title.trim();
    if (!text || aiBusy) return;
    setAiBusy(true);
    let result;
    try { result = await ai.read(text); } catch { result = { error: 'The AI assistant didn’t respond. Try again.' }; } finally { setAiBusy(false); }
    if (result.error) { onInvalid(result.error); return; }
    if (result.drafts.length > 1) { ai.onManyTasks(result.drafts); setTitle(''); return; }
    const [draft] = result.drafts;
    setTitle(draft.title); setDueAt(toLocalDateTime(draft.due_at)); setPriority(draft.priority); setCategory(draft.category); setNotes(draft.notes);
    setSteps(draft.subtasks.map((step) => step.title)); setAiFilled(true); setExpanded(true);
    setRepeatRule(draft.due_at && ['daily', 'weekly', 'monthly'].includes(draft.repeat_rule) ? draft.repeat_rule : 'none');
    setAiCategory(draft.category || '');
    if (showEstimate && ESTIMATE_OPTIONS.includes(draft.estimate_minutes)) setEstimate(String(draft.estimate_minutes));
    // A reminder that suits this kind of task (the day before an exam, just before a meeting),
    // unless the person keeps reminders off by default or already chose one.
    const lead = draft.suggested_reminder;
    if (draft.due_at && lead != null && REMINDER_WORDS[lead] && defaultReminderChoice !== 'none' && reminderPick === null) {
      setReminderPick(String(lead)); setAiReminder(lead);
    } else setAiReminder(null);
    inputRef?.current?.focus();
  };

  return <form className={`composer ${expanded ? 'is-expanded' : ''}`} onSubmit={submit}>
    <div className="composer-line">
      <Plus size={19} className="composer-icon" aria-hidden="true" />
      <input ref={inputRef} aria-label="New task" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={placeholder} maxLength={160} />
      <kbd className="composer-kbd" aria-hidden="true">N</kbd>
      {ai && <button className="button button-ghost composer-ai" type="button" onClick={fillWithAi} disabled={!title.trim() || aiBusy || busy} aria-label={aiBusy ? "Reading with AI" : "Fill with AI"}
        title={`Type something like “Submit lab report next Friday 5pm, important”, then let AI fill in the details. ${ai.engine === 'gemini' ? 'Uses Google Gemini.' : 'Built-in AI: free, and nothing leaves your browser.'}`}>
        <Sparkles size={16} aria-hidden="true" /><span>{aiBusy ? 'Reading…' : 'Fill with AI'}</span>
      </button>}
      {voice.supported && <button className={`icon-button composer-voice ${voice.listening ? 'is-listening' : ''}`} type="button"
        onClick={() => (voice.listening ? voice.stop() : voice.start(voiceLang))} aria-pressed={voice.listening}
        aria-label={voice.listening ? 'Stop listening' : 'Speak a task'} title={`Speak a task (${VOICE_LANGUAGES.find((option) => option.id === voiceLang)?.label}). Your browser turns speech into text.`}>
        {voice.listening ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
      </button>}
      <button className={`button button-ghost composer-options ${hasOptions ? 'has-values' : ''}`} type="button" onClick={() => setExpanded((current) => !current)} aria-expanded={expanded} aria-controls="composer-options">
        <SlidersHorizontal size={16} aria-hidden="true" /><span>Details</span>{hasOptions && <span className="dot" aria-label="(set)" />}
      </button>
      <button className="button button-primary" type="submit" disabled={!title.trim() || busy}>{busy ? 'Adding…' : 'Add task'}</button>
    </div>
    {voice.listening && <p className="composer-hint" role="status">Listening… say the task, like “submit lab report Friday 5pm”.</p>}
    {voice.error && <p className="composer-hint is-error" role="alert">{voice.error}</p>}
    {duplicate && <p className="composer-hint" role="status">
      Already on your list: “{duplicate.title}”{duplicate.due_at ? `, due ${formatDueDate(duplicate.due_at)}` : ''}.
      {onShowTask && <> <button type="button" className="text-button" onClick={() => onShowTask(duplicate)}>Show it</button></>}
    </p>}
    {expanded && <div className="composer-fields" id="composer-options">
      {aiFilled && <p className="composer-ai-note composer-wide" role="status"><Sparkles size={14} aria-hidden="true" />Filled in by AI. Check the details, then add the task.{aiReminder != null && ` Reminder set ${REMINDER_WORDS[aiReminder]}, as usual for this kind of task.`}</p>}
      <div className="field">
        <label className="field-label" htmlFor="new-task-due">Due date and time</label>
        <input id="new-task-due" type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} />
      </div>
      <div className="field">
        <span className="field-label" id="new-task-priority-label">Priority</span>
        <div className="segmented" role="group" aria-labelledby="new-task-priority-label">
          {PRIORITY_OPTIONS.map((option) => <button key={option.id} type="button" className={`priority-${option.id}`} aria-pressed={priority === option.id} onClick={() => setPriority(option.id)}>{option.label}</button>)}
        </div>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="new-task-category">Category</label>
        <input id="new-task-category" list="task-category-options" maxLength={32} value={category} onChange={(event) => setCategory(event.target.value)} placeholder="Type or choose" />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="new-task-repeat">Repeat</label>
        <select id="new-task-repeat" value={repeatRule} onChange={(event) => setRepeatRule(event.target.value)}><option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
      </div>
      {showEstimate && <div className="field">
        <label className="field-label" htmlFor="new-task-estimate">Time needed</label>
        <select id="new-task-estimate" value={estimate} onChange={(event) => setEstimate(event.target.value)}>
          <option value="">Not set</option>
          {ESTIMATE_OPTIONS.map((minutes) => <option key={minutes} value={minutes}>{estimateLabel(minutes)}</option>)}
        </select>
      </div>}
      {assignees && <div className="field">
        <label className="field-label" htmlFor="new-task-assignee">Assign to</label>
        <select id="new-task-assignee" value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)}>
          <option value="">Unassigned</option>
          {assignees.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === userId ? `Me (${member.email})` : member.email}{suggestion ? ` · ${suggestion.counts.get(member.user_id) || 0} open` : ''}</option>)}
        </select>
        {suggestion && assignedTo !== suggestion.member.user_id && <button type="button" className="text-button field-note" onClick={() => setAssignedTo(suggestion.member.user_id)}>
          Suggest: {suggestion.member.user_id === userId ? 'me' : suggestion.member.email} (fewest open tasks)
        </button>}
      </div>}
      {voice.supported && <div className="field">
        <label className="field-label" htmlFor="new-task-voice-lang">Voice language</label>
        <select id="new-task-voice-lang" value={voiceLang} onChange={(event) => chooseVoiceLang(event.target.value)}>
          {VOICE_LANGUAGES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </div>}
      <div className="field composer-wide">
        <label className="field-label" htmlFor="new-task-notes">Description <span className="field-label-count">Optional</span></label>
        <textarea id="new-task-notes" rows={2} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Context, links or instructions" />
      </div>
      {steps.length > 0 && <div className="field composer-wide">
        <span className="field-label">Steps <span className="field-label-count">{steps.length}</span></span>
        <ul className="subtask-list" aria-label="Steps for the new task">
          {steps.map((step, index) => <li key={`${index}-${step}`} className="subtask">
            <span>{step}</span>
            <button type="button" className="icon-button icon-button-sm" onClick={() => setSteps((current) => current.filter((_, position) => position !== index))} aria-label={`Remove step ${step}`}><X size={14} aria-hidden="true" /></button>
          </li>)}
        </ul>
      </div>}
      <div className="composer-reminder">
        {assignedTo && assignedTo !== userId && reminder !== 'none' && <p className="field-note">The reminder goes to the person you assign.</p>}
        <ReminderFields idPrefix="new-task" choice={reminder} onChoice={setReminderPick} customAt={reminderAt} onCustomAt={setReminderAt}
          channel={reminderChannel} onChannel={setReminderChannel} hasDue={Boolean(dueAt)} settings={settings} email={email} onOpenSettings={onOpenSettings} />
      </div>
      <button type="button" className="text-button composer-reset" onClick={resetDetails} disabled={!hasOptions}>Reset details</button>
    </div>}
  </form>;
});

export default Composer;
