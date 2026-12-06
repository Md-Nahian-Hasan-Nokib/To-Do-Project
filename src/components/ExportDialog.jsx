import { useState } from 'react';
import { CalendarDays, DatabaseBackup, Download, FileSpreadsheet, FileText } from 'lucide-react';
import Dialog from './Dialog';
import { EXPORT_FORMATS, buildExport, downloadFile, fileSlug } from '../lib/exportTasks';
import { formatDueDate } from '../lib/taskUtils';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const FORMATS = [
  { id: 'csv', icon: FileSpreadsheet, label: 'Spreadsheet (.csv)', hint: 'Opens in Excel or Google Sheets. You can import it back into Daylight.' },
  { id: 'txt', icon: FileText, label: 'Printable checklist (.txt)', hint: 'A simple list with steps and notes, to print or share.' },
  { id: 'ics', icon: CalendarDays, label: 'Calendar (.ics)', hint: 'Adds tasks that have a due date to Google Calendar, Outlook or Apple Calendar.' },
  { id: 'json', icon: DatabaseBackup, label: 'Daylight backup (.json)', hint: 'A complete copy of every detail, for restoring into Daylight later.' },
];

const STATUS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'open', label: 'Not done', test: (task) => !task.completed },
  { id: 'done', label: 'Done', test: (task) => task.completed },
];

/**
 * Lets people download their tasks: from the open list or every list they're in, all or only
 * open or done ones, as a spreadsheet, checklist, calendar file or full backup.
 */
export default function ExportDialog({ open, onClose, scopeName, scopedTasks, allTasks, spaceCount, spaceName, assigneeName, onDone }) {
  const [scope, setScope] = useState('list');
  const [status, setStatus] = useState('all');
  const [format, setFormat] = useState('csv');

  const source = scope === 'all' ? allTasks : scopedTasks;
  const statusTest = STATUS.find((option) => option.id === status).test;
  const chosen = source.filter(statusTest);
  const count = format === 'ics' ? chosen.filter((task) => task.due_at).length : chosen.length;
  const sourceName = scope === 'all' ? 'All my lists' : scopeName;

  const download = () => {
    if (!count) return;
    const title = `Daylight · ${sourceName}`;
    const content = buildExport(chosen, format, { title, spaceName, assigneeName, formatDue: (iso) => formatDueDate(iso) });
    const { extension, type } = EXPORT_FORMATS[format];
    downloadFile(content, `daylight-${fileSlug(sourceName)}-${new Date().toISOString().slice(0, 10)}.${extension}`, type);
    onDone(`Downloaded ${plural(count, 'task')} from ${sourceName}.`);
  };

  const emptyMessage = !chosen.length
    ? (source.length ? `No ${status === 'done' ? 'done' : 'unfinished'} tasks in ${sourceName}.` : `${sourceName} has no tasks yet.`)
    : format === 'ics' && !count ? 'None of these tasks has a due date, so there’s nothing to put in a calendar.' : '';

  return <Dialog open={open} onClose={onClose} size="wide" labelledBy="export-dialog-title" title="Download my tasks"
    description="Save a copy of your tasks to open in a spreadsheet, print, add to your calendar, or keep as a backup." icon={<Download size={19} aria-hidden="true" />}>
    <div className="dialog-form">
      {spaceCount > 0 && <div className="export-field">
        <span className="field-label" id="export-scope-label">Which list</span>
        <div className="segmented import-source" role="group" aria-labelledby="export-scope-label">
          <button type="button" aria-pressed={scope === 'list'} onClick={() => setScope('list')}>{scopeName} ({scopedTasks.length})</button>
          <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All my lists ({allTasks.length})</button>
        </div>
      </div>}

      <div className="export-field">
        <span className="field-label" id="export-status-label">Which tasks</span>
        <div className="segmented import-source" role="group" aria-labelledby="export-status-label">
          {STATUS.map((option) => <button key={option.id} type="button" aria-pressed={status === option.id} onClick={() => setStatus(option.id)}>
            {option.label} ({source.filter(option.test).length})
          </button>)}
        </div>
      </div>

      <fieldset className="export-formats">
        <legend className="field-label">Format</legend>
        {FORMATS.map(({ id, icon: Icon, label, hint }) => <label key={id} className={`export-format${format === id ? ' is-selected' : ''}`}>
          <input type="radio" name="export-format" value={id} checked={format === id} onChange={() => setFormat(id)} />
          <Icon size={20} aria-hidden="true" />
          <span><strong>{label}</strong><span>{hint}</span></span>
        </label>)}
      </fieldset>

      {emptyMessage && <p className="form-message" role="status">{emptyMessage}</p>}
      <div className="dialog-actions">
        <button type="button" className="button button-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="button button-primary" onClick={download} disabled={!count}>
          <Download size={15} aria-hidden="true" />{count ? `Download ${plural(count, 'task')}` : 'Download'}
        </button>
      </div>
    </div>
  </Dialog>;
}
