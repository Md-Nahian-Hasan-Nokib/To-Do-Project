import { CircleCheck, Plus, Upload, X } from 'lucide-react';

export function EmptyState({ filter, query, hasAnyTasks, onClearSearch, onFocusComposer, onImport }) {
  let title; let body; let action = null;
  if (query) { title = `No tasks match “${query}”`; body = 'Check the spelling, or search by category, notes or steps instead.'; action = <button type="button" className="button button-quiet button-sm" onClick={onClearSearch}>Clear search</button>; }
  else if (!hasAnyTasks) { title = 'Nothing planned yet'; body = 'Add your first task above, or bring in a list you already have from a spreadsheet or text file.'; action = <div className="empty-actions"><button type="button" className="button button-primary button-sm" onClick={onFocusComposer}><Plus size={15} aria-hidden="true" />Add a task</button>{onImport && <button type="button" className="button button-quiet button-sm" onClick={onImport}><Upload size={15} aria-hidden="true" />Import tasks</button>}</div>; }
  else if (filter === 'completed') { title = 'No completed tasks'; body = 'Tasks you check off appear here until you clear them.'; }
  else if (filter === 'today') { title = 'Nothing due today'; body = 'Tasks with a due date today will show up here.'; }
  else if (filter === 'overdue') { title = 'Nothing overdue'; body = 'Every task with a past due date is done. You’re on schedule.'; }
  else { title = 'Every task is done'; body = 'Add the next one whenever you’re ready.'; }
  return <div className="empty-state">
    <svg className="empty-art" viewBox="0 0 120 64" aria-hidden="true">
      <path d="M14 52a46 46 0 0 1 92 0" className="empty-art-arc" />
      <circle cx="60" cy={hasAnyTasks && !query ? 14 : 44} r="8" className="empty-art-sun" />
      <path d="M4 56h112" className="empty-art-horizon" />
    </svg>
    <h3>{title}</h3>
    <p>{body}</p>
    {action}
  </div>;
}

export function SkeletonRows() {
  return <div className="skeleton-list" aria-label="Loading your tasks" role="status">
    {[72, 54, 64, 40].map((width) => <div className="skeleton-row" key={width}><span className="skeleton-check" /><span className="skeleton-line" style={{ width: `${width}%` }} /><span className="skeleton-chip" /></div>)}
  </div>;
}

/** Bottom-of-screen confirmation, optionally with one action such as Undo. */
export function Toast({ toast, onDismiss }) {
  if (!toast) return null;
  return <div className="toast" role="status">
    <CircleCheck size={17} aria-hidden="true" />
    <span>{toast.text}</span>
    {toast.action && <button type="button" className="toast-action" onClick={() => { onDismiss(); toast.action.onClick(); }}>{toast.action.label}</button>}
    <button type="button" className="icon-button icon-button-sm" onClick={onDismiss} aria-label="Dismiss"><X size={14} aria-hidden="true" /></button>
  </div>;
}
