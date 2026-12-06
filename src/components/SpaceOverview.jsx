import { Settings2, UserPlus } from 'lucide-react';
import { isDueOn, isOverdue, localDateKey } from '../lib/taskUtils';

const MAX_AVATARS = 5;

/**
 * Header for a shared space: what it's for, how far along it is, what needs attention, and who's in it.
 * The counts are buttons that apply the matching filter.
 */
export default function SpaceOverview({ space, tasks, members, userId, now, canAssign, onFilter, onAssigneeFilter, onOpenSettings, onInvite }) {
  const total = tasks.length;
  const done = tasks.filter((task) => task.completed).length;
  const overdue = tasks.filter((task) => isOverdue(task, now)).length;
  const dueToday = tasks.filter((task) => !task.completed && isDueOn(task, localDateKey(now))).length;
  const mine = canAssign ? tasks.filter((task) => !task.completed && task.assigned_to === userId).length : 0;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const shown = members.slice(0, MAX_AVATARS);

  return <div className="space-overview">
    <p className="today-date"><span className={`space-dot space-${space.color || 'pine'}`} aria-hidden="true" />Shared space{space.role === 'owner' ? ' · You own it' : ''}</p>
    <h1 className="space-title">{space.name}</h1>
    {space.description && <p className="space-description">{space.description}</p>}

    <div className="space-progress" aria-label={`${done} of ${total} tasks done`}>
      <div className="space-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Space progress">
        <span className={`space-${space.color || 'pine'}`} style={{ width: `${percent}%` }} />
      </div>
      <span className="space-progress-label">{total ? `${done} of ${total} done` : 'No tasks yet'}</span>
    </div>

    <div className="space-stats">
      {overdue > 0 && <button type="button" className="space-stat is-alert" onClick={() => onFilter('overdue')}><strong>{overdue}</strong> overdue</button>}
      <button type="button" className="space-stat" onClick={() => onFilter('today')}><strong>{dueToday}</strong> due today</button>
      {canAssign && <button type="button" className="space-stat" onClick={() => onAssigneeFilter('me')}><strong>{mine}</strong> assigned to you</button>}
    </div>

    <div className="space-people">
      <ul className="avatar-stack" aria-label={`${members.length} ${members.length === 1 ? 'member' : 'members'}`}>
        {shown.map((member) => <li key={member.user_id} className="avatar avatar-sm" title={`${member.email}${member.user_id === userId ? ' (you)' : ''}${member.role === 'owner' ? ' · owner' : ''}`}>
          {(member.email || '?').slice(0, 1).toUpperCase()}
        </li>)}
        {members.length > MAX_AVATARS && <li className="avatar avatar-sm avatar-more">+{members.length - MAX_AVATARS}</li>}
      </ul>
      <button type="button" className="text-button" onClick={onOpenSettings}><Settings2 size={14} aria-hidden="true" />Members and settings</button>
      {space.role === 'owner' && <button type="button" className="text-button" onClick={onInvite}><UserPlus size={14} aria-hidden="true" />Invite</button>}
    </div>
  </div>;
}
