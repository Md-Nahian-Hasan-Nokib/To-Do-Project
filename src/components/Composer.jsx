import { forwardRef, useState } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import ReminderFields from './ReminderFields';
import { reminderColumns } from '../lib/reminders';

const PRIORITY_OPTIONS = [{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }];

/**
 * The "add a task" form. It owns its draft state, validates it, and hands a ready-to-save task to
 * `onAdd`, which resolves to true when the task was accepted (then the form resets).
 */
const Composer = forwardRef(function Composer({ placeholder, defaultReminderChoice, settings, email, onOpenSettings, onAdd, onInvalid, assignees, userId }, inputRef) {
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

  // Until the user picks a reminder, a task with a due time gets their default reminder.
  const reminder = reminderPick ?? (dueAt ? defaultReminderChoice : 'none');
  const hasOptions = Boolean(assignedTo || dueAt || category || notes || priority !== 'normal' || repeatRule !== 'none' || reminderPick !== null);
  const resetDetails = () => { setAssignedTo(''); setDueAt(''); setPriority('normal'); setCategory(''); setNotes(''); setRepeatRule('none'); setReminderPick(null); setReminderAt(''); setReminderChannel('default'); };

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
        title: trimmed, dueAt: dueAt ? new Date(dueAt).toISOString() : null, priority, category: category.trim(), notes: notes.trim(), repeatRule,
        reminder: reminderColumns(reminder, reminderAt, reminder === 'none' ? 'default' : reminderChannel),
        assignedTo: assignees && assignees.some((member) => member.user_id === assignedTo) ? assignedTo : null,
      });
      if (accepted) { setTitle(''); setExpanded(false); resetDetails(); }
    } finally { setBusy(false); }
  };

  return <form className={`composer ${expanded ? 'is-expanded' : ''}`} onSubmit={submit}>
    <div className="composer-line">
      <Plus size={19} className="composer-icon" aria-hidden="true" />
      <input ref={inputRef} aria-label="New task" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={placeholder} maxLength={160} />
      <kbd className="composer-kbd" aria-hidden="true">N</kbd>
      <button className={`button button-ghost composer-options ${hasOptions ? 'has-values' : ''}`} type="button" onClick={() => setExpanded((current) => !current)} aria-expanded={expanded} aria-controls="composer-options">
        <SlidersHorizontal size={16} aria-hidden="true" /><span>Details</span>{hasOptions && <span className="dot" aria-label="(set)" />}
      </button>
      <button className="button button-primary" type="submit" disabled={!title.trim() || busy}>{busy ? 'Adding…' : 'Add task'}</button>
    </div>
    {expanded && <div className="composer-fields" id="composer-options">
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
      {assignees && <div className="field">
        <label className="field-label" htmlFor="new-task-assignee">Assign to</label>
        <select id="new-task-assignee" value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)}>
          <option value="">Unassigned</option>
          {assignees.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === userId ? `Me (${member.email})` : member.email}</option>)}
        </select>
      </div>}
      <div className="field composer-wide">
        <label className="field-label" htmlFor="new-task-notes">Description <span className="field-label-count">Optional</span></label>
        <textarea id="new-task-notes" rows={2} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Context, links or instructions" />
      </div>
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
