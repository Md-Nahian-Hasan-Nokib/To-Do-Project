import { CalendarClock, CalendarPlus, Check, ChevronDown, Flag, ListChecks, NotebookText, Plus, Repeat, Tag, Trash2, X } from 'lucide-react';
import { DEFAULT_CATEGORIES, formatDueDate, isDueOn, isOverdue, localDateKey } from '../lib/taskUtils';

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

function TaskDetails({ task, details, organization }) {
  const doneSteps = details.subtasks.filter((item) => item.completed).length;
  const categoryValue = organization.categoryDraft ?? task.category ?? '';
  return <div className="task-details" id={`details-${task.id}`}>
    <div className="task-details-grid">
      <div className="task-details-main">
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
        <dl className="task-facts">
          {task.repeat_rule && task.repeat_rule !== 'none' && <><dt>Repeats</dt><dd>{REPEAT_LABEL[task.repeat_rule] || task.repeat_rule}</dd></>}
          {task.created_at && <><dt>Added</dt><dd>{new Date(task.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</dd></>}
        </dl>
      </aside>
    </div>
    <div className="task-details-actions">
      <button type="button" className="button button-ghost button-sm" onClick={details.onClose}>Close</button>
      <button type="button" className="button button-primary button-sm" onClick={() => details.onSave(task)} disabled={details.saving}>{details.saving ? 'Saving…' : 'Save notes and steps'}</button>
    </div>
  </div>;
}

export default function TaskRow({ task, now, onToggle, onDelete, due, details, organization, style }) {
  const open = details.openId === task.id;
  const steps = Array.isArray(task.subtasks) ? task.subtasks : [];
  const doneSteps = steps.filter((item) => item.completed).length;
  const priority = task.priority || 'normal';
  const hasMeta = priority !== 'normal' || task.category || (task.repeat_rule && task.repeat_rule !== 'none') || steps.length || task.notes;

  return <article className={`task-row ${task.completed ? 'is-complete' : ''} ${open ? 'is-open' : ''} priority-${priority}`} style={style}>
    <div className="task-line">
      <TaskCheck task={task} onToggle={onToggle} />
      <div className="task-main">
        <span className="task-title">{task.title}</span>
        {hasMeta && <div className="task-meta">
          {priority === 'high' && <span className="meta meta-high"><Flag size={12} aria-hidden="true" />High</span>}
          {priority === 'low' && <span className="meta meta-low">Low priority</span>}
          {task.category && <span className="meta"><Tag size={12} aria-hidden="true" />{task.category}</span>}
          {task.repeat_rule && task.repeat_rule !== 'none' && <span className="meta"><Repeat size={12} aria-hidden="true" />{REPEAT_LABEL[task.repeat_rule] || task.repeat_rule}</span>}
          {steps.length > 0 && <span className="meta"><ListChecks size={12} aria-hidden="true" />{doneSteps}/{steps.length}</span>}
          {task.notes && <span className="meta" title="Has notes"><NotebookText size={12} aria-hidden="true" /><span className="visually-hidden">Has notes</span></span>}
        </div>}
      </div>
      <div className="task-due"><DueControl task={task} due={due} now={now} /></div>
      <div className="task-actions">
        <button type="button" className="icon-button task-expand" onClick={() => (open ? details.onClose() : details.onOpen(task))} aria-expanded={open} aria-controls={open ? `details-${task.id}` : undefined} aria-label={`Details for ${task.title}`} title="Details"><ChevronDown size={17} aria-hidden="true" /></button>
        <button type="button" className="icon-button task-delete" onClick={() => onDelete(task)} aria-label={`Delete ${task.title}`} title="Delete task"><Trash2 size={16} aria-hidden="true" /></button>
      </div>
    </div>
    {open && <TaskDetails task={task} details={details} organization={organization} />}
  </article>;
}

export function CategoryOptions() {
  return <datalist id="task-category-options">{DEFAULT_CATEGORIES.map((category) => <option key={category} value={category} />)}</datalist>;
}
