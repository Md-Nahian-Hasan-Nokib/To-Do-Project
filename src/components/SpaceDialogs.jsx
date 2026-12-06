import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Crown, LogOut, Settings2, Sparkles, Trash2, UserMinus, UserPlus } from 'lucide-react';
import Dialog from './Dialog';
import { inviteUrl } from '../hooks/useWorkspaces';
import { SPACE_COLORS } from '../lib/taskUtils';

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

const COLOR_NAMES = { pine: 'Pine', marigold: 'Marigold', brick: 'Brick', sky: 'Sky', plum: 'Plum', slate: 'Slate' };

function ColorPicker({ value, onChange, idPrefix }) {
  return <fieldset className="color-picker">
    <legend className="field-label">Colour</legend>
    <div className="color-options">
      {SPACE_COLORS.map((color) => <label key={color} className={`color-option space-${color}`} title={COLOR_NAMES[color]}>
        <input type="radio" name={`${idPrefix}-color`} value={color} checked={value === color} onChange={() => onChange(color)} />
        <span className="visually-hidden">{COLOR_NAMES[color]}</span>
        {value === color && <Check size={14} strokeWidth={3} aria-hidden="true" />}
      </label>)}
    </div>
  </fieldset>;
}

function SpaceDetailsFields({ idPrefix, name, setName, description, setDescription, color, setColor, autoFocus = false }) {
  return <>
    <div className="field"><label className="field-label" htmlFor={`${idPrefix}-name`}>Space name</label><input id={`${idPrefix}-name`} autoFocus={autoFocus} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Thesis group, Flat 4B" /></div>
    <div className="field">
      <label className="field-label" htmlFor={`${idPrefix}-description`}>What it’s for <span className="field-label-count">{description.length > 230 ? `${description.length}/280` : 'Optional'}</span></label>
      <textarea id={`${idPrefix}-description`} rows={2} maxLength={280} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="e.g. Chores for the flat, or our final-year project" />
    </div>
    <ColorPicker idPrefix={idPrefix} value={color} onChange={setColor} />
  </>;
}

export function NewSpaceDialog({ open, onClose, onCreate }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('pine');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true); setError('');
    const result = await onCreate({ name: trimmed, description: description.trim(), color });
    setBusy(false);
    if (result.error) setError(result.error);
    else { setName(''); setDescription(''); setColor('pine'); }
  };
  return <Dialog open={open} onClose={onClose} busy={busy} labelledBy="space-dialog-title" title="New shared space" description="A shared list for a group: a study group, your family, a project team. Your personal tasks stay private." icon={<Sparkles size={19} aria-hidden="true" />}>
    <form className="dialog-form" onSubmit={submit}>
      <SpaceDetailsFields idPrefix="space" name={name} setName={setName} description={description} setDescription={setDescription} color={color} setColor={setColor} autoFocus />
      <p className="field-note">Next, invite people by email. Everyone in the space can add, edit and complete its tasks.</p>
      {error && <p className="form-message is-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" className="button button-primary" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create space'}</button></div>
    </form>
  </Dialog>;
}

export function InviteDialog({ open, onClose, scopeName, onInvite }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const reset = () => { setEmail(''); setError(''); setLink(''); setCopied(false); };
  const close = () => { reset(); onClose(); };
  const submit = async (event) => {
    event.preventDefault();
    const target = email.trim();
    if (!target || busy) return;
    setBusy(true); setError('');
    const result = await onInvite(target);
    setBusy(false);
    if (result.error) { setError(result.error); return; }
    setLink(result.link);
    setCopied(await copyText(result.link));
  };
  return <Dialog open={open} onClose={close} busy={busy} labelledBy="invite-dialog-title" title={`Invite to ${scopeName}`} description="Invitations are tied to one email address and expire after 7 days. The person needs a Daylight account with that email." icon={<UserPlus size={19} aria-hidden="true" />}>
    {link ? <div className="dialog-form">
      <p className="form-message is-success" role="status">{copied ? 'Invitation link copied. Send it to them however you like.' : 'Invitation created. Copy the link below and send it to them.'}</p>
      <div className="copy-field"><input readOnly value={link} aria-label="Invitation link" onFocus={(event) => event.target.select()} /><button type="button" className="button button-quiet button-sm" onClick={async () => setCopied(await copyText(link))}><Copy size={14} aria-hidden="true" />{copied ? 'Copied' : 'Copy'}</button></div>
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={reset}>Invite someone else</button><button type="button" className="button button-primary" onClick={close}>Done</button></div>
    </div> : <form className="dialog-form" onSubmit={submit}>
      <div className="field"><label className="field-label" htmlFor="invite-email">Their account email</label><input id="invite-email" type="email" autoFocus maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" /></div>
      {error && <p className="form-message is-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={close} disabled={busy}>Cancel</button><button type="submit" className="button button-primary" disabled={!email.trim() || busy}>{busy ? 'Creating link…' : 'Create invite link'}</button></div>
    </form>}
  </Dialog>;
}

const formatDay = (value) => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * Space settings. Everyone sees the member list. The owner can rename the space, remove members,
 * see and revoke pending invitations, and delete the space. Other members can leave.
 */
export function ManageSpaceDialog({ open, onClose, space, userId, taskCount, api, onInvite, onChanged, onLeft, onDeleted }) {
  const isOwner = space?.role === 'owner';
  const [members, setMembers] = useState(null);
  const [invites, setInvites] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState(space?.name || '');
  const [description, setDescription] = useState(space?.description || '');
  const [color, setColor] = useState(space?.color || 'pine');
  const [confirmTransfer, setConfirmTransfer] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [confirmDanger, setConfirmDanger] = useState(false);
  const [dangerText, setDangerText] = useState('');
  const spaceId = space?.id;
  const { listMembers, listInvites } = api;

  const load = useCallback(async () => {
    if (!spaceId) return;
    setLoadError('');
    const [memberResult, inviteResult] = await Promise.all([listMembers(spaceId), isOwner ? listInvites(spaceId) : Promise.resolve({ data: [] })]);
    if (memberResult.error) { setLoadError(memberResult.error); setMembers([]); }
    else setMembers(memberResult.data || []);
    if (!inviteResult.error) setInvites(inviteResult.data || []);
  }, [spaceId, isOwner, listMembers, listInvites]);

  const latest = useRef({ load, space });
  useEffect(() => { latest.current = { load, space }; });
  useEffect(() => {
    if (!open || !spaceId) return undefined;
    // Reset when the dialog opens (or switches space), not when the name changes after a rename.
    const timer = window.setTimeout(() => {
      const current = latest.current.space;
      setName(current?.name || ''); setDescription(current?.description || ''); setColor(current?.color || 'pine');
      setError(''); setMessage(''); setConfirmRemove(null); setConfirmTransfer(null); setConfirmDanger(false); setDangerText(''); setMembers(null);
      void latest.current.load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, spaceId]);

  if (!space) return null;

  const run = async (key, action, success) => {
    setBusy(key); setError(''); setMessage('');
    const result = await action();
    setBusy('');
    if (result.error) { setError(result.error); return false; }
    if (success) setMessage(success);
    return true;
  };

  const detailsChanged = name.trim() !== space.name || description.trim() !== (space.description || '') || color !== (space.color || 'pine');
  const saveDetails = (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || !detailsChanged) return;
    void run('details', () => api.update(space.id, { name: trimmed, description: description.trim(), color }), 'Space details saved.').then((ok) => { if (ok) onChanged?.(); });
  };
  const transferTo = (member) => run(`transfer-${member.user_id}`, () => api.transferOwnership(space.id, member.user_id), `${member.email} now owns this space. You’re a member.`)
    .then((ok) => { if (ok) { setConfirmTransfer(null); onChanged?.(); void load(); } });
  const removeMember = (member) => run(`remove-${member.user_id}`, () => api.removeMember(space.id, member.user_id), `${member.email} was removed. Their tasks stay in this space.`)
    .then((ok) => { if (ok) { setConfirmRemove(null); void load(); } });
  const revoke = (invite) => run(`revoke-${invite.id}`, () => api.revokeInvite(invite.id), `Invitation for ${invite.email || invite.invite_email} revoked.`)
    .then((ok) => { if (ok) setInvites((current) => current.filter((item) => item.id !== invite.id)); });
  const copyInvite = async (invite) => { setMessage(await copyText(inviteUrl(invite.invite_token)) ? `Link for ${invite.invite_email} copied.` : 'Copy the link from the invite dialog instead.'); };
  const leaveOrDelete = () => (isOwner
    ? run('danger', () => api.remove(space.id)).then((ok) => { if (ok) onDeleted(space); })
    : run('danger', () => api.leave(space.id)).then((ok) => { if (ok) onLeft(space); }));

  const dangerReady = isOwner ? dangerText.trim() === space.name : true;

  return <Dialog open={open} onClose={onClose} busy={Boolean(busy)} size="wide" labelledBy="manage-space-title" title="Space settings"
    description={isOwner ? `You own “${space.name}”.` : `You’re a member of “${space.name}”.`} icon={<Settings2 size={19} aria-hidden="true" />}>
    <div className="dialog-form space-settings">
      {isOwner ? <form className="space-details-form" onSubmit={saveDetails}>
        <SpaceDetailsFields idPrefix="space-edit" name={name} setName={setName} description={description} setDescription={setDescription} color={color} setColor={setColor} />
        <button type="submit" className="button button-quiet" disabled={!name.trim() || !detailsChanged || busy === 'details'}>{busy === 'details' ? 'Saving…' : 'Save details'}</button>
      </form> : space.description ? <p className="space-settings-description">{space.description}</p> : null}

      <section className="settings-section" aria-labelledby="space-members-title">
        <div className="settings-section-head">
          <h3 className="settings-heading" id="space-members-title">Members {members && <span className="field-label-count">{members.length}</span>}</h3>
          {isOwner && <button type="button" className="button button-quiet button-sm" onClick={onInvite}><UserPlus size={14} aria-hidden="true" />Invite</button>}
        </div>
        {loadError && <p className="form-message is-error" role="alert">{loadError}</p>}
        {members === null ? <p className="settings-note" role="status">Loading members…</p> : <ul className="member-list" aria-label="Members">
          {members.map((member) => <li key={member.user_id} className="member">
            <span className="avatar" aria-hidden="true">{(member.email || '?').slice(0, 1).toUpperCase()}</span>
            <span className="member-name"><span title={member.email}>{member.email}</span>{member.user_id === userId && <span className="member-you">You</span>}</span>
            <span className="member-role">{member.role === 'owner' ? 'Owner' : `Joined ${formatDay(member.joined_at)}`}</span>
            {isOwner && member.role !== 'owner' && (confirmRemove === member.user_id
              ? <span className="member-confirm">
                <button type="button" className="button button-danger button-sm" onClick={() => removeMember(member)} disabled={Boolean(busy)}>{busy === `remove-${member.user_id}` ? 'Removing…' : 'Remove'}</button>
                <button type="button" className="button button-ghost button-sm" onClick={() => setConfirmRemove(null)} disabled={Boolean(busy)}>Keep</button>
              </span>
              : confirmTransfer === member.user_id
                ? <span className="member-confirm">
                  <button type="button" className="button button-primary button-sm" onClick={() => transferTo(member)} disabled={Boolean(busy)}>{busy === `transfer-${member.user_id}` ? 'Transferring…' : 'Make owner'}</button>
                  <button type="button" className="button button-ghost button-sm" onClick={() => setConfirmTransfer(null)} disabled={Boolean(busy)}>Cancel</button>
                </span>
                : <span className="member-actions">
                  <button type="button" className="icon-button icon-button-sm" onClick={() => { setConfirmRemove(null); setConfirmTransfer(member.user_id); }} aria-label={`Make ${member.email} the owner`} title="Make owner (you become a member)"><Crown size={15} aria-hidden="true" /></button>
                  <button type="button" className="icon-button icon-button-sm" onClick={() => { setConfirmTransfer(null); setConfirmRemove(member.user_id); }} aria-label={`Remove ${member.email}`} title="Remove from space"><UserMinus size={15} aria-hidden="true" /></button>
                </span>)}
          </li>)}
        </ul>}
      </section>

      {isOwner && invites.length > 0 && <section className="settings-section" aria-labelledby="space-invites-title">
        <div className="settings-section-head"><h3 className="settings-heading" id="space-invites-title">Pending invitations <span className="field-label-count">{invites.length}</span></h3></div>
        <ul className="member-list" aria-label="Pending invitations">
          {invites.map((invite) => <li key={invite.id} className="member">
            <span className="member-name"><span title={invite.invite_email}>{invite.invite_email}</span></span>
            <span className="member-role">Expires {formatDay(invite.expires_at)}</span>
            <span className="member-confirm">
              <button type="button" className="button button-ghost button-sm" onClick={() => copyInvite(invite)}><Copy size={13} aria-hidden="true" />Copy link</button>
              <button type="button" className="button button-ghost button-sm" onClick={() => revoke(invite)} disabled={Boolean(busy)} aria-label={`Revoke invitation for ${invite.invite_email}`}>{busy === `revoke-${invite.id}` ? 'Revoking…' : 'Revoke'}</button>
            </span>
          </li>)}
        </ul>
      </section>}

      {error && <p className="form-message is-error" role="alert">{error}</p>}
      {message && <p className="form-message is-success" role="status">{message}</p>}

      <section className="settings-section danger-zone" aria-labelledby="space-danger-title">
        <h3 className="settings-heading" id="space-danger-title">{isOwner ? 'Delete this space' : 'Leave this space'}</h3>
        <p className="settings-note">{isOwner
          ? `Deletes “${space.name}” and its ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'} for everyone. This can’t be undone. To step back without deleting anything, make another member the owner, then leave.`
          : 'You’ll lose access to its tasks. Tasks you added stay for the others, tasks assigned to you become unassigned, and you won’t get reminders for them. The owner can invite you again.'}</p>
        {!confirmDanger ? <button type="button" className="button button-ghost danger-trigger" onClick={() => setConfirmDanger(true)}>
          {isOwner ? <Trash2 size={15} aria-hidden="true" /> : <LogOut size={15} aria-hidden="true" />}{isOwner ? 'Delete space…' : 'Leave space…'}
        </button> : <div className="danger-confirm">
          {isOwner && <div className="field"><label className="field-label" htmlFor="space-delete-confirm"><span>Type <strong>{space.name}</strong> to confirm</span></label><input id="space-delete-confirm" autoComplete="off" autoFocus value={dangerText} onChange={(event) => setDangerText(event.target.value)} /></div>}
          <div className="dialog-actions">
            <button type="button" className="button button-ghost" onClick={() => { setConfirmDanger(false); setDangerText(''); }} disabled={Boolean(busy)}>Cancel</button>
            <button type="button" className="button button-danger" onClick={leaveOrDelete} disabled={!dangerReady || Boolean(busy)}>{busy === 'danger' ? (isOwner ? 'Deleting…' : 'Leaving…') : (isOwner ? 'Delete space' : 'Leave space')}</button>
          </div>
        </div>}
      </section>
    </div>
    <div className="dialog-actions"><button type="button" className="button button-primary" onClick={onClose} disabled={Boolean(busy)}>Done</button></div>
  </Dialog>;
}
