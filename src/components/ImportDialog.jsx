import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Download, FileUp, Upload } from 'lucide-react';
import Dialog from './Dialog';
import { CSV_TEMPLATE, FORMAT_LABELS, IMPORT_ACCEPT, parseImport } from '../lib/importTasks';
import { formatDueDate } from '../lib/taskUtils';

const PASTE_PLACEHOLDER = 'One task per line, for example:\n- Buy groceries\n- [x] Email the professor\n  - Attach the report\n# Work\n- Prepare slides';
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const titleKey = (title) => title.trim().toLowerCase();

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([CSV_TEMPLATE], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'daylight-import-template.csv';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Import tasks from a file (CSV, text, Markdown, Daylight or Google Tasks JSON) or pasted text.
 * Shows what will be added, lets the person untick tasks, and unticks ones already in the list.
 */
export default function ImportDialog({ open, onClose, scopeName, existingTitles, onImport }) {
  const [source, setSource] = useState('file');
  const [pasted, setPasted] = useState('');
  const [preview, setPreview] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) return;
    setSource('file'); setPasted(''); setPreview(null); setSelected(new Set()); setError(''); setDragging(false);
  }, [open]);

  const existing = useMemo(() => new Set(existingTitles.map(titleKey)), [existingTitles]);

  const read = (text, name) => {
    try {
      const result = parseImport(text, name);
      const duplicates = result.drafts.map((draft, index) => (existing.has(titleKey(draft.title)) ? index : -1)).filter((index) => index >= 0);
      setPreview({ ...result, name, duplicates: new Set(duplicates) });
      setSelected(new Set(result.drafts.map((_, index) => index).filter((index) => !duplicates.includes(index))));
      setError('');
    } catch (readError) {
      setError(readError.message);
    }
  };

  const readFile = async (file) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError('This file is larger than 2 MB. Split it into smaller files.'); return; }
    read(await file.text(), file.name);
  };

  const toggle = (index) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index); else next.add(index);
    return next;
  });

  const submit = async () => {
    const drafts = preview.drafts.filter((_, index) => selected.has(index));
    if (!drafts.length || busy) return;
    setBusy(true); setError('');
    const result = await onImport(drafts);
    setBusy(false);
    if (result?.error) setError(result.error);
  };

  const allSelected = preview && selected.size === preview.drafts.length;
  const description = preview
    ? `Found ${plural(preview.drafts.length, 'task')} in ${preview.name || 'your pasted text'} (${FORMAT_LABELS[preview.format]}). Untick any you don’t want.`
    : `Add tasks to ${scopeName} from a spreadsheet, a list, or a Daylight backup.`;

  return <Dialog open={open} onClose={onClose} busy={busy} size="wide" labelledBy="import-dialog-title" title={preview ? `Import into ${scopeName}` : 'Import tasks'} description={description} icon={<Upload size={19} aria-hidden="true" />}>
    {!preview ? <div className="dialog-form">
      <div className="segmented import-source" role="group" aria-label="Import from">
        <button type="button" aria-pressed={source === 'file'} onClick={() => { setSource('file'); setError(''); }}>From a file</button>
        <button type="button" aria-pressed={source === 'paste'} onClick={() => { setSource('paste'); setError(''); }}>Paste a list</button>
      </div>

      {source === 'file' ? <label
        className={`import-drop${dragging ? ' is-dragging' : ''}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); readFile(event.dataTransfer.files?.[0]); }}
      >
        <input className="visually-hidden" type="file" accept={IMPORT_ACCEPT} aria-label="Choose a file to import"
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; readFile(file); }} />
        <FileUp size={26} aria-hidden="true" />
        <strong>Drop a file here, or <span className="import-drop-link">choose a file</span></strong>
        <span>CSV from Excel or Google Sheets, a .txt or Markdown list, a Daylight backup, or Google Tasks JSON. Up to 500 tasks.</span>
      </label> : <div className="field">
        <label className="field-label" htmlFor="import-paste">Your list</label>
        <textarea id="import-paste" rows={8} value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder={PASTE_PLACEHOLDER} autoFocus />
        <p className="field-note">Each line becomes a task. Indented lines become steps, “[x]” marks a task done, and a “# Heading” sets the category for the lines below it.</p>
      </div>}

      <details className="import-help">
        <summary>How should a spreadsheet look?</summary>
        <p>Put one task per row. Daylight reads these column headers, in any order: <strong>title</strong> (or task, name), <strong>due</strong> (e.g. 2026-12-20 17:00 or 20/12/2026), <strong>priority</strong> (high, normal, low), <strong>category</strong>, <strong>notes</strong> and <strong>completed</strong> (yes or no). Other columns are ignored. With no headers, the first column is the task name.</p>
        <button type="button" className="text-button" onClick={downloadTemplate}><Download size={14} aria-hidden="true" /> Download a CSV template</button>
      </details>

      {error && <p className="form-message is-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button button-ghost" onClick={onClose}>Cancel</button>
        {source === 'paste' && <button type="button" className="button button-primary" disabled={!pasted.trim()} onClick={() => read(pasted, '')}>Preview tasks</button>}
      </div>
    </div> : <div className="dialog-form">
      <div className="import-toolbar">
        <label className="import-check"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(preview.drafts.map((_, index) => index)))} /> Select all</label>
        <span>{plural(selected.size, 'task')} selected</span>
      </div>
      <ul className="import-list" aria-label="Tasks to import">
        {preview.drafts.map((draft, index) => <li key={index} className={selected.has(index) ? '' : 'is-off'}>
          <label className="import-check">
            <input type="checkbox" checked={selected.has(index)} onChange={() => toggle(index)} />
            <span className="import-item">
              <span className={`import-title${draft.completed ? ' is-done' : ''}`}>{draft.title}</span>
              <span className="import-meta">
                {preview.duplicates.has(index) && <span className="import-tag is-warning">Already in {scopeName}</span>}
                {draft.due_at && <span>{formatDueDate(draft.due_at)}</span>}
                {draft.priority !== 'normal' && <span className={draft.priority === 'high' ? 'import-tag is-high' : 'import-tag'}>{draft.priority === 'high' ? 'High' : 'Low'} priority</span>}
                {draft.category && <span className="import-tag">{draft.category}</span>}
                {draft.subtasks.length > 0 && <span>{plural(draft.subtasks.length, 'step')}</span>}
                {draft.repeat_rule !== 'none' && <span>Repeats {draft.repeat_rule}</span>}
                {draft.completed && <span>Done</span>}
              </span>
            </span>
          </label>
        </li>)}
      </ul>
      {(preview.skipped > 0 || preview.unreadableDates > 0 || preview.duplicates.size > 0) && <ul className="import-notes">
        {preview.duplicates.size > 0 && <li>{plural(preview.duplicates.size, 'task')} with the same name {preview.duplicates.size === 1 ? 'is' : 'are'} already in {scopeName}, so {preview.duplicates.size === 1 ? 'it’s' : 'they’re'} unticked.</li>}
        {preview.skipped > 0 && <li>{plural(preview.skipped, 'row')} without a task name {preview.skipped === 1 ? 'was' : 'were'} skipped.</li>}
        {preview.unreadableDates > 0 && <li>{plural(preview.unreadableDates, 'due date')} couldn’t be read, so {preview.unreadableDates === 1 ? 'that task has' : 'those tasks have'} no due date. Use a format like 2026-12-20 17:00.</li>}
      </ul>}
      {error && <p className="form-message is-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button button-ghost import-back" onClick={() => { setPreview(null); setError(''); }} disabled={busy}><ArrowLeft size={15} aria-hidden="true" />Back</button>
        <button type="button" className="button button-primary" onClick={submit} disabled={!selected.size || busy}>
          {busy ? 'Importing…' : <><Check size={15} aria-hidden="true" />Import {plural(selected.size, 'task')}</>}
        </button>
      </div>
    </div>}
  </Dialog>;
}
