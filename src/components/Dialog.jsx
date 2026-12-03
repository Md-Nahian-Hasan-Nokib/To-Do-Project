import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/**
 * Modal built on the native <dialog> element, so focus trapping and Escape come from the browser.
 * `busy` blocks closing while a request is in flight.
 */
export default function Dialog({ open, onClose, title, description, icon, tone = 'default', size = 'default', busy = false, children, labelledBy = 'dialog-title' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);

  if (!open) return null;
  return <dialog
    ref={ref}
    className={`dialog dialog-${tone} dialog-size-${size}`}
    aria-labelledby={labelledBy}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={(event) => { if (event.target === ref.current && !busy) onClose(); }}
  >
    <div className="dialog-body">
      <header className="dialog-header">
        {icon && <span className="dialog-icon">{icon}</span>}
        <div>
          <h2 id={labelledBy}>{title}</h2>
          {description && <p className="dialog-description">{description}</p>}
        </div>
        <button type="button" className="icon-button dialog-close" onClick={onClose} disabled={busy} aria-label="Close dialog"><X size={17} aria-hidden="true" /></button>
      </header>
      {children}
    </div>
  </dialog>;
}
