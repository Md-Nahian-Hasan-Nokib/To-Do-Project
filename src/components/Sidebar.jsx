import { CalendarClock, CircleCheck, CircleDashed, Inbox, Plus, TriangleAlert, User, X } from 'lucide-react';
import { Brand } from './Brand';

const VIEW_ICONS = { all: Inbox, active: CircleDashed, today: CalendarClock, overdue: TriangleAlert, completed: CircleCheck };

export default function Sidebar({ views, filter, onFilter, workspaces, workspaceChoice, onWorkspace, onNewSpace, isOnline, pendingSyncCount, open, onClose }) {
  const syncLabel = !isOnline ? 'Offline. Changes are saved on this device.' : pendingSyncCount ? `${pendingSyncCount} ${pendingSyncCount === 1 ? 'change' : 'changes'} waiting to sync` : 'All changes synced';
  const syncState = !isOnline ? 'offline' : pendingSyncCount ? 'pending' : 'synced';
  return <>
    <div className={`sidebar-scrim ${open ? 'is-visible' : ''}`} onClick={onClose} aria-hidden="true" />
    <aside className={`sidebar ${open ? 'is-open' : ''}`} aria-label="Navigation">
      <div className="sidebar-head">
        <Brand />
        <button type="button" className="icon-button sidebar-close" onClick={onClose} aria-label="Close navigation"><X size={18} aria-hidden="true" /></button>
      </div>

      <nav className="sidebar-section" aria-label="Task views">
        <h2 className="sidebar-heading">Views</h2>
        <ul className="nav-list">
          {views.map((item) => {
            const ViewIcon = VIEW_ICONS[item.id];
            return <li key={item.id}>
              <button type="button" className={`nav-item ${filter === item.id ? 'is-active' : ''} ${item.id === 'overdue' && item.count ? 'is-alert' : ''}`} onClick={() => { onFilter(item.id); onClose(); }} aria-current={filter === item.id ? 'page' : undefined}>
                <ViewIcon size={17} aria-hidden="true" />
                <span className="nav-label">{item.label}</span>
                <span className="nav-count">{item.count}</span>
              </button>
            </li>;
          })}
        </ul>
      </nav>

      <nav className="sidebar-section" aria-label="Spaces">
        <h2 className="sidebar-heading">Spaces</h2>
        <ul className="nav-list">
          <li><button type="button" className={`nav-item ${workspaceChoice === 'personal' ? 'is-active' : ''}`} onClick={() => { onWorkspace('personal'); onClose(); }} aria-current={workspaceChoice === 'personal' ? 'true' : undefined}>
            <User size={17} aria-hidden="true" /><span className="nav-label">Personal</span>
          </button></li>
          {workspaces.map((workspace) => <li key={workspace.id}><button type="button" className={`nav-item ${workspaceChoice === workspace.id ? 'is-active' : ''}`} onClick={() => { onWorkspace(workspace.id); onClose(); }} aria-current={workspaceChoice === workspace.id ? 'true' : undefined}>
            <span className={`space-dot space-dot-nav space-${workspace.color || 'pine'}`} aria-hidden="true" /><span className="nav-label" title={workspace.name}>{workspace.name}</span>
            {workspace.role === 'owner' && <span className="nav-tag">Owner</span>}
          </button></li>)}
        </ul>
        <button type="button" className="nav-add" onClick={onNewSpace}><Plus size={16} aria-hidden="true" />New shared space</button>
        {workspaces.length === 0 && <p className="sidebar-hint">Share a list with family, classmates or a team. Personal tasks stay private.</p>}
      </nav>

      <footer className="sidebar-foot">
        <p className={`sync-status is-${syncState}`} role="status"><span className="sync-dot" aria-hidden="true" />{syncLabel}</p>
        <p className="sidebar-links"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></p>
      </footer>
    </aside>
  </>;
}
