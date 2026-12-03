import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, BellRing, CalendarDays, CircleCheck, Columns3, Copy, List, Menu, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, Trash2, TriangleAlert, UserPlus, Users, X } from 'lucide-react';
import { supabase } from './supabaseClient';
import {
  REMINDER_COLUMNS, TASK_COLUMNS, greetingFor, groupTasks, isDueOn, isNetworkFailure, isOverdue, localDateKey, nextOccurrence,
  readQueuedChanges, readStoredTasks, taskCacheKey, taskQueueKey, toLocalDateTime, vapidKeyBytes, withQueuedChanges,
} from './lib/taskUtils';
import { DEFAULT_SETTINGS, browserTimeZone, reminderColumns, scheduleMessage } from './lib/reminders';
import ReminderFields from './components/ReminderFields';
import NotificationSettings from './components/NotificationSettings';
import { ThemeToggle } from './components/Brand';
import Sidebar from './components/Sidebar';
import AccountMenu from './components/AccountMenu';
import DayArc from './components/DayArc';
import TaskRow, { CategoryOptions } from './components/TaskRow';
import CalendarView from './components/CalendarView';
import Dialog from './components/Dialog';

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';
const FILTER_TITLES = { all: 'All tasks', active: 'Open', today: 'Due today', overdue: 'Overdue', completed: 'Completed' };
const PRIORITY_OPTIONS = [{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }];

const PENDING_LINK_KEY = 'daylight-pending-link';

/**
 * Links from reminder emails: ?task=<id> opens that task, ?settings=notifications opens settings.
 * The link is kept in localStorage until it has been handled, so it survives signing in first.
 */
function readPendingLink() {
  const params = new URLSearchParams(window.location.search);
  let link = { task: params.get('task'), settings: params.get('settings') };
  if (link.task || link.settings) {
    try { window.localStorage.setItem(PENDING_LINK_KEY, JSON.stringify(link)); } catch { /* Handled from memory instead. */ }
    params.delete('task'); params.delete('settings');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  } else {
    try { link = JSON.parse(window.localStorage.getItem(PENDING_LINK_KEY) || '{}') || {}; } catch { link = {}; }
  }
  return { task: /^[0-9a-f-]{36}$/i.test(link.task || '') ? link.task : null, settings: link.settings === 'notifications' };
}
const clearPendingLink = () => { try { window.localStorage.removeItem(PENDING_LINK_KEY); } catch { /* Nothing stored. */ } };

/** Next instance of a repeating task keeps its reminder; a custom reminder moves with the due date. */
function repeatedReminder(task, nextDueAt) {
  const columns = { reminder_mode: task.reminder_mode || 'none', reminder_offset_minutes: task.reminder_offset_minutes ?? null, reminder_at: null, reminder_channel: task.reminder_channel || 'default' };
  if (columns.reminder_mode === 'custom') {
    if (task.reminder_at && task.due_at) columns.reminder_at = new Date(new Date(task.reminder_at).getTime() + (new Date(nextDueAt) - new Date(task.due_at))).toISOString();
    else columns.reminder_mode = 'none';
  }
  return columns;
}

function isTypingTarget(target) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

function EmptyState({ filter, query, hasAnyTasks, onClearSearch, onFocusComposer }) {
  let title; let body; let action = null;
  if (query) { title = `No tasks match “${query}”`; body = 'Check the spelling, or search by category or priority instead.'; action = <button type="button" className="button button-quiet button-sm" onClick={onClearSearch}>Clear search</button>; }
  else if (!hasAnyTasks) { title = 'Nothing planned yet'; body = 'Add your first task above. Give it a due time and it lands on today’s arc.'; action = <button type="button" className="button button-primary button-sm" onClick={onFocusComposer}><Plus size={15} aria-hidden="true" />Add a task</button>; }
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

function SkeletonRows() {
  return <div className="skeleton-list" aria-label="Loading your tasks" role="status">
    {[72, 54, 64, 40].map((width) => <div className="skeleton-row" key={width}><span className="skeleton-check" /><span className="skeleton-line" style={{ width: `${width}%` }} /><span className="skeleton-chip" /></div>)}
  </div>;
}

export default function TaskWorkspace({ session, onSignOut, theme, onToggleTheme }) {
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
  const [addNotes, setAddNotes] = useState('');
  const [detailsTaskId, setDetailsTaskId] = useState(null);
  const [notesDraft, setNotesDraft] = useState('');
  const [subtasksDraft, setSubtasksDraft] = useState([]);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceChoice, setWorkspaceChoice] = useState('personal');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [view, setView] = useState('list');
  const [calendarMonth, setCalendarMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(() => localDateKey(new Date()));
  const [editingDueTaskId, setEditingDueTaskId] = useState(null);
  const [editingDueValue, setEditingDueValue] = useState('');
  const [savingDueTaskId, setSavingDueTaskId] = useState(null);
  const [remindersEnabled, setRemindersEnabled] = useState(false);
  const [pushError, setPushError] = useState('');
  const [notificationSettings, setNotificationSettings] = useState(() => ({ ...DEFAULT_SETTINGS, timezone: browserTimeZone() }));
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [reminderRows, setReminderRows] = useState([]);
  const [notificationDialog, setNotificationDialog] = useState(false);
  const [addReminder, setAddReminder] = useState(null);
  const [addReminderAt, setAddReminderAt] = useState('');
  const [addReminderChannel, setAddReminderChannel] = useState('default');
  const [pendingLink, setPendingLink] = useState(readPendingLink);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(() => readStoredTasks(session.user.id).length === 0);
  const [tasksFetched, setTasksFetched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [spaceDialog, setSpaceDialog] = useState(false);
  const [spaceName, setSpaceName] = useState('');
  const [spaceBusy, setSpaceBusy] = useState(false);
  const [spaceError, setSpaceError] = useState('');
  const [inviteDialog, setInviteDialog] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteLink, setInviteLink] = useState('');
  const [inviteCopied, setInviteCopied] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const composerRef = useRef(null);
  const searchRef = useRef(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const onKey = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || document.querySelector('dialog[open]')) return;
      if (event.key === 'n') { event.preventDefault(); setView('list'); composerRef.current?.focus(); }
      else if (event.key === '/') { event.preventDefault(); searchRef.current?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const refreshTasks = useCallback(async () => {
    const { data, error: queryError } = await supabase.from('tasks').select(TASK_COLUMNS).order('created_at', { ascending: false });
    setError('');
    if (queryError && !isNetworkFailure(queryError)) setError('Your tasks couldn’t be loaded. Check your connection, then retry.');
    else setTasks(withQueuedChanges(data || [], readQueuedChanges(session.user.id)));
    setLoading(false);
  }, [session.user.id]);
  const enqueueOfflineChange = useCallback((operation) => {
    const queue = readQueuedChanges(session.user.id);
    queue.push({ ...operation, queued_at: new Date().toISOString() });
    try { window.localStorage.setItem(taskQueueKey(session.user.id), JSON.stringify(queue)); } catch { setError('This browser couldn’t save the offline change. Free up browser storage, then retry.'); return false; }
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
    else if (navigator.onLine) setError('Some offline changes are still waiting to sync. Check your connection, then retry.');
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
    supabase.from('tasks').select(TASK_COLUMNS).order('created_at', { ascending: false }).then(({ data, error: queryError }) => {
      if (!active) return;
      setError(queryError && !isNetworkFailure(queryError) ? 'Your tasks couldn’t be loaded. Check your connection, then retry.' : '');
      if (!queryError) setTasks(withQueuedChanges(data || [], readQueuedChanges(session.user.id)));
      setLoading(false);
      setTasksFetched(true);
    });
    return () => { active = false; };
  }, [session.user.id]);
  useEffect(() => {
    if (!pendingLink.task && !pendingLink.settings) return undefined;
    if (pendingLink.task && !tasksFetched) return undefined;
    const timer = window.setTimeout(() => {
      if (pendingLink.settings) setNotificationDialog(true);
      if (pendingLink.task) {
        const task = tasks.find((item) => item.id === pendingLink.task);
        if (task) {
          setWorkspaceChoice(task.workspace_id || 'personal'); setFilter('all'); setQuery(''); setCategoryFilter(''); setView('list');
          setDetailsTaskId(task.id); setNotesDraft(task.notes || ''); setSubtasksDraft(Array.isArray(task.subtasks) ? task.subtasks : []); setSubtaskDraft('');
          window.setTimeout(() => document.getElementById(`task-${task.id}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 60);
        } else setError('That task couldn’t be found. It may have been deleted, or it belongs to a space you’re no longer in.');
      }
      clearPendingLink();
      setPendingLink({ task: null, settings: false });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingLink, tasksFetched, tasks]);
  const loadWorkspaceList = useCallback(async () => {
    const { data, error: workspaceError } = await supabase.from('workspace_members').select('role,workspace:workspaces(id,name)');
    if (workspaceError) return { error: workspaceError };
    return { items: (data || []).map((membership) => ({ ...membership.workspace, role: membership.role })).filter((workspace) => workspace.id) };
  }, []);
  useEffect(() => {
    let active = true;
    const loadWorkspaces = async () => {
      const inviteToken = new URLSearchParams(window.location.search).get('invite') || new URLSearchParams(window.location.hash.slice(1)).get('invite') || window.localStorage.getItem('daylight-pending-workspace-invite');
      if (inviteToken) {
        const { data: joinedId, error: inviteAcceptError } = await supabase.rpc('accept_workspace_invite', { p_invite_token: inviteToken });
        window.history.replaceState({}, '', window.location.pathname);
        window.localStorage.removeItem('daylight-pending-workspace-invite');
        if (inviteAcceptError) setError('This workspace invite couldn’t be accepted. It may have expired, or it was sent to a different email.');
        else if (joinedId) { setWorkspaceChoice(joinedId); setNotice('You joined a shared space.'); }
      }
      const { items, error: workspaceError } = await loadWorkspaceList();
      if (!active) return;
      if (workspaceError) setError('Shared spaces couldn’t be loaded. Run the latest supabase/schema.sql in your Supabase project.');
      else {
        setWorkspaces(items);
        setWorkspaceChoice((current) => current !== 'personal' && !items.some((workspace) => workspace.id === current) ? 'personal' : current);
      }
    };
    loadWorkspaces();
    return () => { active = false; };
  }, [loadWorkspaceList]);
  const refreshReminders = useCallback(async () => {
    try {
      const { data, error: reminderError } = await supabase.from('task_reminders').select(REMINDER_COLUMNS).order('scheduled_at', { ascending: false }).limit(300);
      if (!reminderError && Array.isArray(data)) setReminderRows(data);
    } catch { /* Delivery status is supplementary; tasks keep working without it. */ }
  }, []);
  useEffect(() => {
    let active = true;
    const loadSettings = async () => {
      await refreshReminders();
      try {
        const { data, error: settingsError } = await supabase.from('notification_settings').select('*').maybeSingle();
        if (!active) return;
        if (data) setNotificationSettings(data);
        else if (!settingsError) {
          // First visit: store defaults with this browser's time zone so reminder times read correctly.
          const defaults = { ...DEFAULT_SETTINGS, timezone: browserTimeZone() };
          const { data: created } = await supabase.rpc('save_my_notification_settings', {
            p_email_enabled: defaults.email_enabled, p_sms_enabled: false, p_default_channel: defaults.default_channel, p_default_offset_minutes: defaults.default_offset_minutes, p_timezone: defaults.timezone,
          });
          if (active && created) setNotificationSettings(created);
        }
      } catch { /* Defaults stay in place; saving settings reports any problem. */ }
      if (active) setSettingsLoaded(true);
    };
    loadSettings();
    return () => { active = false; };
  }, [refreshReminders]);
  useEffect(() => {
    // Reflect an existing browser push subscription in the settings switch.
    navigator.serviceWorker?.getRegistration?.('/')
      .then((registration) => registration?.pushManager?.getSubscription())
      .then((subscription) => { if (subscription && VAPID_PUBLIC_KEY) setRemindersEnabled(true); })
      .catch(() => {});
  }, []);
  useEffect(() => {
    const channel = supabase.channel(`tasks-${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => { refreshTasks(); refreshReminders(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'task_reminders' }, () => refreshReminders())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [refreshTasks, refreshReminders, session.user.id]);
  useEffect(() => {
    const onWindowFocus = () => { if (!document.hidden) { refreshTasks(); refreshReminders(); } };
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onWindowFocus);
    };
  }, [refreshTasks, refreshReminders]);

  const todayKey = localDateKey(now);
  const scopedTasks = useMemo(() => tasks.filter((task) => workspaceChoice === 'personal' ? !task.workspace_id : task.workspace_id === workspaceChoice), [tasks, workspaceChoice]);
  const completedCount = scopedTasks.filter((task) => task.completed).length;
  const dueTodayCount = scopedTasks.filter((task) => isDueOn(task, todayKey)).length;
  const overdueCount = scopedTasks.filter((task) => isOverdue(task, now)).length;
  const visibleTasks = useMemo(() => scopedTasks.filter((task) => {
    const matchesFilter = filter === 'all'
      || (filter === 'active' && !task.completed)
      || (filter === 'completed' && task.completed)
      || (filter === 'today' && isDueOn(task, todayKey))
      || (filter === 'overdue' && isOverdue(task, now));
    const searchText = `${task.title} ${task.category || ''} ${task.priority || 'normal'}`.toLowerCase();
    return matchesFilter && searchText.includes(query.trim().toLowerCase()) && (!categoryFilter || task.category === categoryFilter);
  }), [scopedTasks, filter, query, categoryFilter, todayKey, now]);
  const taskGroups = useMemo(() => groupTasks(visibleTasks, now), [visibleTasks, now]);
  const categories = useMemo(() => [...new Set(scopedTasks.map((task) => task.category).filter(Boolean))].sort(), [scopedTasks]);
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
    grouped.forEach((dayTasks) => dayTasks.sort((a, b) => new Date(a.due_at) - new Date(b.due_at)));
    return grouped;
  }, [visibleTasks]);
  const unscheduledTasks = visibleTasks.filter((task) => !task.due_at);
  const currentWorkspace = workspaces.find((workspace) => workspace.id === workspaceChoice);
  const scopeName = currentWorkspace?.name || 'Personal';
  const isOwner = currentWorkspace?.role === 'owner';

  const changeCalendarMonth = (amount) => {
    const nextMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + amount, 1);
    setCalendarMonth(nextMonth);
    setSelectedCalendarDay(localDateKey(nextMonth));
  };
  const shiftWeek = (amount) => {
    const next = new Date(`${selectedCalendarDay}T12:00:00`);
    next.setDate(next.getDate() + amount * 7);
    setSelectedCalendarDay(localDateKey(next));
    setCalendarMonth(new Date(next.getFullYear(), next.getMonth(), 1));
  };
  const showCurrentMonth = () => {
    const today = new Date();
    setCalendarMonth(new Date(today.getFullYear(), today.getMonth(), 1));
    setSelectedCalendarDay(localDateKey(today));
  };
  const selectCalendarDay = (key) => {
    setSelectedCalendarDay(key);
    const date = new Date(`${key}T12:00:00`);
    if (date.getMonth() !== calendarMonth.getMonth() || date.getFullYear() !== calendarMonth.getFullYear()) setCalendarMonth(new Date(date.getFullYear(), date.getMonth(), 1));
  };
  const chooseWorkspace = (id) => { setWorkspaceChoice(id); setCategoryFilter(''); setDetailsTaskId(null); };

  const reportPushError = (message) => { setError(message); setPushError(message); };
  const toggleReminders = async () => {
    setPushError('');
    if (remindersEnabled) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
      }
      setRemindersEnabled(false);
      setNotice('Reminders turned off.');
      return;
    }
    if (!VAPID_PUBLIC_KEY || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      reportPushError('Push reminders need VITE_VAPID_PUBLIC_KEY in .env.local and a browser that supports push notifications.');
      return;
    }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') {
      reportPushError('Notifications are blocked. Allow them in your browser’s site settings to turn on reminders.');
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
      setError(''); setPushError('');
      setRemindersEnabled(true);
      setNotice('Reminders on. You’ll get a notification when a task is due.');
    } catch (pushError) {
      const detail = `${pushError?.name || ''} ${pushError?.message || ''}`;
      if (/NotAllowedError/i.test(detail)) reportPushError('Your browser blocked push notifications. Allow notifications for this site in browser settings, then retry.');
      else if (/InvalidAccessError|applicationServerKey|VAPID/i.test(detail)) reportPushError('The VAPID public key was rejected. Check VITE_VAPID_PUBLIC_KEY in .env.local, then restart Vite.');
      else if (/42P01|PGRST205|push_subscriptions|permission denied|42501/i.test(detail)) reportPushError('Supabase couldn’t save your push subscription. Run the latest supabase/schema.sql in the Supabase SQL Editor, then retry.');
      else if (pushError?.name === 'AbortError' && pushStage === 'browser push subscription') reportPushError('Your browser’s push service stopped the subscription before Supabase was contacted. Open Daylight in a regular Chrome or Edge tab (not an IDE preview or private window), allow notifications, and retry.');
      else if (pushError?.name === 'AbortError') reportPushError(`The browser stopped while ${pushStage}. Check your connection, then retry.`);
      else reportPushError(`Push setup failed while ${pushStage} (${pushError?.name || 'unknown error'}). Check the latest Supabase schema, then retry.`);
    }
  };

  const saveNotificationSettings = async (next) => {
    try {
      const { data, error: saveError } = await supabase.rpc('save_my_notification_settings', {
        p_email_enabled: next.email_enabled, p_sms_enabled: next.sms_enabled, p_default_channel: next.default_channel,
        p_default_offset_minutes: next.default_offset_minutes, p_timezone: next.timezone,
      });
      if (saveError) {
        if (/schema cache|does not exist|PGRST202|42883/i.test(`${saveError.code} ${saveError.message}`)) return 'Notification settings need the latest supabase/schema.sql. Run it in the Supabase SQL Editor.';
        return saveError.message || 'Settings couldn’t be saved. Try again.';
      }
      setNotificationSettings(data);
      refreshReminders();
      return null;
    } catch (saveError) {
      return isNetworkFailure(saveError) ? 'You’re offline. Reconnect, then change notification settings.' : 'Settings couldn’t be saved. Try again.';
    }
  };
  const openNotificationSettings = () => { setPushError(''); setNotificationDialog(true); refreshReminders(); };

  /** Save a task's reminder configuration; the database reschedules delivery from it. */
  const updateTaskReminder = async (task, columns) => {
    const previous = { reminder_mode: task.reminder_mode || 'none', reminder_offset_minutes: task.reminder_offset_minutes ?? null, reminder_at: task.reminder_at ?? null, reminder_channel: task.reminder_channel || 'default' };
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...columns } : item));
    let saveError = null; let offline = false;
    if (!navigator.onLine) offline = enqueueOfflineChange({ type: 'update', id: task.id, changes: columns });
    else {
      const result = await supabase.from('tasks').update(columns).eq('id', task.id);
      saveError = result.error;
      if (saveError && isNetworkFailure(saveError)) { offline = enqueueOfflineChange({ type: 'update', id: task.id, changes: columns }); saveError = null; }
    }
    if (saveError) {
      setTasks((current) => current.map((item) => item.id === task.id ? { ...item, ...previous } : item));
      setError('The reminder couldn’t be saved. Try again.');
      return;
    }
    if (offline) setNotice('Saved offline. The reminder will be scheduled when you reconnect.');
    else setNotice(columns.reminder_mode === 'none' ? 'Reminder turned off. Nothing will be sent for this task.' : scheduleMessage({ ...task, ...columns }, notificationSettings) || 'Reminder saved.');
    refreshReminders();
  };
  const noticeIfReminderMoved = (task, dueAt) => {
    if (task.reminder_mode !== 'offset') return;
    const message = scheduleMessage({ ...task, due_at: dueAt }, notificationSettings);
    if (message) setNotice(`Due date saved. ${message}`);
  };

  const openSpaceDialog = () => { setSpaceName(''); setSpaceError(''); setSpaceDialog(true); setSidebarOpen(false); };
  const createWorkspace = async (event) => {
    event.preventDefault();
    const name = spaceName.trim();
    if (!name || spaceBusy) return;
    setSpaceBusy(true); setSpaceError('');
    const { data: workspaceId, error: createError } = await supabase.rpc('create_workspace', { workspace_name: name });
    if (createError) { setSpaceError('The space couldn’t be created. Check that the latest Supabase schema has been run.'); setSpaceBusy(false); return; }
    const { items } = await loadWorkspaceList();
    if (items) setWorkspaces(items);
    chooseWorkspace(workspaceId);
    setSpaceBusy(false); setSpaceDialog(false);
    setNotice(`Created “${name}”. Invite someone to start planning together.`);
  };
  const openInviteDialog = () => { setInviteEmail(''); setInviteError(''); setInviteLink(''); setInviteCopied(false); setInviteDialog(true); };
  const copyInviteLink = async (link) => {
    try { await navigator.clipboard.writeText(link); setInviteCopied(true); return true; }
    catch { setInviteCopied(false); return false; }
  };
  const inviteToWorkspace = async (event) => {
    event.preventDefault();
    const email = inviteEmail.trim();
    if (!email || inviteBusy) return;
    setInviteBusy(true); setInviteError('');
    const { data: token, error: createInviteError } = await supabase.rpc('create_workspace_invite', { target_workspace_id: workspaceChoice, target_email: email });
    setInviteBusy(false);
    if (createInviteError) { setInviteError('The invitation couldn’t be created. Only the owner of a space can invite people.'); return; }
    const invitationUrl = `${window.location.origin}/#invite=${token}`;
    setInviteLink(invitationUrl);
    await copyInviteLink(invitationUrl);
  };

  const resetReminderDraft = () => { setAddReminder(null); setAddReminderAt(''); setAddReminderChannel('default'); };
  const resetComposer = () => { setDraft(''); setAddDueAt(''); setShowAddDueAt(false); setAddPriority('normal'); setAddCategory(''); setAddNotes(''); setAddRepeatRule('none'); resetReminderDraft(); };
  // Until the user picks a reminder, a task with a due time gets their default reminder.
  const defaultReminderChoice = notificationSettings.default_offset_minutes == null ? 'none' : String(notificationSettings.default_offset_minutes);
  const composerReminder = addReminder ?? (addDueAt ? defaultReminderChoice : 'none');
  const addTask = async (event) => {
    event.preventDefault(); const title = draft.trim(); if (!title || busy) return;
    if (addRepeatRule !== 'none' && !addDueAt) { setError('Add a due date and time before setting a repeating schedule.'); setShowAddDueAt(true); return; }
    if (composerReminder === 'custom' && !addReminderAt) { setError('Choose when the custom reminder should be sent.'); setShowAddDueAt(true); return; }
    if (!['none', 'custom'].includes(composerReminder) && !addDueAt) { setError('Add a due date for this reminder, or choose a custom reminder time.'); setShowAddDueAt(true); return; }
    setBusy(true); setError('');
    try {
      const dueAt = addDueAt ? new Date(addDueAt).toISOString() : null;
      const seriesId = addRepeatRule === 'none' ? null : crypto.randomUUID();
      const workspaceId = workspaceChoice === 'personal' ? null : workspaceChoice;
      const reminder = reminderColumns(composerReminder, addReminderAt, composerReminder === 'none' ? 'default' : addReminderChannel);
      const row = { id: crypto.randomUUID(), user_id: session.user.id, title, completed: false, created_at: new Date().toISOString(), due_at: dueAt, priority: addPriority, category: addCategory, notes: addNotes.trim(), subtasks: [], repeat_rule: addRepeatRule, series_id: seriesId, workspace_id: workspaceId, ...reminder };
      const acceptTask = (task, offline = false) => {
        setTasks((current) => [task, ...current]); resetComposer();
        if (reminder.reminder_mode === 'none') return;
        if (offline) setNotice('Task saved offline. Its reminder will be scheduled when you reconnect.');
        else { const message = scheduleMessage(row, notificationSettings); if (message) setNotice(`Task added. ${message}`); refreshReminders(); }
      };
      if (!navigator.onLine) {
        if (enqueueOfflineChange({ type: 'insert', row })) acceptTask(row, true);
      } else {
        const { data, error: insertError } = await supabase.from('tasks').insert(row).select(TASK_COLUMNS).single();
        if (insertError && isNetworkFailure(insertError)) {
          if (enqueueOfflineChange({ type: 'insert', row })) acceptTask(row, true);
        } else if (insertError) {
          const detail = `${insertError.message || ''} ${insertError.details || ''} ${insertError.hint || ''}`;
          if (/row-level security|permission denied|42501/i.test(`${detail} ${insertError.code || ''}`)) {
            const reason = [insertError.code, insertError.message, insertError.details].filter(Boolean).join(': ');
            setError(`Supabase denied this task${reason ? ` (${reason})` : ''}. Confirm the latest supabase/schema.sql ran successfully in the connected project.`);
          }
          else if (/does not exist|schema cache|42P01|PGRST[0-9]+/i.test(`${detail} ${insertError.code || ''}`)) setError('The Supabase tasks table is missing or outdated. Run the latest supabase/schema.sql in your Supabase SQL Editor.');
          else setError(`Task couldn’t be saved: ${insertError.message || 'Supabase returned an unknown error.'}`);
        } else acceptTask(data);
      }
    } catch (saveError) {
      setError(isNetworkFailure(saveError) ? 'Couldn’t reach Supabase. Check your connection, then try again.' : `Task couldn’t be saved: ${saveError?.message || 'Unexpected error.'}`);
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
    if (updateError) { setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: task.completed } : item)); setError('That change couldn’t be saved. Try again.'); }
    else if (next && task.repeat_rule && task.repeat_rule !== 'none' && task.due_at && task.series_id) {
      const nextDueAt = nextOccurrence(task.due_at, task.repeat_rule);
      const row = { id: crypto.randomUUID(), title: task.title, completed: false, created_at: new Date().toISOString(), due_at: nextDueAt, priority: task.priority || 'normal', category: task.category || '', notes: task.notes || '', subtasks: (task.subtasks || []).map((step) => ({ id: crypto.randomUUID(), title: step.title, completed: false })), repeat_rule: task.repeat_rule, series_id: task.series_id, workspace_id: task.workspace_id || null, ...repeatedReminder(task, nextDueAt) };
      if (!navigator.onLine) { enqueueOfflineChange({ type: 'insert', row }); setTasks((current) => [row, ...current]); }
      else {
        const { data: nextTask, error: repeatError } = await supabase.from('tasks').insert(row).select(TASK_COLUMNS).single();
        if (repeatError && isNetworkFailure(repeatError)) { enqueueOfflineChange({ type: 'insert', row }); setTasks((current) => [row, ...current]); }
        else if (repeatError) setError('Task completed, but the next repeat couldn’t be created. Check your connection.');
        else setTasks((current) => [nextTask, ...current]);
      }
      setNotice(`Done. The next “${task.title}” is scheduled.`);
    }
  };
  const deleteTask = async (task) => {
    setError(''); setTasks((current) => current.filter((item) => item.id !== task.id));
    if (detailsTaskId === task.id) setDetailsTaskId(null);
    if (!navigator.onLine) { enqueueOfflineChange({ type: 'delete', id: task.id }); setNotice('Task deleted.'); }
    else {
      const { error: deleteError } = await supabase.from('tasks').delete().eq('id', task.id);
      if (deleteError && isNetworkFailure(deleteError)) { enqueueOfflineChange({ type: 'delete', id: task.id }); setNotice('Task deleted.'); }
      else if (deleteError) { setTasks((current) => [...current, task].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))); setError('That task couldn’t be deleted. Try again.'); }
      else setNotice('Task deleted.');
    }
  };
  const clearCompleted = async () => {
    setError('');
    const isInCurrentWorkspace = (task) => workspaceChoice === 'personal' ? !task.workspace_id : task.workspace_id === workspaceChoice;
    const toDelete = tasks.filter((task) => task.completed && isInCurrentWorkspace(task));
    setTasks((current) => current.filter((task) => !task.completed || !isInCurrentWorkspace(task)));
    const cleared = `Cleared ${toDelete.length} completed ${toDelete.length === 1 ? 'task' : 'tasks'}.`;
    if (!navigator.onLine) { toDelete.forEach((task) => enqueueOfflineChange({ type: 'delete', id: task.id })); setNotice(cleared); return; }
    let deleteQuery = supabase.from('tasks').delete().eq('completed', true);
    deleteQuery = workspaceChoice === 'personal' ? deleteQuery.is('workspace_id', null) : deleteQuery.eq('workspace_id', workspaceChoice);
    const { error: deleteError } = await deleteQuery;
    if (deleteError && isNetworkFailure(deleteError)) { toDelete.forEach((task) => enqueueOfflineChange({ type: 'delete', id: task.id })); setNotice(cleared); }
    else if (deleteError) { await refreshTasks(); setError('Completed tasks couldn’t be cleared. Try again.'); }
    else setNotice(cleared);
  };
  const editTaskDueDate = (task) => {
    setEditingDueTaskId(task.id);
    setEditingDueValue(toLocalDateTime(task.due_at));
  };
  const saveTaskDueDate = async (task, valueOverride) => {
    setSavingDueTaskId(task.id);
    setError('');
    const value = valueOverride ?? editingDueValue;
    const dueAt = value ? new Date(value).toISOString() : null;
    let dueError = null;
    if (!navigator.onLine) { enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); }
    else { const result = await supabase.from('tasks').update({ due_at: dueAt }).eq('id', task.id); dueError = result.error; if (dueError && isNetworkFailure(dueError)) { enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); dueError = null; } else if (!dueError) setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item)); }
    if (dueError) setError('The due date couldn’t be saved. Try again.');
    else if (navigator.onLine) { noticeIfReminderMoved(task, dueAt); refreshReminders(); }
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
    if (dueAt === task.due_at) return;
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, due_at: dueAt } : item));
    setSelectedCalendarDay(dateKey);
    if (!navigator.onLine) enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } });
    else { const { error: moveError } = await supabase.from('tasks').update({ due_at: dueAt }).eq('id', task.id); if (moveError && isNetworkFailure(moveError)) enqueueOfflineChange({ type: 'update', id: task.id, changes: { due_at: dueAt } }); else if (moveError) { await refreshTasks(); setError('The task couldn’t be moved. Try again.'); } else { noticeIfReminderMoved(task, dueAt); refreshReminders(); } }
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
      setError('Priority or category couldn’t be saved. Try again.');
    }
    setCategoryDrafts((current) => { const nextDrafts = { ...current }; delete nextDrafts[task.id]; return nextDrafts; });
  };
  const commitCategory = (task, value) => {
    if (value !== (task.category || '')) updateTaskOrganization(task, { category: value.trim() });
    else setCategoryDrafts((current) => { const nextDrafts = { ...current }; delete nextDrafts[task.id]; return nextDrafts; });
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
    if (detailsError) setError('Task details couldn’t be saved. Try again.');
    setSavingDetails(false);
    if (!detailsError) { setDetailsTaskId(null); setNotice('Notes and steps saved.'); }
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
    setNotice(`Exported ${backupTasks.length} ${backupTasks.length === 1 ? 'task' : 'tasks'} from ${scopeName}.`);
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
      setError('');
      setNotice(`Imported ${rows.length} ${rows.length === 1 ? 'task' : 'tasks'} into ${scopeName}.`);
    } catch (importError) {
      setError(importError.message || 'This file couldn’t be imported. Choose a valid Daylight JSON backup.');
    }
  };
  const email = session.user.email || 'Your account';
  const deleteAccount = async (event) => {
    event.preventDefault(); if (deleteConfirmation !== 'DELETE' || !deletePassword || accountBusy) return;
    setAccountBusy(true); setAccountError('');
    const { error: reauthError } = await supabase.auth.signInWithPassword({ email, password: deletePassword });
    if (reauthError) { setAccountError('That password didn’t match. Try again.'); setAccountBusy(false); return; }
    const { error: deleteError } = await supabase.rpc('delete_my_account');
    if (deleteError) { setAccountError('Account deletion failed. Try again, or contact support if it keeps failing.'); setAccountBusy(false); return; }
    await supabase.auth.signOut(); onSignOut();
  };
  const openDeleteDialog = () => { setAccountError(''); setDeleteConfirmation(''); setDeletePassword(''); setDeleteDialog(true); };

  const views = [
    { id: 'all', label: 'All tasks', count: scopedTasks.length },
    { id: 'active', label: 'Open', count: scopedTasks.length - completedCount },
    { id: 'today', label: 'Due today', count: dueTodayCount },
    { id: 'overdue', label: 'Overdue', count: overdueCount },
    { id: 'completed', label: 'Completed', count: completedCount },
  ];
  const hasComposerOptions = Boolean(addDueAt || addCategory || addNotes || addPriority !== 'normal' || addRepeatRule !== 'none' || addReminder !== null);
  const remindersByTask = useMemo(() => {
    const grouped = new Map();
    reminderRows.forEach((row) => grouped.set(row.task_id, [...(grouped.get(row.task_id) || []), row]));
    return grouped;
  }, [reminderRows]);
  const recentDeliveries = useMemo(() => {
    const titles = new Map(tasks.map((task) => [task.id, task.title]));
    return reminderRows.filter((row) => row.status !== 'cancelled')
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 10)
      .map((row) => ({ ...row, taskTitle: titles.get(row.task_id) }));
  }, [reminderRows, tasks]);
  const accountEmailConfirmed = Boolean(session.user.email_confirmed_at || session.user.confirmed_at);
  const reminderHandlers = { byTask: remindersByTask, settings: notificationSettings, email, onSave: updateTaskReminder, onOpenSettings: openNotificationSettings };
  const deliveryOn = notificationSettings.email_enabled || notificationSettings.sms_enabled;
  const greetingSummary = [
    dueTodayCount ? `${dueTodayCount} ${dueTodayCount === 1 ? 'task' : 'tasks'} due today` : 'Nothing due today',
    overdueCount ? `${overdueCount} overdue` : null,
  ].filter(Boolean).join(', ');
  const rowHandlers = {
    due: { editingId: editingDueTaskId, value: editingDueValue, savingId: savingDueTaskId, onChange: setEditingDueValue, onEdit: editTaskDueDate, onSave: saveTaskDueDate, onCancel: () => setEditingDueTaskId(null) },
    details: { openId: detailsTaskId, onOpen: openTaskDetails, onClose: () => setDetailsTaskId(null), onSave: saveTaskDetails, saving: savingDetails, notes: notesDraft, setNotes: setNotesDraft, subtasks: subtasksDraft, setSubtasks: setSubtasksDraft, subtaskDraft, setSubtaskDraft },
  };
  const showGroupHeadings = filter === 'all' || filter === 'active';

  return <div className="app-shell">
    <a className="skip-link" href="#main">Skip to tasks</a>
    <Sidebar views={views} filter={filter} onFilter={setFilter} workspaces={workspaces} workspaceChoice={workspaceChoice} onWorkspace={chooseWorkspace} onNewSpace={openSpaceDialog} isOnline={isOnline} pendingSyncCount={pendingSyncCount} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

    <div className="main-column">
      <header className="topbar">
        <button type="button" className="icon-button topbar-menu" onClick={() => setSidebarOpen(true)} aria-label="Open navigation"><Menu size={19} aria-hidden="true" /></button>
        <div className="topbar-scope">
          {currentWorkspace ? <Users size={16} aria-hidden="true" /> : null}
          <span className="topbar-scope-name">{scopeName}</span>
          {currentWorkspace && <span className="scope-badge">Shared</span>}
          {isOwner && <button type="button" className="button button-quiet button-sm" onClick={openInviteDialog}><UserPlus size={15} aria-hidden="true" />Invite</button>}
        </div>
        <div className="topbar-actions">
          {(!isOnline || pendingSyncCount > 0) && <span className="topbar-sync" role="status">{!isOnline ? 'Offline' : `${pendingSyncCount} to sync`}</span>}
          <button type="button" className={`icon-button with-label reminder-toggle ${deliveryOn ? 'is-on' : ''}`} onClick={openNotificationSettings} aria-haspopup="dialog" aria-label="Reminders" title="Email, SMS and browser reminder settings">
            {deliveryOn ? <Bell size={17} aria-hidden="true" /> : <BellOff size={17} aria-hidden="true" />}<span>Reminders</span>
          </button>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} compact />
          <AccountMenu email={email} scopeName={scopeName} onExport={exportTasks} onImport={importTasks} onSignOut={onSignOut} onDeleteAccount={openDeleteDialog} onNotificationSettings={openNotificationSettings} />
        </div>
      </header>

      <main className="workspace" id="main" tabIndex={-1}>
        <section className="today-header">
          <div className="today-copy">
            <p className="today-date">{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
            <h1>{greetingFor(now)}.</h1>
            <p className="today-summary">
              {greetingSummary}.
              {overdueCount > 0 && filter !== 'overdue' && <> <button type="button" className="text-button" onClick={() => { setFilter('overdue'); setView('list'); }}>Review overdue</button></>}
            </p>
          </div>
          <DayArc tasks={scopedTasks} />
        </section>

        <form className={`composer ${showAddDueAt ? 'is-expanded' : ''}`} onSubmit={addTask}>
          <div className="composer-line">
            <Plus size={19} className="composer-icon" aria-hidden="true" />
            <input ref={composerRef} aria-label="New task" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={currentWorkspace ? `Add a task to ${scopeName}` : 'What needs doing?'} maxLength={160} />
            <kbd className="composer-kbd" aria-hidden="true">N</kbd>
            <button className={`button button-ghost composer-options ${hasComposerOptions ? 'has-values' : ''}`} type="button" onClick={() => setShowAddDueAt((current) => !current)} aria-expanded={showAddDueAt} aria-controls="composer-options">
              <SlidersHorizontal size={16} aria-hidden="true" /><span>Details</span>{hasComposerOptions && <span className="dot" aria-label="(set)" />}
            </button>
            <button className="button button-primary" type="submit" disabled={!draft.trim() || busy}>{busy ? 'Adding…' : 'Add task'}</button>
          </div>
          {showAddDueAt && <div className="composer-fields" id="composer-options">
            <div className="field">
              <label className="field-label" htmlFor="new-task-due">Due date and time</label>
              <input id="new-task-due" type="datetime-local" value={addDueAt} onChange={(event) => setAddDueAt(event.target.value)} />
            </div>
            <div className="field">
              <span className="field-label" id="new-task-priority-label">Priority</span>
              <div className="segmented" role="group" aria-labelledby="new-task-priority-label">
                {PRIORITY_OPTIONS.map((option) => <button key={option.id} type="button" className={`priority-${option.id}`} aria-pressed={addPriority === option.id} onClick={() => setAddPriority(option.id)}>{option.label}</button>)}
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="new-task-category">Category</label>
              <input id="new-task-category" list="task-category-options" maxLength={32} value={addCategory} onChange={(event) => setAddCategory(event.target.value)} placeholder="Type or choose" />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="new-task-repeat">Repeat</label>
              <select id="new-task-repeat" value={addRepeatRule} onChange={(event) => setAddRepeatRule(event.target.value)}><option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
            </div>
            <div className="field composer-wide">
              <label className="field-label" htmlFor="new-task-notes">Description <span className="field-label-count">Optional</span></label>
              <textarea id="new-task-notes" rows={2} maxLength={4000} value={addNotes} onChange={(event) => setAddNotes(event.target.value)} placeholder="Context, links or instructions" />
            </div>
            <div className="composer-reminder">
              <ReminderFields idPrefix="new-task" choice={composerReminder} onChoice={setAddReminder} customAt={addReminderAt} onCustomAt={setAddReminderAt}
                channel={addReminderChannel} onChannel={setAddReminderChannel} hasDue={Boolean(addDueAt)} settings={notificationSettings} email={email} onOpenSettings={openNotificationSettings} />
            </div>
            <button type="button" className="text-button composer-reset" onClick={() => { setAddDueAt(''); setAddPriority('normal'); setAddCategory(''); setAddNotes(''); setAddRepeatRule('none'); resetReminderDraft(); }} disabled={!hasComposerOptions}>Reset details</button>
          </div>}
        </form>
        <CategoryOptions />

        <div className="toolbar">
          <div className="toolbar-title">
            <h2>{FILTER_TITLES[filter]}</h2>
            <span className="count-pill">{visibleTasks.length}</span>
          </div>
          <div className="segmented view-switch" role="group" aria-label="Task view">
            <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15} aria-hidden="true" />List</button>
            <button type="button" aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}><CalendarDays size={15} aria-hidden="true" />Month</button>
            <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}><Columns3 size={15} aria-hidden="true" />Week</button>
          </div>
          <div className="toolbar-filters">
            <label className="search">
              <Search size={16} aria-hidden="true" />
              <input ref={searchRef} type="search" aria-label="Search tasks" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tasks" />
              {query ? <button type="button" className="icon-button icon-button-sm" onClick={() => setQuery('')} aria-label="Clear search"><X size={14} aria-hidden="true" /></button> : <kbd aria-hidden="true">/</kbd>}
            </label>
            <select className="select-compact" aria-label="Filter by category" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              <option value="">All categories</option>
              {categories.map((category) => <option key={category}>{category}</option>)}
            </select>
            {completedCount > 0 && <button className="button button-ghost button-sm" onClick={clearCompleted} type="button"><Trash2 size={15} aria-hidden="true" />Clear completed</button>}
          </div>
        </div>

        {error && <div className="banner banner-error" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <p>{error}</p>
          <button onClick={() => { void refreshTasks(); void flushOfflineChanges(); }} type="button" className="button button-quiet button-sm"><RefreshCw size={14} aria-hidden="true" />Retry</button>
          <button onClick={() => setError('')} type="button" className="icon-button icon-button-sm" aria-label="Dismiss message"><X size={15} aria-hidden="true" /></button>
        </div>}

        {view === 'list' ? <div className="task-panel" aria-live="polite" aria-busy={loading}>
          {loading ? <SkeletonRows /> : visibleTasks.length === 0
            ? <EmptyState filter={filter} query={query} hasAnyTasks={scopedTasks.length > 0} onClearSearch={() => setQuery('')} onFocusComposer={() => composerRef.current?.focus()} />
            : taskGroups.map((group) => <section className={`task-group group-${group.id}`} key={group.id} aria-label={showGroupHeadings || taskGroups.length > 1 ? group.label : FILTER_TITLES[filter]}>
              {(showGroupHeadings || taskGroups.length > 1) && <h3 className="task-group-title">{group.label}<span>{group.tasks.length}</span></h3>}
              {group.tasks.map((task) => <TaskRow key={task.id} task={task} now={now} onToggle={toggleTask} onDelete={deleteTask} due={rowHandlers.due} details={rowHandlers.details} reminders={reminderHandlers}
                organization={{ categoryDraft: categoryDrafts[task.id], onCategoryDraft: (value) => setCategoryDrafts((current) => ({ ...current, [task.id]: value })), onCategoryBlur: commitCategory, onUpdate: updateTaskOrganization }} />)}
            </section>)}
        </div> : <CalendarView mode={view === 'week' ? 'week' : 'month'} calendarMonth={calendarMonth} calendarCells={calendarCells} weekDays={weekDays} tasksByDay={calendarTasksByDay}
          selectedDay={selectedCalendarDay} onSelectDay={selectCalendarDay} onChangeMonth={changeCalendarMonth} onShiftWeek={shiftWeek} onShowToday={showCurrentMonth} onMoveTask={moveTaskToDay}
          onToggle={toggleTask} unscheduledCount={unscheduledTasks.length} onShowList={() => setView('list')} now={now} />}

        <footer className="workspace-foot">
          <p><kbd>N</kbd> new task <kbd>/</kbd> search</p>
          <p>{currentWorkspace ? 'Tasks in this space are visible to everyone invited to it.' : 'Personal tasks are private to your account.'}</p>
        </footer>
      </main>
    </div>

    {notice && <div className="toast" role="status"><CircleCheck size={17} aria-hidden="true" /><span>{notice}</span><button type="button" className="icon-button icon-button-sm" onClick={() => setNotice('')} aria-label="Dismiss"><X size={14} aria-hidden="true" /></button></div>}

    <Dialog open={spaceDialog} onClose={() => setSpaceDialog(false)} busy={spaceBusy} labelledBy="space-dialog-title" title="New shared space" description="A shared space has its own task list. Everyone you invite can see, add and complete its tasks." icon={<Sparkles size={19} aria-hidden="true" />}>
      <form className="dialog-form" onSubmit={createWorkspace}>
        <div className="field"><label className="field-label" htmlFor="space-name">Space name</label><input id="space-name" autoFocus maxLength={80} value={spaceName} onChange={(event) => setSpaceName(event.target.value)} placeholder="e.g. Thesis group, Flat 4B" /></div>
        {spaceError && <p className="form-message is-error" role="alert">{spaceError}</p>}
        <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={() => setSpaceDialog(false)} disabled={spaceBusy}>Cancel</button><button type="submit" className="button button-primary" disabled={!spaceName.trim() || spaceBusy}>{spaceBusy ? 'Creating…' : 'Create space'}</button></div>
      </form>
    </Dialog>

    <Dialog open={inviteDialog} onClose={() => setInviteDialog(false)} busy={inviteBusy} labelledBy="invite-dialog-title" title={`Invite to ${scopeName}`} description="Invitations are tied to one email address and expire. The person needs a Daylight account with that email." icon={<UserPlus size={19} aria-hidden="true" />}>
      {inviteLink ? <div className="dialog-form">
        <p className="form-message is-success" role="status">{inviteCopied ? 'Invitation link copied. Send it to them however you like.' : 'Invitation created. Copy the link below and send it to them.'}</p>
        <div className="copy-field"><input readOnly value={inviteLink} aria-label="Invitation link" onFocus={(event) => event.target.select()} /><button type="button" className="button button-quiet button-sm" onClick={() => copyInviteLink(inviteLink)}><Copy size={14} aria-hidden="true" />{inviteCopied ? 'Copied' : 'Copy'}</button></div>
        <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={() => { setInviteLink(''); setInviteEmail(''); setInviteCopied(false); }}>Invite someone else</button><button type="button" className="button button-primary" onClick={() => setInviteDialog(false)}>Done</button></div>
      </div> : <form className="dialog-form" onSubmit={inviteToWorkspace}>
        <div className="field"><label className="field-label" htmlFor="invite-email">Their account email</label><input id="invite-email" type="email" autoFocus maxLength={254} value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="name@example.com" /></div>
        {inviteError && <p className="form-message is-error" role="alert">{inviteError}</p>}
        <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={() => setInviteDialog(false)} disabled={inviteBusy}>Cancel</button><button type="submit" className="button button-primary" disabled={!inviteEmail.trim() || inviteBusy}>{inviteBusy ? 'Creating link…' : 'Create invite link'}</button></div>
      </form>}
    </Dialog>

    <Dialog open={notificationDialog} onClose={() => setNotificationDialog(false)} size="wide" labelledBy="notification-dialog-title" title="Notification settings"
      description="Reminders are sent by the server at the time you choose, so they arrive even when Daylight is closed." icon={<BellRing size={19} aria-hidden="true" />}>
      {settingsLoaded ? <NotificationSettings settings={notificationSettings} onSave={saveNotificationSettings} onSettingsReplaced={(next) => { setNotificationSettings(next); refreshReminders(); }}
        email={email} emailConfirmed={accountEmailConfirmed} deliveries={recentDeliveries}
        push={VAPID_PUBLIC_KEY ? { enabled: remindersEnabled, onToggle: toggleReminders, error: pushError } : null} /> : <SkeletonRows />}
      <div className="dialog-actions"><button type="button" className="button button-primary" onClick={() => setNotificationDialog(false)}>Done</button></div>
    </Dialog>

    <Dialog open={deleteDialog} onClose={() => setDeleteDialog(false)} busy={accountBusy} tone="danger" labelledBy="delete-account-title" title="Delete your account?" icon={<Trash2 size={19} aria-hidden="true" />}
      description={`This permanently deletes your account and all ${tasks.length} of your tasks. Shared spaces you own, and their tasks, are deleted too. This can’t be undone.`}>
      <form className="dialog-form" onSubmit={deleteAccount}>
        <div className="field"><label className="field-label" htmlFor="delete-confirmation">Type <strong>DELETE</strong> to confirm</label><input id="delete-confirmation" autoComplete="off" autoFocus value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} /></div>
        <div className="field"><label className="field-label" htmlFor="delete-password">Your password</label><input id="delete-password" type="password" autoComplete="current-password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} /></div>
        {accountError && <p className="form-message is-error" role="alert">{accountError}</p>}
        <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={() => setDeleteDialog(false)} disabled={accountBusy}>Cancel</button><button type="submit" className="button button-danger" disabled={deleteConfirmation !== 'DELETE' || !deletePassword || accountBusy}>{accountBusy ? 'Deleting…' : 'Delete account'}</button></div>
      </form>
    </Dialog>
  </div>;
}
