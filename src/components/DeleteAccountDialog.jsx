import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import Dialog from './Dialog';
import { supabase } from '../supabaseClient';

/** Permanently deletes the signed-in account after the user types DELETE and re-enters their password. */
export default function DeleteAccountDialog({ open, onClose, email, taskCount, onDeleted }) {
  const [confirmation, setConfirmation] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { setConfirmation(''); setPassword(''); setError(''); onClose(); };

  const submit = async (event) => {
    event.preventDefault();
    if (confirmation !== 'DELETE' || !password || busy) return;
    setBusy(true); setError('');
    const { error: reauthError } = await supabase.auth.signInWithPassword({ email, password });
    if (reauthError) { setError('That password didn’t match. Try again.'); setBusy(false); return; }
    const { error: deleteError } = await supabase.rpc('delete_my_account');
    if (deleteError) { setError('Account deletion failed. Try again, or contact support if it keeps failing.'); setBusy(false); return; }
    await supabase.auth.signOut();
    onDeleted();
  };

  return <Dialog open={open} onClose={close} busy={busy} tone="danger" labelledBy="delete-account-title" title="Delete your account?" icon={<Trash2 size={19} aria-hidden="true" />}
    description={`This permanently deletes your account and your ${taskCount} personal ${taskCount === 1 ? 'task' : 'tasks'}. Shared work is kept for the others: tasks you added to spaces stay there, and spaces you own pass to their longest-standing member (a space with only you in it is deleted). This can’t be undone.`}>
    <form className="dialog-form" onSubmit={submit}>
      <div className="field"><label className="field-label" htmlFor="delete-confirmation"><span>Type <strong>DELETE</strong> to confirm</span></label><input id="delete-confirmation" autoComplete="off" autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></div>
      <div className="field"><label className="field-label" htmlFor="delete-password">Your password</label><input id="delete-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></div>
      {error && <p className="form-message is-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={close} disabled={busy}>Cancel</button><button type="submit" className="button button-danger" disabled={confirmation !== 'DELETE' || !password || busy}>{busy ? 'Deleting…' : 'Delete account'}</button></div>
    </form>
  </Dialog>;
}
