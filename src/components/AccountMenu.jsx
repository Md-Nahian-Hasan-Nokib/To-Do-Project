import { useEffect, useRef, useState } from 'react';
import { BellRing, ChevronDown, Download, LogOut, Trash2, Upload } from 'lucide-react';

export default function AccountMenu({ email, scopeName, onExport, onImport, onSignOut, onDeleteAccount, onNotificationSettings }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const fileRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); } };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const run = (action) => () => { setOpen(false); action(); };
  const initial = (email || '?').slice(0, 1).toUpperCase();

  return <div className="account" ref={rootRef}>
    <button ref={triggerRef} type="button" className="account-trigger" aria-expanded={open} aria-haspopup="true" aria-controls="account-menu" onClick={() => setOpen((current) => !current)}>
      <span className="avatar" aria-hidden="true">{initial}</span>
      <span className="visually-hidden">Account menu for {email}</span>
      <ChevronDown size={15} aria-hidden="true" className="account-caret" />
    </button>
    <input ref={fileRef} className="visually-hidden" type="file" accept="application/json,.json" tabIndex={-1} aria-hidden="true" onChange={onImport} />
    {open && <div className="menu" id="account-menu">
      <div className="menu-header">
        <span className="avatar avatar-lg" aria-hidden="true">{initial}</span>
        <div><strong title={email}>{email}</strong><span>Signed in</span></div>
      </div>
      <div className="menu-group">
        <button type="button" className="menu-item" onClick={run(onNotificationSettings)}><BellRing size={16} aria-hidden="true" />Notification settings</button>
      </div>
      <div className="menu-group">
        <p className="menu-group-label">Backup for {scopeName}</p>
        <button type="button" className="menu-item" onClick={run(onExport)}><Download size={16} aria-hidden="true" />Export tasks as JSON</button>
        <button type="button" className="menu-item" onClick={() => { fileRef.current?.click(); setOpen(false); }}><Upload size={16} aria-hidden="true" />Import a backup</button>
      </div>
      <div className="menu-group">
        <button type="button" className="menu-item" onClick={run(onSignOut)}><LogOut size={16} aria-hidden="true" />Sign out</button>
        <button type="button" className="menu-item is-danger" onClick={run(onDeleteAccount)}><Trash2 size={16} aria-hidden="true" />Delete account…</button>
      </div>
    </div>}
  </div>;
}
