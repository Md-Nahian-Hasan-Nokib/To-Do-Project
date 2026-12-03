import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, isConfigured } from './supabaseClient';
import './App.css';

const THEME_KEY = 'daylight-theme';
const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';
const taskCacheKey = (userId) => `daylight-task-cache:${userId}`;
const taskQueueKey = (userId) => `daylight-task-queue:${userId}`;

function readStoredTasks(userId) {
  try { const value = JSON.parse(window.localStorage.getItem(taskCacheKey(userId)) || '[]'); return Array.isArray(value) ? value : []; }
  catch { return []; }
}

function readQueuedChanges(userId) {
  try { const value = JSON.parse(window.localStorage.getItem(taskQueueKey(userId)) || '[]'); return Array.isArray(value) ? value : []; }
  catch { return []; }
}



function isNetworkFailure(error) {
  return !navigator.onLine || error?.name === 'TypeError' || /failed to fetch|network request/i.test(error?.message || '');
}

function withQueuedChanges(tasks, queue) {
  return queue.reduce((current, operation) => {
    if (operation.type === 'insert' && !current.some((task) => task.id === operation.row.id)) return [operation.row, ...current];
    if (operation.type === 'update') return current.map((task) => task.id === operation.id ? { ...task, ...operation.changes } : task);
    if (operation.type === 'delete') return current.filter((task) => task.id !== operation.id);
    return current;
  }, tasks);
}

function vapidKeyBytes(key) {
  const padding = '='.repeat((4 - key.length % 4) % 4);
  const base64 = (key + padding).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(window.atob(base64), (char) => char.charCodeAt(0));
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toLocalDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function formatDueDate(value) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function nextOccurrence(value, rule) {
  const current = new Date(value);
  if (rule === 'daily') current.setDate(current.getDate() + 1);
  else if (rule === 'weekly') current.setDate(current.getDate() + 7);
  else if (rule === 'monthly') {
    const day = current.getDate();
    current.setDate(1);
    current.setMonth(current.getMonth() + 1);
    current.setDate(Math.min(day, new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate()));
  }
  return current.toISOString();
}

function Icon({ name, size = 19 }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  const paths = {
    sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></>,
    inbox: <><path d="M4 4h16v16H4z"/><path d="M4 13h4l2 3h4l2-3h4"/></>,
    today: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
    check: <><path d="m5 12 4 4L19 6"/><circle cx="12" cy="12" r="9"/></>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>,
    plus: <path d="M12 5v14m-7-7h14"/>,
    trash: <><path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3"/></>,
    logout: <><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></>,
    moon: <path d="M20.8 14.1A8.5 8.5 0 0 1 9.9 3.2 8.5 8.5 0 1 0 20.8 14.1Z"/>,
    'chevron-left': <path d="m15 18-6-6 6-6"/>,
    'chevron-right': <path d="m9 18 6-6-6-6"/>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></>,
  };
  return <svg {...common}>{paths[name]}</svg>;
}

function ThemeToggle({ theme, onToggle }) {
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  return <button className="theme-toggle" type="button" onClick={onToggle} aria-label={`Switch to ${nextTheme} theme`} aria-pressed={theme === 'dark'} title={`Switch to ${nextTheme} theme`}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17}/><span>{theme === 'dark' ? 'Dark' : 'Light'}</span></button>;
}

function AuthScreen({ onAuthenticated, initialMode = 'signin', onRecoveryComplete, theme, onToggleTheme }) {
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const chooseMode = (next) => { setMode(next); setError(''); setNotice(''); };
  const submit = async (event) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'signup') {
        if (password.length < 10) throw new Error('Use at least 10 characters for your password.');
        const { data, error: authError } = await supabase.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: window.location.origin } });
        if (authError) throw authError;
        if (data.session) onAuthenticated(data.session);
        else setNotice('Check your email for a confirmation link to finish creating your account.');
      } else if (mode === 'signin') {
        const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
        onAuthenticated(data.session);
      } else if (mode === 'forgot') {
        const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
        if (authError) throw authError;
        setNotice('If an account exists for that email, a password reset link is on its way.');
      } else {
        if (password.length < 10) throw new Error('Use at least 10 characters for your password.');
        const { error: authError } = await supabase.auth.updateUser({ password });
        if (authError) throw authError;
        setNotice('Password updated. You can now sign in with your new password.');
        setPassword(''); await supabase.auth.signOut(); onRecoveryComplete(); setMode('signin');
      }
    } catch (authError) { setError(authError.message || 'We could not complete that request. Please try again.'); }
    finally { setBusy(false); }
  };

  const titles = { signin: ['Welcome back', 'Sign in to pick up where you left off.'], signup: ['Create your account', 'A calmer way to keep track of what matters.'], forgot: ['Reset your password', 'We’ll email you a secure link to get back in.'], reset: ['Choose a new password', 'Use at least 10 characters for a stronger password.'] };
  return <main className="auth-page"><header className="auth-header"><a className="brand auth-brand" href="#home"><span className="brand-mark"><Icon name="sun" size={21} /></span><span>daylight<span className="brand-period">.</span></span></a><ThemeToggle theme={theme} onToggle={onToggleTheme}/></header>
    <section className="auth-card"><div className="auth-symbol"><Icon name="sun" size={22} /></div><p className="eyebrow">YOUR PERSONAL SPACE</p><h1>{titles[mode][0]}</h1><p className="auth-subtitle">{titles[mode][1]}</p>
      <form className="auth-form" onSubmit={submit}>
        {mode !== 'reset' && <label>Email address<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>}
        {mode !== 'forgot' && <label>{mode === 'reset' ? 'New password' : 'Password'}<input type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required minLength={mode === 'signin' ? 1 : 10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === 'signin' ? 'Enter your password' : 'At least 10 characters'} /></label>}
        {mode === 'signin' && <button type="button" className="auth-text-button forgot-link" onClick={() => chooseMode('forgot')}>Forgot password?</button>}
        {error && <p className="auth-message error-message" role="alert">{error}</p>}{notice && <p className="auth-message success-message" role="status">{notice}</p>}
        <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : 'Update password'}</button>
      </form>
      <div className="auth-switch">{mode === 'signin' ? <>New to Daylight? <button className="auth-text-button" onClick={() => chooseMode('signup')}>Create an account</button></> : mode === 'signup' ? <>Already have an account? <button className="auth-text-button" onClick={() => chooseMode('signin')}>Sign in</button></> : <button className="auth-text-button" onClick={() => chooseMode('signin')}>Back to sign in</button>}</div>
      <p className="auth-privacy">Your tasks are private to your account.</p>
    </section><footer className="auth-footer">Simple plans. Thoughtful days.<span><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></span></footer>
  </main>;
}

function TaskWorkspace({ session, onSignOut, theme, onToggleTheme }) {
  const [tasks, setTasks] = useState(() => readStoredTasks(session.user.id));
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(() => readQueuedChanges(session.user.id).length);
  const [draft, setDraft] = useState('');
  const [addDueAt, setAddDueAt] = useState('');
  const [showAddDueAt, setShowAddDueAt] = useState(false);
  const [addPriority, setAddPriority] = useState('normal');
  const [addCategory, setAddCategory] = useState('');
  const [categoryDrafts, setCategoryDrafts] = useState({});
  const [addRepeatRule, setAddRepeatRule] = useState('none');
  const [detailsTaskId, setDetailsTaskId] = useState(null);
  const [notesDraft, setNotesDraft] = useState('');
  const [subtasksDraft, setSubtasksDraft] = useState([]);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceChoice, setWorkspaceChoice] = useState('personal');
  const [workspaceMessage, setWorkspaceMessage] = useState('');
  const [filter, setFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [view, setView] = useState('list');
  const [calendarMonth, setCalendarMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(() => localDateKey(new Date()));
  const [editingDueTaskId, setEditingDueTaskId] = useState(null);
  const [editingDueValue, setEditingDueValue] = useState('');
  const [savingDueTaskId, setSavingDueTaskId] = useState(null);
  const [remindersEnabled, setRemindersEnabled] = useState(false);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(() => readStoredTasks(session.user.id).length === 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const deleteDialogRef = useRef(null);
  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (deleteDialog && dialog && !dialog.open) dialog.showModal();
    if (!deleteDialog && dialog?.open) dialog.close();
  }, [deleteDialog]);

  const refreshTasks = useCallback(async () => {
    const { data, error: queryError } = await supabase.from('tasks').select('id,title,completed,created_at,due_at,priority,category,notes,subtasks,repeat_rule,series_id,workspace_id').order('created_at', { ascending: false });
    setError('');
    if (queryError && !isNetworkFailure(queryError)) setError('Your tasks could not be loaded. Check your connection and try again.');
    else setTasks(withQueuedChanges(data || [], readQueuedChanges(session.user.id)));
    setLoading(false);
  }, [session.user.id]);
  const enqueueOfflineChange = useCallback((operation) => {
    const queue = readQueuedChanges(session.user.id);
    queue.push({ ...operation, queued_at: new Date().toISOString() });
    try { window.localStorage.setItem(taskQueueKey(session.user.id), JSON.stringify(queue)); } catch { setError('This browser could not save the offline change. Free up browser storage and retry.'); return false; }
    setPendingSyncCount(queue.length);
    return true;
  }, [session.user.id]);
  const flushOfflineChanges = useCallback(async () => {
    if (!navigator.onLine) return;
    const queue = readQueuedChanges(session.user.id);
    if (!queue.length) { setPendingSyncCount(0); return; }
    const remaining = [];
    let blocked = false;
    for (let index = 0; index < queue.length; index += 1) {
      const operation = queue[index];
      if (blocked) { remaining.push(operation); continue; }
      let result;
      if (operation.type === 'insert') result = await supabase.from('tasks').insert(operation.row);
      else if (operation.type === 'update') result = await supabase.from('tasks').update(operation.changes).eq('id', operation.id);
      else if (operation.type === 'delete') result = await supabase.from('tasks').delete().eq('id', operation.id);
      else continue;
      if (result.error && !(operation.type === 'insert' && result.error.code === '23505')) { blocked = true; remaining.push(operation); }
    }
    try { window.localStorage.setItem(taskQueueKey(session.user.id), JSON.stringify(remaining)); } catch { /* Keep the in-memory state useful if storage is unavailable. */ }
    setPendingSyncCount(remaining.length);
    if (!remaining.length) { setError(''); await refreshTasks(); }
    else if (navigator.onLine) setError('Some offline changes are still waiting to sync. Check your connection and retry.');
  }, [refreshTasks, session.user.id]);
  useEffect(() => {
    try { window.localStorage.setItem(taskCacheKey(session.user.id), JSON.stringify(tasks)); } catch { /* Cached offline access is best effort. */ }
  }, [session.user.id, tasks]);
  useEffect(() => {
    const onOffline = () => setIsOnline(false);
    const onOnline = () => { setIsOnline(true); void flushOfflineChanges(); };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (navigator.onLine) window.setTimeout(() => { void flushOfflineChanges(); }, 0);
    return () => { window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); };
  }, [flushOfflineChanges]);
  useEffect(() => {
    let active = true;
    supabase.from('tasks').select('id,title,completed,created_at,due_at,priority,category,notes,subtasks,repeat_rule,series_id,workspace_id').order('created_at', { ascending: false }).then(({ data, error: queryError }) => {
      if (!active) return;
      setError(queryError && !isNetworkFailure(queryError) ? 'Your tasks could not be loaded. Check your connection and try again.' : '');
      if (!queryError) setTasks(withQueuedChanges(data || [], readQueuedChanges(session.user.id)));
      setLoading(false);
    });
    return () => { active = false; };
  }, [session.user.id]);
  useEffect(() => {
    let active = true;
    const loadWorkspaces = async () => {
      const inviteToken = new URLSearchParams(window.location.search).get('invite') || new URLSearchParams(window.location.hash.slice(1)).get('invite') || window.localStorage.getItem('daylight-pending-workspace-invite');
      if (inviteToken) {
        const { data: joinedId, error: inviteError } = await supabase.rpc('accept_workspace_invite', { p_invite_token: inviteToken });
        window.history.replaceState({}, '', window.location.pathname);
        window.localStorage.removeItem('daylight-pending-workspace-invite');
        if (inviteError) setError('This workspace invite could not be accepted. It may have expired or belong to a different email.');
        else if (joinedId) setWorkspaceChoice(joinedId);
      }
      const { data, error: workspaceError } = await supabase.from('workspace_members').select('role,workspace:workspaces(id,name)');
      if (!active) return;
      if (workspaceError) setError('Shared workspaces could not be loaded. Run the latest Supabase schema.');
      else {
        const items = (data || []).map((membership) => ({ ...membership.workspace, role: membership.role })).filter((workspace) => workspace.id);
        setWorkspaces(items);
        setWorkspaceChoice((current) => current !== 'personal' && !items.some((workspace) => workspace.id === current) ? 'personal' : current);
      }
    };
    loadWorkspaces();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const channel = supabase.channel(`tasks-${session.user.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => refreshTasks()).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [refreshTasks, session.user.id]);
  useEffect(() => {
    const onWindowFocus = () => { if (!document.hidden) refreshTasks(); };
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onWindowFocus);
    };
  }, [refreshTasks]);

  const scopedTasks = useMemo(() => tasks.filter((task) => workspaceChoice === 'personal' ? !task.workspace_id : task.workspace_id === workspaceChoice), [tasks, workspaceChoice]);
  const completedCount = scopedTasks.filter((task) => task.completed).length;
  const visibleTasks = useMemo(() => scopedTasks.filter((task) => {
    const matchesFilter = filter === 'all' || (filter === 'active' && !task.completed) || (filter === 'completed' && task.completed);
    const searchText = `${task.title} ${task.category || ''} ${task.priority || 'normal'}`.toLowerCase();
    return matchesFilter && searchText.includes(query.trim().toLowerCase()) && (!categoryFilter || task.category === categoryFilter);
  }), [scopedTasks, filter, query, categoryFilter]);
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const monthTitle = calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const selectedDayTitle = new Date(`${selectedCalendarDay}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const calendarCells = useMemo(() => {
    const daysInMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
    const blanks = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1).getDay();
    return [...Array(blanks).fill(null), ...Array.from({ length: daysInMonth }, (_, index) => index + 1)];
  }, [calendarMonth]);
  const weekDays = useMemo(() => {
    const selected = new Date(`${selectedCalendarDay}T12:00:00`);
    selected.setDate(selected.getDate() - selected.getDay());
    return Array.from({ length: 7 }, (_, index) => new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() + index));
  }, [selectedCalendarDay]);
  const calendarTasksByDay = useMemo(() => {
    const grouped = new Map();
    visibleTasks.forEach((task) => {
      if (!task.due_at) return;
      const key = localDateKey(new Date(task.due_at));
      grouped.set(key, [...(grouped.get(key) || []), task]);
    });
    return grouped;
  }, [visibleTasks]);
  const selectedDayTasks = calendarTasksByDay.get(selectedCalendarDay) || [];
  const unscheduledTasks = visibleTasks.filter((task) => !task.due_at);

  const changeCalendarMonth = (amount) => {
    const nextMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + amount, 1);
    setCalendarMonth(nextMonth);
    setSelectedCalendarDay(localDateKey(nextMonth));
  };
  const showCurrentMonth = () => {
    const now = new Date();
    setCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedCalendarDay(localDateKey(now));
  };

  const toggleReminders = async () => {
    if (remindersEnabled) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
      }
      setRemindersEnabled(false);
      return;
    }
    if (!VAPID_PUBLIC_KEY || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setError('Push reminders need VITE_VAPID_PUBLIC_KEY in .env.local and a supported browser.');
      return;
    }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') {
      setError('Notifications are blocked. Allow them in your browser settings to enable reminders.');
      return;
    }
    let pushStage = 'browser permission';
    try {
      const registration = await navigator.serviceWorker.ready;
      pushStage = 'browser push subscription';
      const applicationServerKey = vapidKeyBytes(VAPID_PUBLIC_KEY);
      let subscription = await registration.pushManager.getSubscription();
      const existingKey = subscription?.options?.applicationServerKey;
      const keyMatches = existingKey && new Uint8Array(existingKey).every((byte, index) => byte === applicationServerKey[index]) && existingKey.byteLength === applicationServerKey.length;
      if (subscription && !keyMatches) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      pushStage = 'saving the subscription in Supabase';
      const { error: saveError } = await supabase.from('push_subscriptions').upsert({ endpoint: subscription.endpoint, subscription: subscription.toJSON() }, { onConflict: 'endpoint' });
      if (saveError) throw saveError;
      setError('');
      setRemindersEnabled(true);
    } catch (pushError) {
      const detail = `${pushError?.name || ''} ${pushError?.message || ''}`;
      if (/NotAllowedError/i.test(detail)) setError('Your browser blocked push notifications. Allow notifications for localhost in browser site settings, then retry.');
      else if (/InvalidAccessError|applicationServerKey|VAPID/i.test(detail)) setError('The VAPID public key was rejected. Check VITE_VAPID_PUBLIC_KEY in .env.local, then restart Vite.');
      else if (/42P01|PGRST205|push_subscriptions|permission denied|42501/i.test(detail)) setError('Supabase could not save your push subscription. Run the latest supabase/schema.sql in the Supabase SQL Editor, then retry.');
      else if (pushError?.name === 'AbortError' && pushStage === 'browser push subscription') setError('Your browser’s push service stopped the subscription before Supabase was contacted. Open Daylight in a regular Chrome or Edge tab (not an IDE preview or private window), allow notifications for localhost, and retry.');
      else if (pushError?.name === 'AbortError') setError(`The browser aborted while ${pushStage}. Check your connection and retry.`);
      else setError(`Push setup failed while ${pushStage} (${pushError?.name || 'unknown error'}). Check the latest Supabase schema and retry.`);
    }
  };

  const createWorkspace = async () => {
    const name = window.prompt('Name this shared workspace');
    if (!name?.trim()) return;
    const { data: workspaceId, error: createError } = await supabase.rpc('create_workspace', { workspace_name: name.trim() });
    if (createError) { setError('Workspace could not be created. Check that you have run the latest Supabase schema.'); return; }
    const { data } = await supabase.from('workspace_members').select('role,workspace:workspaces(id,name)');
    const items = (data || []).map((membership) => ({ ...membership.workspace, role: membership.role })).filter((workspace) => workspace.id);
    setWorkspaces(items);
    setWorkspaceChoice(workspaceId);
    setWorkspaceMessage('Shared workspace created. Invite a collaborator to get started.');
  };
  const inviteToWorkspace = async () => {
    const email = window.prompt('Enter the collaborator’s account email');
    if (!email?.trim()) return;
    const { data: token, error: inviteError } = await supabase.rpc('create_workspace_invite', { target_workspace_id: workspaceChoice, target_email: email.trim() });
    if (inviteError) { setError('The invitation could not be created. Only the workspace owner can invite members.'); return; }
    const invitationUrl = `${window.location.origin}/#invite=${token}`;
    try { await navigator.clipboard.writeText(invitationUrl); setWorkspaceMessage('Invitation link copied. Share it with the invited person.'); }
    catch { window.prompt('Copy this invitation link and share it with the invited person:', invitationUrl); }
  };

  const addTask = async (event) => {
    event.preventDefault(); const title = draft.trim(); if (!title || busy) return;
    if (addRepeatRule !== 'none' && !addDueAt) { setError('Add a due date and time before setting a repeating schedule.'); setShowAddDueAt(true); return; }
    setBusy(true); setError('');
    try {
      const dueAt = addDueAt ? new Date(addDueAt).toISOString() : null;
      const seriesId = addRepeatRule === 'none' ? null : crypto.randomUUID();
      const workspaceId = workspaceChoice === 'personal' ? null : workspaceChoice;
      const row = { id: crypto.randomUUID(), user_id: session.user.id, title, completed: false, created_at: new Date().toISOString(), due_at: dueAt, priority: addPriority, category: addCategory, notes: '', subtasks: [], repeat_rule: addRepeatRule, series_id: seriesId, workspace_id: workspaceId };
      const acceptTask = (task) => {
        setTasks((current) => [task, ...current]); setDraft(''); setAddDueAt(''); setShowAddDueAt(false); setAddPriority('normal'); setAddCategory(''); setAddRepeatRule('none');
      };
      if (!navigator.onLine) {
        if (enqueueOfflineChange({ type: 'insert', row })) acceptTask(row);
      } else {
        const { data, error: insertError } = await supabase.from('tasks').insert(row).select('id,title,completed,created_at,due_at,priority,category,notes,subtasks,repeat_rule,series_id,workspace_id').single();
        if (insertError && isNetworkFailure(insertError)) {
          if (enqueueOfflineChange({ type: 'insert', row })) acceptTask(row);
        } else if (insertError) {
          const detail = `${insertError.message || ''} ${insertError.details || ''} ${insertError.hint || ''}`;
          if (/row-level security|permission denied|42501/i.test(`${detail} ${insertError.code || ''}`)) {
            const reason = [insertError.code, insertError.message, insertError.details].filter(Boolean).join(': ');
            setError(`Supabase denied this task${reason ? ` (${reason})` : ''}. Confirm the latest supabase/schema.sql ran successfully in the connected project.`);
          }
          else if (/does not exist|schema cache|42P01|PGRST[0-9]+/i.test(`${detail} ${insertError.code || ''}`)) setError('The Supabase tasks table is missing or outdated. Run the latest supabase/schema.sql in your Supabase SQL Editor.');
          else setError(`Task could not be saved: ${insertError.message || 'Supabase returned an unknown error.'}`);
        } else acceptTask(data);
      }
    } catch (saveError) {
      setError(isNetworkFailure(saveError) ? 'Could not reach Supabase. Check your connection and try again.' : `Task could not be saved: ${saveError?.message || 'Unexpected error.'}`);
    } finally {
      setBusy(false);
    }
  };
  const toggleTask = async (task) => {
    setError(''); const next = !task.completed;
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: next } : item));
    let updateError = null;
    if (!navigator.onLine) enqueueOfflineChange({ type: 'update', id: task.id, changes: { completed: next } });
    else {
      const result = await supabase.from('tasks').update({ completed: next }).eq('id', task.id);
      updateError = result.error;
      if (updateError && isNetworkFailure(updateError)) { enqueueOfflineChange({ type: 'update', id: task.id, changes: { completed: next } }); updateError = null; }
    }
    if (updateError) { setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: task.completed } : item)); setError('That change could not be saved. Please try again.'); }
    else if (next && task.repeat_rule && task.repeat_rule !== 'none' && task.due_at && task.series_id) {
      const nextDueAt = nextOccurrence(task.due_at, task.repeat_rule);
      const row = { id: crypto.randomUUID(), title: task.title, completed: false, created_at: new Date().toISOString(), due_at: nextDueAt, priority: task.priority || 'normal', category: task.category || '', notes: task.notes || '', subtasks: (task.subtasks || []).map((step) => ({ id: crypto.randomUUID(), title: step.title, completed: false })), repeat_rule: task.repeat_rule, series_id: task.series_id, workspace_id: task.workspace_id || null };
      if (!navigator.onLine) { enqueueOfflineChange({ type: 'insert', row }); setTasks((current) => [row, ...current]); }
      else {
        const { data: nextTask, error: repeatError } = await supabase.from('tasks').insert(row).select('id,title,completed,created_at,due_at,priority,category,notes,subtasks,repeat_rule,series_id,workspace_id').single();
        if (repeatError && isNetworkFailure(repeatError)) { enqueueOfflineChange({ type: 'insert', row }); setTasks((current) => [row, ...current]); }
        else if (repeatError) setError('Task completed, but the next repeat could not be created. Please check your connection.');
        else setTasks((current) => [nextTask, ...current]);
      }
    }
  };
  const deleteTask = async (task) => {
    setError(''); setTasks((current) => current.filter((item) => item.id !== task.id));
    if (!navigator.onLine) enqueueOfflineChange({ type: 'delete', id: task.id });
    else {
      const { error: deleteError } = await supabase.from('tasks').delete().eq('id', task.id);
      if (deleteError && isNetworkFailure(deleteError)) enqueueOfflineChange({ type: 'delete', id: task.id });
      else if (deleteError) { setTasks((current) => [...current, task].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))); setError('That task could not be deleted. Please try again.'); }
    }
  };
  const clearCompleted = async () => {
    setError('');
    const isInCurrentWorkspace = (task) => workspaceChoice === 'personal' ? !task.workspace_id : task.workspace_id === workspaceChoice;
    const toDelete = tasks.filter((task) => task.completed && isInCurrentWorkspace(task));
    setTasks((current) => current.filter((task) => !task.completed || !isInCurrentWorkspace(task)));
    if (!navigator.onLine) { toDelete.forEach((task) => enqueueOfflineChange({ type: 'delete', id: task.id })); return; }
    let deleteQuery = supabase.from('tasks').delete().eq('completed', true);
    deleteQuery = workspaceChoice === 'personal' ? deleteQuery.is('workspace_id', null) : deleteQuery.eq('workspace_id', workspaceChoice);
    const { error: deleteError } = await deleteQuery;
    if (deleteError && isNetworkFailure(deleteError)) toDelete.forEach((task) => enqueueOfflineChange({ type: 'delete', id: task.id }));
    else if (deleteError) { await refreshTasks(); setError('Completed tasks could not be cleared. Please try again.'); }
  };
  const editTaskDueDate = (task) => {
    setEditingDueTaskId(task.id);
    setEditingDueValue(toLocalDateTime(task.due_at));
  };
  const saveTaskDueDate = async (task) => {
    setSavingDueTaskId(task.id);
    setError('');
    const dueAt = editingDueValue ? new Date(editingDueValue).toISOString() : null;
    let dueError = null;
    if (!navigator.onLine) { enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); }
    else { const result = await supabase.from('tasks').update({ due_at: dueAt }).eq('id', task.id); dueError = result.error; if (dueError && isNetworkFailure(dueError)) { enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); dueError = null; } else if (!dueError) setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); }
    if (dueError) setError('The due date could not be saved. Please try again.');
    setSavingDueTaskId(null);
    setEditingDueTaskId(null);
  };
  const moveTaskToDay = async (taskId, dateKey) => {
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;
    const target = new Date(`${dateKey}T12:00:00`);
    if (task.due_at) {
      const old = new Date(task.due_at);
      target.setHours(old.getHours(), old.getMinutes(), 0, 0);
    }
    const dueAt = target.toISOString();
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item));
    if (!navigator.onLine) enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } });
    else { const { error: moveError } = await supabase.from('tasks').update({ due_at: dueAt }).eq('id', task.id); if (moveError && isNetworkFailure(moveError)) enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); else if (moveError) { await refreshTasks(); setError('The task could not be moved. Please try again.'); } }
  };
  const updateTaskOrganization = async (task, changes) => {
    const previous = { priority: task.priority || 'normal', category: task.category || '' };
    const next = { ...previous, ...changes };
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...next } : item));
    let saveError = null;
    if (!navigator.onLine) enqueueOfflineChange({ type: 'update', id: task.id, changes });
    else { const result = await supabase.from('tasks').update(changes).eq('id', task.id); saveError = result.error; if (saveError && isNetworkFailure(saveError)) { enqueueOfflineChange({ type: 'update', id: task.id, changes }); saveError = null; } }
    if (saveError) {
      setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...previous } : item));
      setError('Priority or category could not be saved. Please try again.');
    }
    setCategoryDrafts((current) => { const nextDrafts = { ...current }; delete nextDrafts[task.id]; return nextDrafts; });
  };
  const openTaskDetails = (task) => {
    setDetailsTaskId(task.id);
    setNotesDraft(task.notes || '');
    setSubtasksDraft(Array.isArray(task.subtasks) ? task.subtasks : []);
    setSubtaskDraft('');
  };
  const saveTaskDetails = async (task) => {
    setSavingDetails(true);
    const changes = { notes: notesDraft.trim(), subtasks: subtasksDraft };
    let detailsError = null;
    if (!navigator.onLine) { enqueueOfflineChange({ type: 'update', id: task.id, changes }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...changes } : item)); }
    else { const result = await supabase.from('tasks').update(changes).eq('id', task.id); detailsError = result.error; if (detailsError && isNetworkFailure(detailsError)) { enqueueOfflineChange({ type: 'update', id: task.id, changes }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...changes } : item)); detailsError = null; } else if (!detailsError) setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...changes } : item)); }
    if (detailsError) setError('Task details could not be saved. Please try again.');
    setSavingDetails(false);
    if (!detailsError) setDetailsTaskId(null);
  };
  const exportTasks = () => {
    const backupTasks = scopedTasks;
    const file = new Blob([JSON.stringify(backupTasks, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `daylight-tasks-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importTasks = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed) || parsed.length > 500) throw new Error('Choose a Daylight JSON backup with no more than 500 tasks.');
      const seriesIds = new Map();
      const rows = parsed.map((item) => {
        if (!item || typeof item.title !== 'string' || !item.title.trim() || item.title.trim().length > 160) throw new Error('The backup includes a task with an invalid title.');
        const repeatRule = ['daily', 'weekly', 'monthly'].includes(item.repeat_rule) ? item.repeat_rule : 'none';
        if (repeatRule !== 'none' && !item.due_at) throw new Error('Repeating tasks in the backup need a due date.');
        let seriesId = null;
        if (repeatRule !== 'none') {
          const oldId = item.series_id || `import-${item.title}`;
          if (!seriesIds.has(oldId)) seriesIds.set(oldId, crypto.randomUUID());
          seriesId = seriesIds.get(oldId);
        }
        return { id: crypto.randomUUID(), created_at: new Date().toISOString(), title: item.title.trim(), completed: Boolean(item.completed), due_at: item.due_at || null, priority: ['low', 'normal', 'high'].includes(item.priority) ? item.priority : 'normal', category: typeof item.category === 'string' ? item.category.slice(0, 32) : '', notes: typeof item.notes === 'string' ? item.notes.slice(0, 4000) : '', subtasks: Array.isArray(item.subtasks) ? item.subtasks.slice(0, 100).filter((step) => step && typeof step.title === 'string').map((step) => ({ id: crypto.randomUUID(), title: step.title.slice(0, 160), completed: Boolean(step.completed) })) : [], repeat_rule: repeatRule, series_id: seriesId, workspace_id: workspaceChoice === 'personal' ? null : workspaceChoice };
      });
      if (!rows.length) throw new Error('This backup has no tasks to import.');
      if (!navigator.onLine) { rows.forEach((row) => enqueueOfflineChange({ type: 'insert', row })); setTasks((current) => [...rows, ...current]); }
      else { const { error: importError } = await supabase.from('tasks').insert(rows); if (importError && isNetworkFailure(importError)) { rows.forEach((row) => enqueueOfflineChange({ type: 'insert', row })); setTasks((current) => [...rows, ...current]); } else if (importError) throw importError; else await refreshTasks(); }
      setError(`${rows.length} ${rows.length === 1 ? 'task was' : 'tasks were'} added from the backup.`);
    } catch (importError) {
      setError(importError.message || 'This file could not be imported. Choose a valid Daylight JSON backup.');
    }
  };
  const deleteAccount = async (event) => {
    event.preventDefault(); if (deleteConfirmation !== 'DELETE' || !deletePassword || accountBusy) return;
    setAccountBusy(true); setAccountError('');
    const { error: reauthError } = await supabase.auth.signInWithPassword({ email, password: deletePassword });
    if (reauthError) { setAccountError('Your password could not be verified. Please try again.'); setAccountBusy(false); return; }
    const { error: deleteError } = await supabase.rpc('delete_my_account');
    if (deleteError) { setAccountError('Account deletion failed. Please try again or contact support.'); setAccountBusy(false); return; }
    await supabase.auth.signOut(); onSignOut();
  };

  const filterItems = [{ id: 'all', label: 'All tasks', icon: 'inbox', count: scopedTasks.length }, { id: 'active', label: 'In progress', icon: 'today', count: scopedTasks.length - completedCount }, { id: 'completed', label: 'Completed', icon: 'check', count: completedCount }];
  const email = session.user.email || 'Your account';
  return <div className="app-shell"><aside className="sidebar"><a className="brand" href="#home" aria-label="Daylight home"><span className="brand-mark"><Icon name="sun" size={21} /></span><span>daylight<span className="brand-period">.</span></span></a><div className="workspace-label">WORKSPACE</div>
    <nav className="main-nav" aria-label="Task filters">{filterItems.map((item) => <button key={item.id} className={`nav-item ${filter === item.id ? 'selected' : ''}`} onClick={() => setFilter(item.id)} aria-current={filter === item.id ? 'page' : undefined}><Icon name={item.icon} /><span>{item.label}</span><span className="nav-count">{item.count}</span></button>)}</nav>
    <div className="sidebar-bottom"><div className="avatar">{email.slice(0,1).toUpperCase()}</div><div className="profile-copy"><strong title={email}>{email}</strong><span>Personal workspace</span></div></div>
  </aside><main className="main-content" id="home"><header className="topbar"><span className="date-label"><Icon name="today" size={16} /> {today}</span><div className="topbar-actions"><span className={`local-note ${!isOnline || pendingSyncCount ? 'sync-pending' : ''}`}><span className="status-dot" />{!isOnline ? 'Offline — saved on this device' : pendingSyncCount ? `${pendingSyncCount} change${pendingSyncCount === 1 ? '' : 's'} waiting to sync` : 'Synced to your account'}</span><button className={`reminder-toggle ${remindersEnabled ? 'enabled' : ''}`} onClick={toggleReminders} aria-pressed={remindersEnabled} title={remindersEnabled ? 'Turn off due date reminders' : 'Enable due date reminders'}><Icon name="bell" size={15}/><span>{remindersEnabled ? 'Reminders on' : 'Reminders off'}</span></button><ThemeToggle theme={theme} onToggle={onToggleTheme}/><button className="topbar-signout" onClick={onSignOut} aria-label="Sign out"><Icon name="logout" size={16} /><span>Sign out</span></button><button className="topbar-delete" onClick={() => { setDeleteDialog(true); setAccountError(''); setDeleteConfirmation(''); setDeletePassword(''); }} aria-label="Delete account" title="Delete account"><Icon name="trash" size={16} /></button></div></header>
    <section className="content-wrap"><div className="welcome-row"><div><p className="eyebrow">YOUR PERSONAL SPACE</p><h1>Make room for <span>what matters.</span></h1><p className="subtitle">A little progress each day adds up to big results.</p></div><div className="progress-card"><div className="progress-ring" style={{ '--progress': `${scopedTasks.length ? Math.round(completedCount / scopedTasks.length * 100) : 0}%` }}><span>{scopedTasks.length ? Math.round(completedCount / scopedTasks.length * 100) : 0}<small>%</small></span></div><div><strong>Your progress</strong><p>{completedCount} of {scopedTasks.length} tasks done</p></div></div></div>
      <form className={`add-task ${showAddDueAt ? 'is-expanded' : ''}`} onSubmit={addTask}>
        <div className="add-task-line">
          <span className="add-icon"><Icon name="plus" /></span>
          <input aria-label="New task" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="What needs your attention?" maxLength={160} />
          <button className={`add-date-toggle ${addDueAt || addCategory || addPriority !== 'normal' ? 'has-date' : ''}`} type="button" onClick={() => setShowAddDueAt((current) => !current)} aria-expanded={showAddDueAt}>
            <Icon name="today" size={16} /><span>Details</span>
          </button>
          <button className="add-task-submit" type="submit" disabled={!draft.trim() || busy}>{busy ? 'Saving...' : 'Add task'}</button>
        </div>
        {showAddDueAt && <div className="add-task-date-row task-options-row">
          <label htmlFor="new-task-due">Due date and time</label>
          <input id="new-task-due" type="datetime-local" value={addDueAt} onChange={(event) => setAddDueAt(event.target.value)} />
          <label htmlFor="new-task-priority">Priority</label>
          <select id="new-task-priority" value={addPriority} onChange={(event) => setAddPriority(event.target.value)}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
          <label htmlFor="new-task-category">Category</label>
          <input id="new-task-category" list="task-category-options" maxLength={32} value={addCategory} onChange={(event) => setAddCategory(event.target.value)} placeholder="Type or choose a category" />
          <label htmlFor="new-task-repeat">Repeat</label>
          <select id="new-task-repeat" value={addRepeatRule} onChange={(event) => setAddRepeatRule(event.target.value)}><option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
          <button type="button" className="clear-date-button" onClick={() => { setAddDueAt(''); setAddPriority('normal'); setAddCategory(''); }}>Reset</button>
        </div>}
      </form>
      <datalist id="task-category-options"><option value="Work"/><option value="Personal"/><option value="Health"/><option value="Learning"/><option value="Other"/></datalist>

      <div className="list-toolbar">
        <div className="list-heading">
          <div className="list-heading-copy">
            <h2>{filter === 'all' ? 'Your tasks' : filter === 'active' ? 'In progress' : 'Completed'}</h2>
            <span className="task-total">{visibleTasks.length} {visibleTasks.length === 1 ? 'task' : 'tasks'}</span>
          </div>
          <div className="view-toggle" role="group" aria-label="Task view">
            <button type="button" aria-pressed={view === 'list'} className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}><Icon name="inbox" size={15} />List</button>
            <button type="button" aria-pressed={view === 'calendar'} className={view === 'calendar' ? 'active' : ''} onClick={() => setView('calendar')}><Icon name="today" size={15} />Calendar</button>
            <button type="button" aria-pressed={view === 'week'} className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>Week</button>
          </div>
        </div>
        <div className="toolbar-actions">
          <select className="workspace-filter" aria-label="Choose workspace" value={workspaceChoice} onChange={(event) => { setWorkspaceChoice(event.target.value); setCategoryFilter(''); setWorkspaceMessage(''); }}><option value="personal">Personal tasks</option>{workspaces.map((workspace) => <option value={workspace.id} key={workspace.id}>{workspace.name}</option>)}</select>
          <button className="clear-button" type="button" onClick={createWorkspace}>New shared space</button>
          {workspaces.some((workspace) => workspace.id === workspaceChoice && workspace.role === 'owner') && <button className="clear-button" type="button" onClick={inviteToWorkspace}>Invite</button>}
          <label className="search-box"><Icon name="search" size={17} /><input aria-label="Search tasks" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tasks" /></label>
          <select className="category-filter" aria-label="Filter by category" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="">All categories</option>{[...new Set(scopedTasks.map((task) => task.category).filter(Boolean))].sort().map((category) => <option key={category}>{category}</option>)}</select>
          <button className="clear-button" onClick={exportTasks} type="button">Export data</button>
          <label className="clear-button import-button">Import backup<input type="file" accept="application/json,.json" onChange={importTasks} /></label>
          {completedCount > 0 && <button className="clear-button" onClick={clearCompleted} type="button">Clear completed</button>}
        </div>
      </div>
      {workspaceMessage && <p className="workspace-success" role="status">{workspaceMessage}</p>}
      {error && <p className="workspace-error" role="alert">{error} <button onClick={() => { void refreshTasks(); void flushOfflineChanges(); }} type="button">Retry</button></p>}

      {view === 'list' ? <div className="task-list" aria-live="polite">
        {loading ? <div className="loading-state"><span className="spinner" />Loading your tasks...</div> : visibleTasks.map((task, index) => {
          const overdue = task.due_at && !task.completed && new Date(task.due_at) < new Date();
          return <article className={`task-row ${task.completed ? 'is-complete' : ''}`} key={task.id} style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }} draggable onDragStart={(event) => event.dataTransfer.setData('text/plain', task.id)}>
            <button className="task-check" onClick={() => toggleTask(task)} aria-label={task.completed ? `Mark ${task.title} as in progress` : `Complete ${task.title}`} aria-pressed={task.completed}>{task.completed && <Icon name="check" size={14} />}</button>
            <span className="task-title">{task.title}</span>
            <div className="task-meta-controls">
              <select aria-label={`Priority for ${task.title}`} className={`priority-select priority-${task.priority || 'normal'}`} value={task.priority || 'normal'} onChange={(event) => updateTaskOrganization(task, { priority: event.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
              <input aria-label={`Category for ${task.title}`} className="category-select category-input" list="task-category-options" maxLength={32} value={categoryDrafts[task.id] ?? task.category ?? ''} placeholder="Category" onChange={(event) => setCategoryDrafts((current) => ({ ...current, [task.id]: event.target.value }))} onBlur={(event) => { if (event.target.value !== (task.category || '')) updateTaskOrganization(task, { category: event.target.value.trim() }); else setCategoryDrafts((current) => { const nextDrafts = { ...current }; delete nextDrafts[task.id]; return nextDrafts; }); }} />
            </div>
            <button type="button" className="task-details-toggle" onClick={() => detailsTaskId === task.id ? setDetailsTaskId(null) : openTaskDetails(task)} aria-expanded={detailsTaskId === task.id}>Details{task.subtasks?.length ? ` · ${task.subtasks.filter((item) => item.completed).length}/${task.subtasks.length}` : ''}</button>
            <div className="task-date-area">
              {editingDueTaskId === task.id ? <div className="task-due-editor">
                <input aria-label={`Due date and time for ${task.title}`} type="datetime-local" value={editingDueValue} onChange={(event) => setEditingDueValue(event.target.value)} />
                <button type="button" onClick={() => saveTaskDueDate(task)} disabled={savingDueTaskId === task.id}>{savingDueTaskId === task.id ? 'Saving...' : 'Save'}</button>
                <button type="button" className="due-cancel" onClick={() => setEditingDueTaskId(null)}>Cancel</button>
              </div> : <>
                <button type="button" className={`task-date-button ${overdue ? 'overdue' : ''} ${task.due_at ? 'has-due-date' : ''}`} onClick={() => editTaskDueDate(task)} aria-label={task.due_at ? `Change due date for ${task.title}` : `Set due date for ${task.title}`}>
                  <Icon name="today" size={14} /><span>{task.due_at ? formatDueDate(task.due_at) : 'Add due date'}</span>
                </button>
                {!task.due_at && <span className="task-created-date">Added {new Date(task.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
                {task.repeat_rule && task.repeat_rule !== 'none' && <span className="repeat-badge">Repeats {task.repeat_rule}</span>}
              </>}
            </div>
            <button className="delete-task" onClick={() => deleteTask(task)} aria-label={`Delete ${task.title}`}><Icon name="trash" size={17} /></button>
            {detailsTaskId === task.id && <div className="task-details-panel">
              <label className="task-notes-label">Notes<textarea aria-label={`Notes for ${task.title}`} maxLength={4000} value={notesDraft} onChange={(event) => setNotesDraft(event.target.value)} placeholder="Add context or instructions…" /></label>
              <div className="subtasks-list" aria-label="Subtasks">{subtasksDraft.map((item) => <label className={`subtask-item ${item.completed ? 'done' : ''}`} key={item.id}><input type="checkbox" checked={Boolean(item.completed)} onChange={(event) => setSubtasksDraft((current) => current.map((subtask) => subtask.id === item.id ? { ...subtask, completed: event.target.checked } : subtask))} /><span>{item.title}</span><button type="button" onClick={() => setSubtasksDraft((current) => current.filter((subtask) => subtask.id !== item.id))} aria-label={`Remove subtask ${item.title}`}>×</button></label>)}</div>
              <form className="add-subtask-form" onSubmit={(event) => { event.preventDefault(); const title = subtaskDraft.trim(); if (!title) return; setSubtasksDraft((current) => [...current, { id: crypto.randomUUID(), title, completed: false }]); setSubtaskDraft(''); }}><input aria-label="New subtask" value={subtaskDraft} onChange={(event) => setSubtaskDraft(event.target.value)} placeholder="Add a step" maxLength={160} /><button type="submit" disabled={!subtaskDraft.trim()}>Add step</button></form>
              <div className="task-details-actions"><span>{subtasksDraft.filter((item) => item.completed).length} of {subtasksDraft.length} steps complete</span><button type="button" onClick={() => saveTaskDetails(task)} disabled={savingDetails}>{savingDetails ? 'Saving…' : 'Save details'}</button></div>
            </div>}
          </article>;
        })}
        {!loading && visibleTasks.length === 0 && <div className="empty-state">
          <div className="empty-icon"><Icon name={query ? 'search' : filter === 'completed' ? 'check' : 'sun'} size={24} /></div>
          <h3>{query ? 'No matching tasks' : filter === 'completed' ? 'Nothing completed yet' : scopedTasks.length ? 'You’re all caught up' : 'Start with one small thing'}</h3>
          <p>{query ? 'Try another search term.' : filter === 'completed' ? 'Tasks you finish will show up here.' : scopedTasks.length ? 'Enjoy the breathing room. Add another task whenever you’re ready.' : 'Add a task above and make today count.'}</p>
        </div>}
      </div> : <section className="calendar-view" aria-label="Task calendar">
        <div className="calendar-topline">
          <div className="calendar-month-control">
            <button type="button" className="calendar-nav" aria-label="Previous month" onClick={() => changeCalendarMonth(-1)}><Icon name="chevron-left" size={18} /></button>
            <h3>{monthTitle}</h3>
            <button type="button" className="calendar-nav" aria-label="Next month" onClick={() => changeCalendarMonth(1)}><Icon name="chevron-right" size={18} /></button>
          </div>
          <button type="button" className="calendar-today" onClick={showCurrentMonth}>Today</button>
        </div>
        <div className="calendar-grid" role="group" aria-label={monthTitle}>
          {view !== 'week' && ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <span className="calendar-weekday" key={day}>{day}</span>)}
          {view !== 'week' && calendarCells.map((day, index) => {
            if (!day) return <span className="calendar-blank" key={`blank-${index}`} aria-hidden="true" />;
            const date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), day);
            const key = localDateKey(date);
            const count = calendarTasksByDay.get(key)?.length || 0;
            const selected = key === selectedCalendarDay;
            return <button key={key} type="button" aria-label={`${date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${count ? `, ${count} ${count === 1 ? 'task' : 'tasks'}` : ''}`} aria-pressed={selected} className={`calendar-day ${selected ? 'selected' : ''} ${count ? 'has-tasks' : ''}`} onClick={() => setSelectedCalendarDay(key)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void moveTaskToDay(event.dataTransfer.getData('text/plain'), key); }}>
              <span>{day}</span>{count > 0 && <span className="calendar-task-count">{count}</span>}
            </button>;
          })}
          {view === 'week' && <div className="week-grid">{weekDays.map((date) => {
            const key = localDateKey(date);
            const dayTasks = calendarTasksByDay.get(key) || [];
            return <section key={key} className="week-column" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void moveTaskToDay(event.dataTransfer.getData('text/plain'), key); }}>
              <button type="button" className={`week-day ${key === selectedCalendarDay ? 'selected' : ''}`} onClick={() => setSelectedCalendarDay(key)}><span>{date.toLocaleDateString(undefined, { weekday: 'short' })}</span><strong>{date.getDate()}</strong></button>
              {dayTasks.map((task) => <div className="week-task" key={task.id} draggable onDragStart={(event) => event.dataTransfer.setData('text/plain', task.id)} title="Drag to another day to reschedule"><span>{task.title}</span><time>{new Date(task.due_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time></div>)}
            </section>;
          })}</div>}
        </div>
        <div className="calendar-day-panel">
          <div className="calendar-day-heading"><div><p className="eyebrow">SELECTED DAY</p><h3>{selectedDayTitle}</h3></div><span className="task-total">{selectedDayTasks.length} {selectedDayTasks.length === 1 ? 'task' : 'tasks'}</span></div>
          {selectedDayTasks.length ? <div className="calendar-agenda">{selectedDayTasks.map((task) => <div className={`calendar-agenda-item ${task.completed ? 'is-complete' : ''}`} key={task.id} draggable onDragStart={(event) => event.dataTransfer.setData('text/plain', task.id)}>
            <button className="task-check" onClick={() => toggleTask(task)} aria-label={task.completed ? `Mark ${task.title} as in progress` : `Complete ${task.title}`} aria-pressed={task.completed}>{task.completed && <Icon name="check" size={13} />}</button><span>{task.title}</span><time dateTime={task.due_at}>{new Date(task.due_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
          </div>)}</div> : <p className="calendar-empty-message">No tasks scheduled for this day.</p>}
        </div>
        {unscheduledTasks.length > 0 && <button className="unscheduled-note" type="button" onClick={() => setView('list')}><span>{unscheduledTasks.length} {unscheduledTasks.length === 1 ? 'task has' : 'tasks have'} no due date</span><span>View tasks <Icon name="chevron-right" size={14} /></span></button>}
      </section>}
      <footer className="list-footer"><span><kbd>Enter</kbd> to add a task</span><span>Personal tasks stay private; shared workspace tasks are visible to invited members <a href="/privacy.html">Privacy</a> <a href="/terms.html">Terms</a></span></footer>      {deleteDialog && <dialog ref={deleteDialogRef} className="account-dialog" aria-labelledby="delete-account-title" onCancel={(event) => { event.preventDefault(); if (!accountBusy) setDeleteDialog(false); }} onClose={() => setDeleteDialog(false)}><div className="dialog-icon"><Icon name="trash" size={19} /></div><h2 id="delete-account-title">Delete your account?</h2><p>This permanently deletes your account and all {tasks.length} of your tasks. Shared workspaces you own and their tasks will also be deleted. This can’t be undone.</p><form onSubmit={deleteAccount}><label htmlFor="delete-confirmation">Type <strong>DELETE</strong> to confirm</label><input id="delete-confirmation" autoComplete="off" autoFocus value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} /><label htmlFor="delete-password">Confirm your password</label><input id="delete-password" type="password" autoComplete="current-password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} /><div className="dialog-actions"><button type="button" className="cancel-delete" onClick={() => setDeleteDialog(false)} disabled={accountBusy}>Cancel</button><button type="submit" className="confirm-delete" disabled={deleteConfirmation !== 'DELETE' || !deletePassword || accountBusy}>{accountBusy ? 'Deleting…' : 'Delete account'}</button></div>{accountError && <p className="auth-message error-message" role="alert">{accountError}</p>}</form></dialog>}
    </section></main></div>;
}

function SetupRequired({ theme, onToggleTheme }) {
  return <main className="setup-page"><div className="setup-topbar"><a className="brand" href="#home"><span className="brand-mark"><Icon name="sun" size={21} /></span><span>daylight<span className="brand-period">.</span></span></a><ThemeToggle theme={theme} onToggle={onToggleTheme}/></div><div className="setup-card"><div className="brand-mark"><Icon name="sun" size={21} /></div><h1>Connect Daylight to Supabase</h1><p>Daylight is running, but it can’t find your Supabase project settings. Add them once to enable accounts and cloud tasks.</p><ol><li><a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Create or open your Supabase project</a>, then run <code>supabase/schema.sql</code> in its SQL Editor.</li><li>In the project folder (the one containing <code>package.json</code>), open the local settings file:<pre><code>notepad .env.local</code></pre></li><li>Add your project URL and <strong>publishable key</strong>, save the file, then stop and restart the dev server.</li></ol><pre className="env-example"><code>VITE_SUPABASE_URL=https://your-project.supabase.co<br />VITE_SUPABASE_ANON_KEY=sb_publishable_your-key</code></pre><p className="setup-hint">Use real values from Supabase, not these examples. Never put a service-role or secret key in this frontend app.</p></div></main>;
}

export default function App() {
  const [theme, setTheme] = useState(() => {
    try { return window.localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; }
    catch { return 'light'; }
  });
  const [session, setSession] = useState(null);
  const [checkingSession, setCheckingSession] = useState(isConfigured);
  const [recoveringPassword, setRecoveringPassword] = useState(false);
  useEffect(() => {
    const inviteToken = new URLSearchParams(window.location.search).get('invite') || new URLSearchParams(window.location.hash.slice(1)).get('invite');
    if (inviteToken && !session) {
      try { window.localStorage.setItem('daylight-pending-workspace-invite', inviteToken); } catch { /* The invite remains in the URL while this page is open. */ }
    }
  }, [session]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { window.localStorage.setItem(THEME_KEY, theme); } catch { /* Theme still works until the page is closed. */ }
  }, [theme]);
  const toggleTheme = () => setTheme((current) => current === 'light' ? 'dark' : 'light');
  useEffect(() => {
    if (!isConfigured) return undefined;
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => { if (mounted) { setSession(data.session); setCheckingSession(false); } });
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') setRecoveringPassword(true);
      setSession(nextSession);
    });
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);
  if (!isConfigured) return <SetupRequired theme={theme} onToggleTheme={toggleTheme} />;
  if (checkingSession) return <main className="session-loading"><span className="spinner" /><span>Loading Daylight…</span></main>;
  if (!session || recoveringPassword) return <AuthScreen onAuthenticated={setSession} initialMode={recoveringPassword ? 'reset' : 'signin'} onRecoveryComplete={() => { setSession(null); setRecoveringPassword(false); }} theme={theme} onToggleTheme={toggleTheme} />;
  return <TaskWorkspace key={session.user.id} session={session} onSignOut={() => supabase.auth.signOut()} theme={theme} onToggleTheme={toggleTheme} />;
}
