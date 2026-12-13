import { useState } from 'react';
import { Bell, BellOff, CalendarClock, CalendarPlus, Check, ChevronDown, Flag, ListChecks, NotebookText, Plus, Repeat, Sparkles, Tag, Timer, Trash2, X } from 'lucide-react';
import { DEFAULT_CATEGORIES, ESTIMATE_OPTIONS, estimateLabel, formatDueDate, isDueOn, isOverdue, localDateKey, personLabel, toLocalDateTime } from '../lib/taskUtils';
import { STATUS_LABELS, reminderChoice, reminderColumns, reminderSummary } from '../lib/reminders';
import ReminderFields from './ReminderFields';

const PRIORITIES = [{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }];
const REPEAT_LABEL = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };

export function TaskCheck({ task, onToggle, size = 'md' }) {
  return <button type="button" className={`task-check task-check-${size}`} onClick={() => onToggle(task)} aria-label={task.completed ? `Mark ${task.title} as in progress` : `Complete ${task.title}`} aria-pressed={task.completed}>
    <Check size={size === 'sm' ? 11 : 13} strokeWidth={3} aria-hidden="true" />
  </button>;
}

function DueControl({ task, due, now }) {
  if (due.editingId === task.id) {
    return <div className="due-editor">
      <input aria-label={`Due date and time for ${task.title}`} type="datetime-local" value={due.value} onChange={(event) => due.onChange(event.target.value)} autoFocus onKeyDown={(event) => { if (event.key === 'Escape') due.onCancel(); if (event.key === 'Enter') { event.preventDefault(); due.onSave(task); } }} />
      <button type="button" className="button button-primary button-sm" onClick={() => due.onSave(task)} disabled={due.savingId === task.id}>{due.savingId === task.id ? 'Saving…' : 'Save'}</button>
      {task.due_at && <button type="button" className="button button-ghost button-sm" onClick={() => due.onSave(task, '')} disabled={due.savingId === task.id}>Remove date</button>}
      <button type="button" className="icon-button icon-button-sm" onClick={due.onCancel} aria-label="Cancel date change"><X size={15} aria-hidden="true" /></button>
    </div>;
  }
  const overdue = isOverdue(task, now);
  const today = task.due_at && isDueOn(task, localDateKey(now));
  return <button type="button" className={`due-chip ${task.due_at ? 'has-date' : 'no-date'} ${overdue ? 'is-overdue' : ''} ${today && !overdue ? 'is-today' : ''}`} onClick={() => due.onEdit(task)} aria-label={task.due_at ? `Change due date for ${task.title}` : `Set due date for ${task.title}`}>
    {task.due_at ? <CalendarClock size={14} aria-hidden="true" /> : <CalendarPlus size={14} aria-hidden="true" />}
    <span>{task.due_at ? formatDueDate(task.due_at, now) : 'Add date'}</span>
  </button>;
}

const formatWhen = (value) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function deliveryLine(item) {
  const via = item.channel === 'sms' ? 'SMS' : 'Email';
  if (item.status === 'sent') return `${via} sent ${formatWhen(item.sent_at || item.scheduled_at)}${item.recipient ? ` to ${item.recipient}` : ''}`;
  if (item.status === 'failed') return `${via} not delivered: ${item.last_error || 'unknown error'}`;
  if (item.status === 'processing') return `${via} sending now`;
  if (item.attempt_count > 0) return `${via} retrying after a failed attempt`;
  return `${via} scheduled for ${formatWhen(item.scheduled_at)}`;
}

function TaskReminder({ task, reminders }) {
  const [choice, setChoice] = useState(() => reminderChoice(task));
  const [customAt, setCustomAt] = useState(() => toLocalDateTime(task.reminder_at));
  const [channel, setChannel] = useState(task.reminder_channel || 'default');
  const [saving, setSaving] = useState(false);
  const saved = { choice: reminderChoice(task), customAt: toLocalDateTime(task.reminder_at), channel: task.reminder_channel || 'default' };
  const dirty = choice !== saved.choice || channel !== saved.channel || (choice === 'custom' && customAt !== saved.customAt);
  const invalid = choice === 'custom' && !customAt;
  const history = (reminders.byTask.get(task.id) || []).filter((item) => item.status !== 'cancelled').slice(0, 4);

  const save = async () => {
    setSaving(true);
    await reminders.onSave(task, reminderColumns(choice, customAt, choice === 'none' ? 'default' : channel));
    setSaving(false);
  };

  return <div className="task-reminder">
    <ReminderFields idPrefix={`task-${task.id}`} choice={choice} onChoice={setChoice} customAt={customAt} onCustomAt={setCustomAt} channel={channel} onChannel={setChannel}
      hasDue={Boolean(task.due_at)} settings={reminders.settings} email={reminders.email} onOpenSettings={reminders.onOpenSettings} />
    {dirty && <button type="button" className="button button-primary button-sm" onClick={save} disabled={saving || invalid}>{saving ? 'Saving…' : choice === 'none' ? 'Turn off reminder' : 'Save reminder'}</button>}
    {history.length > 0 && <ul className="reminder-history" aria-label="Reminder delivery">
      {history.map((item) => <li key={item.id} className={`status-${item.status}`}><span className="visually-hidden">{STATUS_LABELS[item.status]}: </span>{deliveryLine(item)}</li>)}
    </ul>}
  </div>;
}

function SpaceFields({ task, space }) {
  const inSpace = Boolean(task.workspace_id);
  const canMove = !task.user_id || task.user_id === space.userId;
  const targets = [
    ...(inSpace ? [{ id: 'personal', name: 'Personal (only you)' }] : []),
    ...space.spaces.filter((item) => item.id !== task.workspace_id).map((item) => ({ id: item.id, name: item.name })),
  ];
  const assigneeKnown = !task.assigned_to || space.members.some((member) => member.user_id === task.assigned_to);
  return <>
    {inSpace && space.canAssign && <label className="field">
      <span className="field-label">Assigned to</span>
      <select aria-label={`Assignee for ${task.title}`} value={task.assigned_to || ''} onChange={(event) => space.onAssign(task, event.target.value || null)}>
        <option value="">Unassigned</option>
        {space.members.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === space.userId ? `Me (${member.email})` : member.email}</option>)}
        {!assigneeKnown && <option value={task.assigned_to}>Former member</option>}
      </select>
    </label>}
    {targets.length > 0 && (canMove
      ? <label className="field">
        <span className="field-label">Move to</span>
        <select aria-label={`Move ${task.title}`} value="" onChange={(event) => { if (event.target.value) space.onRequestMove(task, event.target.value); }}>
          <option value="">Choose a list…</option>
          {targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
        </select>
      </label>
      : <p className="field-note">Only {personLabel(space.people.get(task.user_id), space.userId)} (who added this task) can move it.</p>)}
  </>;
}

// details.suggestSteps(title, notes, existing) is set when the AI assistant is available.
function SuggestSteps({ details }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const suggest = async () => {
    if (busy || !details.title.trim()) return;
    setBusy(true); setMessage(null);
    let result;
    try { result = await details.suggestSteps(details.title.trim(), details.notes.trim(), details.subtasks.map((item) => item.title)); }
    catch { result = { error: 'The AI assistant didn’t respond. Try again.' }; }
    finally { setBusy(false); }
    if (result.error) { setMessage({ error: true, text: result.error }); return; }
    details.setSubtasks((current) => [...current, ...result.steps.map((title) => ({ id: crypto.randomUUID(), title, completed: false }))]);
    setMessage({ error: false, text: `Added ${result.steps.length} suggested step${result.steps.length === 1 ? '' : 's'}. Remove any you don’t need, then save.` });
  };
  return <>
    <button type="button" className="text-button suggest-steps" onClick={suggest} disabled={busy || !details.title.trim()}>
      <Sparkles size={14} aria-hidden="true" />{busy ? 'Thinking…' : 'Suggest steps with AI'}
    </button>
    {message && <p className={`field-note${message.error ? ' is-error' : ''}`} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </>;
}

function TaskDetails({ task, details, organization, reminders, space }) {
  const doneSteps = details.subtasks.filter((item) => item.completed).length;
  const categoryValue = organization.categoryDraft ?? task.category ?? '';
  return <div className="task-details" id={`details-${task.id}`}>
    <div className="task-details-grid">
      <div className="task-details-main">
        <label className="field">
          <span className="field-label">Title {details.title.length > 140 && <span className="field-label-count">{details.title.length}/160</span>}</span>
          <input aria-label={`Title for ${task.title}`} maxLength={160} value={details.title} onChange={(event) => details.setTitle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); details.onSave(task); } }} aria-invalid={!details.title.trim() || undefined} />
          {!details.title.trim() && <span className="field-error" role="alert">A task needs a title.</span>}
        </label>
        <label className="field">
          <span className="field-label">Notes</span>
          <textarea aria-label={`Notes for ${task.title}`} maxLength={4000} value={details.notes} onChange={(event) => details.setNotes(event.target.value)} placeholder="Context, links or instructions" rows={3} />
        </label>
        <div className="field">
          <span className="field-label">Steps {details.subtasks.length > 0 && <span className="field-label-count">{doneSteps} of {details.subtasks.length} done</span>}</span>
          {details.subtasks.length > 0 && <ul className="subtask-list" aria-label="Subtasks">
            {details.subtasks.map((item) => <li key={item.id} className={`subtask ${item.completed ? 'is-done' : ''}`}>
              <label>
                <input type="checkbox" checked={Boolean(item.completed)} onChange={(event) => details.setSubtasks((current) => current.map((subtask) => subtask.id === item.id ? { ...subtask, completed: event.target.checked } : subtask))} />
                <span>{item.title}</span>
              </label>
              <button type="button" className="icon-button icon-button-sm" onClick={() => details.setSubtasks((current) => current.filter((subtask) => subtask.id !== item.id))} aria-label={`Remove subtask ${item.title}`}><X size={14} aria-hidden="true" /></button>
            </li>)}
          </ul>}
          <form className="subtask-form" onSubmit={(event) => { event.preventDefault(); const title = details.subtaskDraft.trim(); if (!title) return; details.setSubtasks((current) => [...current, { id: crypto.randomUUID(), title, completed: false }]); details.setSubtaskDraft(''); }}>
            <Plus size={15} aria-hidden="true" />
            <input aria-label="New subtask" value={details.subtaskDraft} onChange={(event) => details.setSubtaskDraft(event.target.value)} placeholder="Add a step" maxLength={160} />
            <button type="submit" className="button button-quiet button-sm" disabled={!details.subtaskDraft.trim()}>Add step</button>
          </form>
          {details.suggestSteps && <SuggestSteps key={task.id} details={details} />}
        </div>
      </div>
      <aside className="task-details-side">
        <div className="field">
          <span className="field-label" id={`priority-label-${task.id}`}>Priority</span>
          <div className="segmented segmented-sm" role="group" aria-labelledby={`priority-label-${task.id}`}>
            {PRIORITIES.map((option) => <button type="button" key={option.id} aria-pressed={(task.priority || 'normal') === option.id} className={`priority-${option.id}`} onClick={() => { if ((task.priority || 'normal') !== option.id) organization.onUpdate(task, { priority: option.id }); }}>{option.label}</button>)}
          </div>
        </div>
        <label className="field">
          <span className="field-label">Category</span>
          <input aria-label={`Category for ${task.title}`} list="task-category-options" maxLength={32} value={categoryValue} placeholder="None" onChange={(event) => organization.onCategoryDraft(event.target.value)} onBlur={(event) => organization.onCategoryBlur(task, event.target.value)} />
        </label>
        {organization.showEstimate && <label className="field">
          <span className="field-label">Time needed</span>
          <select aria-label={`Time needed for ${task.title}`} value={task.estimate_minutes || ''} onChange={(event) => organization.onUpdate(task, { estimate_minutes: event.target.value ? Number(event.target.value) : null })}>
            <option value="">Not set</option>
            {[...new Set([...ESTIMATE_OPTIONS, ...(task.estimate_minutes ? [task.estimate_minutes] : [])])].sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{estimateLabel(minutes)}</option>)}
          </select>
        </label>}
        {space && <SpaceFields task={task} space={space} />}
        {reminders && !task.completed && <TaskReminder key={`${task.reminder_mode}-${task.reminder_offset_minutes}-${task.reminder_at}-${task.reminder_channel}`} task={task} reminders={reminders} />}
        <dl className="task-facts">
          {task.repeat_rule && task.repeat_rule !== 'none' && <><dt>Repeats</dt><dd>{REPEAT_LABEL[task.repeat_rule] || task.repeat_rule}</dd></>}
          {task.workspace_id && task.user_id && space && <><dt>Added by</dt><dd>{personLabel(space.people.get(task.user_id), space.userId)}</dd></>}
          {task.created_at && <><dt>Added</dt><dd>{new Date(task.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</dd></>}
        </dl>
      </aside>
    </div>
    <div className="task-details-actions">
      <button type="button" className="button button-ghost button-sm" onClick={details.onClose}>Close</button>
      <button type="button" className="button button-primary button-sm" onClick={() => details.onSave(task)} disabled={details.saving || !details.title.trim()}>{details.saving ? 'Saving…' : 'Save changes'}</button>
    </div>
  </div>;
}

function ReminderMeta({ task, latest }) {
  const summary = reminderSummary(task);
  if (latest?.status === 'failed') return <span className="meta meta-reminder-failed" title={latest.last_error || undefined}><BellOff size={12} aria-hidden="true" />Reminder failed</span>;
  if (latest?.status === 'sent') return <span className="meta"><Bell size={12} aria-hidden="true" />Reminder sent</span>;
  if (!summary || task.completed) return null;
  return <span className="meta"><Bell size={12} aria-hidden="true" /><span className="visually-hidden">Reminder </span>{summary}</span>;
}

export default function TaskRow({ task, now, onToggle, onDelete, due, details, organization, reminders, space, style }) {
  const open = details.openId === task.id;
  const steps = Array.isArray(task.subtasks) ? task.subtasks : [];
  const doneSteps = steps.filter((item) => item.completed).length;
  const priority = task.priority || 'normal';
  const latestReminder = reminders?.byTask.get(task.id)?.find((item) => item.status !== 'cancelled');
  const hasReminder = (task.reminder_mode && task.reminder_mode !== 'none' && !task.completed) || latestReminder;
  const assignee = task.assigned_to && space ? space.people.get(task.assigned_to) : null;
  const hasMeta = Boolean(task.assigned_to && space) || priority !== 'normal' || task.category || (task.repeat_rule && task.repeat_rule !== 'none') || steps.length || task.notes || hasReminder || task.estimate_minutes;

  return <article className={`task-row ${task.completed ? 'is-complete' : ''} ${open ? 'is-open' : ''} priority-${priority}`} style={style} id={`task-${task.id}`}>
    <div className="task-line">
      <TaskCheck task={task} onToggle={onToggle} />
      <div className="task-main">
        <button type="button" className="task-title" onClick={() => (open ? details.onClose() : details.onOpen(task))} aria-expanded={open} title={open ? 'Close details' : 'Open details to edit'}>{task.title}</button>
        {hasMeta && <div className="task-meta">
          {task.assigned_to && space && <span className={`meta meta-assignee ${task.assigned_to === space.userId ? 'is-me' : ''}`} title={assignee ? `Assigned to ${assignee.email}` : 'Assigned to a former member'}>
            <span className="mini-avatar" aria-hidden="true">{(assignee?.email || '?').slice(0, 1).toUpperCase()}</span><span className="visually-hidden">Assigned to </span>{personLabel(assignee, space.userId)}
          </span>}
          {priority === 'high' && <span className="meta meta-high"><Flag size={12} aria-hidden="true" />High</span>}
          {priority === 'low' && <span className="meta meta-low">Low priority</span>}
          {task.category && <span className="meta"><Tag size={12} aria-hidden="true" />{task.category}</span>}
          {task.repeat_rule && task.repeat_rule !== 'none' && <span className="meta"><Repeat size={12} aria-hidden="true" />{REPEAT_LABEL[task.repeat_rule] || task.repeat_rule}</span>}
          {task.estimate_minutes > 0 && !task.completed && <span className="meta" title="Time needed"><Timer size={12} aria-hidden="true" /><span className="visually-hidden">Time needed: </span>{estimateLabel(task.estimate_minutes)}</span>}
          {steps.length > 0 && <span className="meta"><ListChecks size={12} aria-hidden="true" />{doneSteps}/{steps.length}</span>}
          {task.notes && <span className="meta" title="Has notes"><NotebookText size={12} aria-hidden="true" /><span className="visually-hidden">Has notes</span></span>}
          {hasReminder && <ReminderMeta task={task} latest={latestReminder} />}
        </div>}
      </div>
      <div className="task-due"><DueControl task={task} due={due} now={now} /></div>
      <div className="task-actions">
        <button type="button" className="icon-button task-expand" onClick={() => (open ? details.onClose() : details.onOpen(task))} aria-expanded={open} aria-controls={open ? `details-${task.id}` : undefined} aria-label={`Details for ${task.title}`} title="Details"><ChevronDown size={17} aria-hidden="true" /></button>
        <button type="button" className="icon-button task-delete" onClick={() => onDelete(task)} aria-label={`Delete ${task.title}`} title="Delete task"><Trash2 size={16} aria-hidden="true" /></button>
      </div>
    </div>
    {open && <TaskDetails task={task} details={details} organization={organization} reminders={reminders} space={space} />}
  </article>;
}

export function CategoryOptions() {
  return <datalist id="task-category-options">{DEFAULT_CATEGORIES.map((category) => <option key={category} value={category} />)}</datalist>;
}
