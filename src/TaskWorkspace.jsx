import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, Bell, BellOff, BellRing, CalendarClock, CalendarDays, CalendarSync, Columns3, FileText, List, Menu, RefreshCw, Search, Settings2, Trash2, TriangleAlert, X } from 'lucide-react';
import { supabase } from './supabaseClient';
import {
  REMINDER_COLUMNS, byNewest, greetingFor, groupTasks, isDueOn, isNetworkFailure, isOverdue, localDateKey, nextOccurrence,
  personLabel, readQueuedChanges, readStoredTasks, taskCacheKey, toLocalDateTime, withQueuedChanges,
} from './lib/taskUtils';
import { DEFAULT_SETTINGS, browserTimeZone, reminderColumns, scheduleMessage } from './lib/reminders';
import { fetchTasks, hasAssignmentColumns, hasEstimateColumn } from './lib/tasksApi';
import { parseSearch } from './lib/smartSearch';
import { readCorrections, rememberCategory } from './lib/aiMemory';
import useSpaceMembers from './hooks/useSpaceMembers';
import SpaceOverview from './components/SpaceOverview';
import useTaskSync, { NOT_CHANGED } from './hooks/useTaskSync';
import useUndoableDelete, { UNDO_WINDOW_MS } from './hooks/useUndoableDelete';
import useWorkspaces from './hooks/useWorkspaces';
import usePushReminders, { VAPID_PUBLIC_KEY } from './hooks/usePushReminders';
import NotificationSettings from './components/NotificationSettings';
import { ThemeToggle } from './components/Brand';
import Sidebar from './components/Sidebar';
import AccountMenu from './components/AccountMenu';
import DayArc from './components/DayArc';
import TaskRow, { CategoryOptions } from './components/TaskRow';
import CalendarView from './components/CalendarView';
import Composer from './components/Composer';
import Dialog from './components/Dialog';
import DeleteAccountDialog from './components/DeleteAccountDialog';
import ImportDialog from './components/ImportDialog';
import ExportDialog from './components/ExportDialog';
import { toTaskRows } from './lib/importTasks';
import { aiAvailable, createAssistant, prefetchAssistant } from './lib/aiApi';
import { InviteDialog, ManageSpaceDialog, NewSpaceDialog } from './components/SpaceDialogs';
import { EmptyState, SkeletonRows, Toast } from './components/Feedback';
import { CatchUpDialog, InsightsDialog, PlanDialog, SpaceSummaryDialog } from './components/SmartDialogs';
import ChatPanel, { ChatButton } from './components/ChatPanel';
import { localToIso, proposalChanges } from './lib/chatApi';

const FILTER_TITLES = { all: 'All tasks', active: 'Open', today: 'Due today', overdue: 'Overdue', completed: 'Completed' };
const PENDING_LINK_KEY = 'daylight-pending-link';
const LOAD_ERROR = 'Your tasks couldn’t be loaded. Check your connection, then retry.';
const REALTIME_BATCH_MS = 300;
const JUST_SAVED_MS = 60000;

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

const inScope = (task, workspaceChoice) => (workspaceChoice === 'personal' ? !task.workspace_id : task.workspace_id === workspaceChoice);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function TaskWorkspace({ session, onSignOut, theme, onToggleTheme }) {
  const userId = session.user.id;
  const [tasks, setTasks] = useState(() => readStoredTasks(userId));
  const [loading, setLoading] = useState(() => readStoredTasks(userId).length === 0);
  const [tasksFetched, setTasksFetched] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [now, setNow] = useState(() => new Date());

  const [filter, setFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [moveRequest, setMoveRequest] = useState(null);
  const [query, setQuery] = useState('');
  const [view, setView] = useState('list');
  const [workspaceChoice, setWorkspaceChoice] = useState('personal');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(() => localDateKey(new Date()));

  const [detailsTaskId, setDetailsTaskId] = useState(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [subtasksDraft, setSubtasksDraft] = useState([]);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [categoryDrafts, setCategoryDrafts] = useState({});
  const [editingDueTaskId, setEditingDueTaskId] = useState(null);
  const [editingDueValue, setEditingDueValue] = useState('');
  const [savingDueTaskId, setSavingDueTaskId] = useState(null);

  const [notificationSettings, setNotificationSettings] = useState(() => ({ ...DEFAULT_SETTINGS, timezone: browserTimeZone() }));
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [reminderRows, setReminderRows] = useState([]);
  const [pendingLink, setPendingLink] = useState(readPendingLink);

  // 'notifications' | 'new-space' | 'invite' | 'manage-space' | 'delete-account' | 'import' | 'export' | 'plan' | 'catch-up' | 'space-summary' | 'ai-insights'
  const [dialog, setDialog] = useState(null);
  // The AI assistant: the free built-in one, or Gemini when the server has a key. aiDrafts: tasks
  // the AI found in the "Fill with AI" box, shown in the import preview when there's more than one.
  const [aiEngine, setAiEngine] = useState('local');
  // The built-in assistant also learns from the categories you choose (kept in this browser only).
  const assistant = useMemo(() => createAssistant(aiEngine, { personal: () => readCorrections(userId) }), [aiEngine, userId]);
  const [aiDrafts, setAiDrafts] = useState(null);
  const [chatOpen, setChatOpen] = useState(false);
  useEffect(() => {
    let active = true;
    aiAvailable().then((available) => { if (active && available) setAiEngine('gemini'); });
    // Fetch the built-in assistant while the browser is idle, so its buttons work offline too.
    const idle = window.requestIdleCallback ? window.requestIdleCallback(prefetchAssistant, { timeout: 10000 }) : window.setTimeout(prefetchAssistant, 4000);
    return () => { active = false; if (window.cancelIdleCallback && window.requestIdleCallback) window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, []);
  const composerRef = useRef(null);
  const searchRef = useRef(null);

  const setNotice = useCallback((value) => setToast(value ? (typeof value === 'string' ? { text: value, id: Date.now() } : { ...value, id: Date.now() }) : null), []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), toast.action ? UNDO_WINDOW_MS : 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const onKey = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || document.querySelector('dialog[open]')) return;
      if (event.key === 'n') { event.preventDefault(); setView('list'); composerRef.current?.focus(); }
      else if (event.key === '/') { event.preventDefault(); searchRef.current?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    try { window.localStorage.setItem(taskCacheKey(userId), JSON.stringify(tasks)); } catch { /* Cached offline access is best effort. */ }
  }, [userId, tasks]);

  // --- Server state ------------------------------------------------------------------------
  const hiddenRef = useRef(() => false);
  // Tasks the server has just added. A list requested a moment before they were saved arrives
  // without them; they stay (as they are on screen now) until a list that includes them arrives.
  const justSaved = useRef(new Map()); // id -> when it was saved
  const rememberSaved = useCallback((id) => { justSaved.current.set(id, Date.now()); }, []);
  const fromServer = useCallback((rows, current = []) => {
    const serverRows = rows || [];
    serverRows.forEach((task) => justSaved.current.delete(task.id));
    justSaved.current.forEach((savedAt, id) => { if (Date.now() - savedAt > JUST_SAVED_MS) justSaved.current.delete(id); });
    const kept = current.filter((task) => justSaved.current.has(task.id));
    return withQueuedChanges([...kept, ...serverRows], readQueuedChanges(userId)).filter((task) => !hiddenRef.current(task.id));
  }, [userId]);
  const [legacySchema, setLegacySchema] = useState(false);
  const refreshTasks = useCallback(async () => {
    const { data, error: queryError, legacySchema: legacy } = await fetchTasks();
    if (legacy) setLegacySchema(true);
    // A failed refresh keeps the list you have (offline, the cached tasks stay on screen) and only
    // clears its own error message, never one from something else such as a rejected invitation.
    if (queryError) { if (!isNetworkFailure(queryError)) setError(LOAD_ERROR); }
    else { setError((current) => (current === LOAD_ERROR ? '' : current)); setTasks((current) => fromServer(data, current)); }
    setLoading(false);
  }, [fromServer]);
  const refreshReminders = useCallback(async () => {
    try {
      const { data, error: reminderError } = await supabase.from('task_reminders').select(REMINDER_COLUMNS).order('scheduled_at', { ascending: false }).limit(300);
      if (!reminderError && Array.isArray(data)) setReminderRows(data);
    } catch { /* Delivery status is supplementary; tasks keep working without it. */ }
  }, []);

  const sync = useTaskSync(userId, {
    onError: setError,
    onFlushed: async ({ hadErrors }) => { if (!hadErrors) setError(''); await refreshTasks(); },
  });
  const { persist, enqueue } = sync;

  /** Server delete for tasks whose undo window closed. Rolls back the list if the server refuses. */
  const commitDeletes = useCallback(async (doomed, { background = false } = {}) => {
    if (!doomed.length) return;
    const ids = doomed.map((task) => task.id);
    if (!navigator.onLine) { if (!background) enqueue(...ids.map((id) => ({ type: 'delete', id }))); return; }
    let result;
    try { result = await supabase.from('tasks').delete().in('id', ids); } catch (thrown) { result = { error: thrown }; }
    if (!result.error || background) return;
    if (isNetworkFailure(result.error)) { enqueue(...ids.map((id) => ({ type: 'delete', id }))); return; }
    setTasks((current) => [...current, ...doomed.filter((task) => !current.some((item) => item.id === task.id))].sort(byNewest));
    setError(`${doomed.length === 1 ? 'That task' : 'Those tasks'} couldn’t be deleted. Try again.`);
  }, [enqueue]);
  const undoable = useUndoableDelete({ commit: commitDeletes, enqueue });
  useEffect(() => { hiddenRef.current = undoable.isHidden; }, [undoable.isHidden]);

  useEffect(() => {
    let active = true;
    fetchTasks({ redetect: true }).then(({ data, error: queryError, legacySchema: legacy }) => {
      if (!active) return;
      if (legacy) setLegacySchema(true);
      if (queryError && !isNetworkFailure(queryError)) setError(LOAD_ERROR);
      if (!queryError) setTasks((current) => fromServer(data, current));
      setLoading(false);
      setTasksFetched(true);
    });
    return () => { active = false; };
  }, [fromServer]);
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
    // One change can arrive as several events (a task and its reminder rows, or a whole import), so
    // events within a moment of each other share one refresh.
    const due = { tasks: false, reminders: false };
    let timer = null;
    const schedule = (what) => {
      due[what] = true;
      if (what === 'tasks') due.reminders = true;
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (due.tasks) refreshTasks();
        if (due.reminders) refreshReminders();
        due.tasks = false; due.reminders = false;
      }, REALTIME_BATCH_MS);
    };
    const channel = supabase.channel(`tasks-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => schedule('tasks'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'task_reminders' }, () => schedule('reminders'))
      .subscribe();
    return () => { if (timer) window.clearTimeout(timer); supabase.removeChannel(channel); };
  }, [refreshTasks, refreshReminders, userId]);
  useEffect(() => {
    const onWindowFocus = () => { if (!document.hidden) { refreshTasks(); refreshReminders(); } };
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onWindowFocus);
    return () => { window.removeEventListener('focus', onWindowFocus); document.removeEventListener('visibilitychange', onWindowFocus); };
  }, [refreshTasks, refreshReminders]);

  const spaces = useWorkspaces({
    userId,
    onError: setError,
    onJoined: (workspaceId) => { setWorkspaceChoice(workspaceId); setNotice('You joined a shared space.'); },
  });
  const { workspaces } = spaces;
  // If the space being viewed disappears (removed by its owner, deleted, or left on another device),
  // go back to Personal and say why. Spaces you leave or delete here are expected, so no notice.
  const knownSpaces = useRef(new Map());
  const departing = useRef(new Set());
  useEffect(() => { workspaces.forEach((workspace) => knownSpaces.current.set(workspace.id, workspace.name)); }, [workspaces]);
  useEffect(() => {
    if (!spaces.loaded || workspaceChoice === 'personal' || workspaces.some((workspace) => workspace.id === workspaceChoice)) return undefined;
    const lostId = workspaceChoice;
    const timer = window.setTimeout(() => {
      setWorkspaceChoice('personal'); setAssigneeFilter(''); setDetailsTaskId(null);
      setTasks((current) => current.filter((task) => task.workspace_id !== lostId));
      const name = knownSpaces.current.get(lostId);
      if (!departing.current.delete(lostId) && name) setNotice(`You no longer have access to “${name}”. Showing your personal tasks.`);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [spaces.loaded, workspaces, workspaceChoice, setNotice]);

  const push = usePushReminders({ onError: setError, onNotice: setNotice });
  // Signing out first stops this browser's push reminders, so the next person to use it doesn't
  // see yours.
  const signOut = async () => { await push.release(); onSignOut(); };
  useEffect(() => {
    if (!legacySchema) return undefined;
    const timer = window.setTimeout(() => setNotice('Run the latest supabase/schema.sql in Supabase to assign tasks and use the newest space features.'), 0);
    return () => window.clearTimeout(timer);
  }, [legacySchema, setNotice]);

  const openDetails = useCallback((task) => {
    setDetailsTaskId(task.id);
    setTitleDraft(task.title);
    setNotesDraft(task.notes || '');
    setSubtasksDraft(Array.isArray(task.subtasks) ? task.subtasks : []);
    setSubtaskDraft('');
  }, []);

  useEffect(() => {
    if (!pendingLink.task && !pendingLink.settings) return undefined;
    if (pendingLink.task && !tasksFetched) return undefined;
    const timer = window.setTimeout(() => {
      if (pendingLink.settings) setDialog('notifications');
      if (pendingLink.task) {
        const task = tasks.find((item) => item.id === pendingLink.task);
        if (task) {
          setWorkspaceChoice(task.workspace_id || 'personal'); setFilter('all'); setQuery(''); setCategoryFilter(''); setView('list');
          openDetails(task);
          window.setTimeout(() => document.getElementById(`task-${task.id}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 60);
        } else setError('That task couldn’t be found. It may have been deleted, or it belongs to a space you’re no longer in.');
      }
      clearPendingLink();
      setPendingLink({ task: null, settings: false });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingLink, tasksFetched, tasks, openDetails]);
  // A reminder notification clicked while Daylight is already open opens its task here.
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker?.addEventListener) return undefined;
    const onMessage = async (event) => {
      if (event.data?.type !== 'daylight-open-link' || typeof event.data.url !== 'string') return;
      let params;
      try { params = new URL(event.data.url).searchParams; } catch { return; }
      const task = params.get('task');
      const link = { task: /^[0-9a-f-]{36}$/i.test(task || '') ? task : null, settings: params.get('settings') === 'notifications' };
      if (!link.task && !link.settings) return;
      if (link.task) await refreshTasks();
      setPendingLink(link);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [refreshTasks]);

  // --- Derived lists -----------------------------------------------------------------------
  const todayKey = localDateKey(now);
  const scopedTasks = useMemo(() => tasks.filter((task) => inScope(task, workspaceChoice)), [tasks, workspaceChoice]);
  const completedCount = scopedTasks.filter((task) => task.completed).length;
  const dueTodayCount = scopedTasks.filter((task) => isDueOn(task, todayKey)).length;
  const overdueTasks = useMemo(() => scopedTasks.filter((task) => isOverdue(task, now)), [scopedTasks, now]);
  const overdueCount = overdueTasks.length;
  const search = useMemo(() => parseSearch(query), [query]);
  const visibleTasks = useMemo(() => {
    const dayKey = localDateKey(now);
    return scopedTasks.filter((task) => {
      const matchesFilter = filter === 'all'
        || (filter === 'active' && !task.completed)
        || (filter === 'completed' && task.completed)
        || (filter === 'today' && isDueOn(task, dayKey))
        || (filter === 'overdue' && isOverdue(task, now));
      const matchesAssignee = !assigneeFilter
        || (assigneeFilter === 'none' ? !task.assigned_to : task.assigned_to === (assigneeFilter === 'me' ? userId : assigneeFilter));
      return matchesFilter && matchesAssignee && search.matches(task, now) && (!categoryFilter || task.category === categoryFilter);
    });
  }, [scopedTasks, filter, search, categoryFilter, assigneeFilter, userId, now]);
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
  const unscheduledCount = visibleTasks.filter((task) => !task.due_at).length;
  const currentWorkspace = workspaces.find((workspace) => workspace.id === workspaceChoice);
  const { members, reload: reloadMembers } = useSpaceMembers(currentWorkspace?.id || null, spaces.listMembers, workspaces);
  const people = useMemo(() => new Map(members.map((member) => [member.user_id, member])), [members]);
  const canAssign = Boolean(currentWorkspace) && !legacySchema;
  const scopeName = currentWorkspace?.name || 'Personal';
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

  // --- Navigation --------------------------------------------------------------------------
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
  const chooseWorkspace = (id) => { setWorkspaceChoice(id); setCategoryFilter(''); setAssigneeFilter(''); setDetailsTaskId(null); };

  // --- Task changes ------------------------------------------------------------------------
  const patchLocal = (id, changes) => setTasks((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)));

  /**
   * Apply `changes` to a task straight away, then save them (or queue them offline).
   * On a server error the previous values come back and `failure` is shown.
   * Resolves to 'saved', 'queued' or 'failed'.
   */
  const saveTaskChanges = async (task, changes, failure) => {
    const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, task[key]]));
    patchLocal(task.id, changes);
    const { error: saveError, queued } = await persist({ type: 'update', id: task.id, changes });
    if (saveError?.code === NOT_CHANGED.code) {
      // Deleted elsewhere, or you lost access to it: show what's actually saved.
      patchLocal(task.id, previous); setError(NOT_CHANGED.message); refreshTasks(); return 'failed';
    }
    if (saveError) { patchLocal(task.id, previous); setError(failure); return 'failed'; }
    return queued ? 'queued' : 'saved';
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
  const openNotificationSettings = () => { push.clearPushError(); setDialog('notifications'); refreshReminders(); };

  /** Save a task's reminder configuration; the database reschedules delivery from it. */
  const updateTaskReminder = async (task, columns) => {
    const outcome = await saveTaskChanges(task, columns, 'The reminder couldn’t be saved. Try again.');
    if (outcome === 'failed') return;
    if (outcome === 'queued') setNotice('Saved offline. The reminder will be scheduled when you reconnect.');
    else setNotice(columns.reminder_mode === 'none' ? 'Reminder turned off. Nothing will be sent for this task.' : scheduleMessage({ ...task, ...columns }, notificationSettings) || 'Reminder saved.');
    refreshReminders();
  };
  const noticeIfReminderMoved = (task, dueAt) => {
    if (task.reminder_mode !== 'offset') return;
    const message = scheduleMessage({ ...task, due_at: dueAt }, notificationSettings);
    if (message) setNotice(`Due date saved. ${message}`);
  };

  const addTask = async ({ title, dueAt, priority, category, notes, repeatRule, reminder, assignedTo, steps = [], estimateMinutes = null, aiCategory = null, workspaceId }) => {
    setError('');
    const row = {
      id: crypto.randomUUID(), user_id: userId, title, completed: false, created_at: new Date().toISOString(), due_at: dueAt, priority, category, notes,
      subtasks: steps.map((step) => ({ id: crypto.randomUUID(), title: step, completed: false })),
      repeat_rule: repeatRule, series_id: repeatRule === 'none' ? null : crypto.randomUUID(), workspace_id: workspaceId !== undefined ? workspaceId : (workspaceChoice === 'personal' ? null : workspaceChoice), ...reminder,
      ...(assignedTo && workspaceChoice !== 'personal' && workspaceId === undefined ? { assigned_to: assignedTo } : {}),
      ...(estimateMinutes && hasEstimateColumn() ? { estimate_minutes: estimateMinutes } : {}),
    };
    try {
      const { error: insertError, queued, data } = await persist({ type: 'insert', row }, { returning: true });
      if (insertError) {
        const detail = `${insertError.message || ''} ${insertError.details || ''} ${insertError.hint || ''} ${insertError.code || ''}`;
        if (/row-level security|permission denied|42501/i.test(detail)) {
          const reason = [insertError.code, insertError.message, insertError.details].filter(Boolean).join(': ');
          setError(`Supabase denied this task${reason ? ` (${reason})` : ''}. Confirm the latest supabase/schema.sql ran successfully in the connected project.`);
        } else if (/does not exist|schema cache|42P01|PGRST[0-9]+/i.test(detail)) setError('The Supabase tasks table is missing or outdated. Run the latest supabase/schema.sql in your Supabase SQL Editor.');
        else setError(`Task couldn’t be saved: ${insertError.message || 'Supabase returned an unknown error.'}`);
        return false;
      }
      if (!queued) rememberSaved((data || row).id);
      setTasks((current) => [queued ? row : (data || row), ...current]);
      // A category you chose (or corrected) teaches the built-in assistant your categories.
      if (category && category !== aiCategory) rememberCategory(userId, title, category);
      // One notice that says everything, rather than a second one replacing the first.
      const notes = [];
      if (assignedTo && assignedTo !== userId) notes.push(`Assigned to ${personLabel(people.get(assignedTo), userId)}.`);
      if (reminder.reminder_mode !== 'none') {
        if (queued) notes.push('Saved offline. Its reminder will be scheduled when you reconnect.');
        else { const message = scheduleMessage(row, notificationSettings); if (message) notes.push(message); refreshReminders(); }
      }
      if (notes.length) setNotice(`Task added. ${notes.join(' ')}`);
      return true;
    } catch (saveError) {
      setError(isNetworkFailure(saveError) ? 'Couldn’t reach Supabase. Check your connection, then try again.' : `Task couldn’t be saved: ${saveError?.message || 'Unexpected error.'}`);
      return false;
    }
  };

  const toggleTask = async (task) => {
    setError('');
    const next = !task.completed;
    const outcome = await saveTaskChanges(task, { completed: next }, 'That change couldn’t be saved. Try again.');
    if (outcome === 'failed' || !next || !task.repeat_rule || task.repeat_rule === 'none' || !task.due_at || !task.series_id) return;
    const nextDueAt = nextOccurrence(task.due_at, task.repeat_rule);
    const row = {
      id: crypto.randomUUID(), title: task.title, completed: false, created_at: new Date().toISOString(), due_at: nextDueAt, priority: task.priority || 'normal', category: task.category || '', notes: task.notes || '',
      subtasks: (task.subtasks || []).map((step) => ({ id: crypto.randomUUID(), title: step.title, completed: false })), repeat_rule: task.repeat_rule, series_id: task.series_id, workspace_id: task.workspace_id || null, ...repeatedReminder(task, nextDueAt),
      ...(task.assigned_to && hasAssignmentColumns() ? { assigned_to: task.assigned_to } : {}),
      ...(task.estimate_minutes && hasEstimateColumn() ? { estimate_minutes: task.estimate_minutes } : {}),
    };
    const { error: repeatError, queued, data } = await persist({ type: 'insert', row }, { returning: true });
    if (repeatError?.code === '23505') {
      // Completed, reopened and completed again: the next one was already created the first time.
      setNotice(`Done. The next “${task.title}” is already scheduled.`);
      refreshTasks();
      return;
    }
    if (repeatError) { setError('Task completed, but the next repeat couldn’t be created. Check your connection.'); return; }
    if (!queued) rememberSaved((data || row).id);
    setTasks((current) => [queued ? row : (data || row), ...current]);
    setNotice(`Done. The next “${task.title}” is scheduled.`);
  };

  /** Hide tasks now and delete them after the undo window, with an Undo button in the toast. */
  const deleteWithUndo = (doomed, message) => {
    if (!doomed.length) return;
    setError('');
    const ids = new Set(doomed.map((task) => task.id));
    ids.forEach((id) => justSaved.current.delete(id));
    setTasks((current) => current.filter((item) => !ids.has(item.id)));
    if (ids.has(detailsTaskId)) setDetailsTaskId(null);
    const batchId = undoable.schedule(doomed);
    setNotice({
      text: message,
      action: { label: 'Undo', onClick: () => {
        const restored = undoable.undo(batchId);
        if (!restored) return;
        setTasks((current) => [...current, ...restored.filter((task) => !current.some((item) => item.id === task.id))].sort(byNewest));
        setNotice(restored.length === 1 ? 'Task restored.' : `${plural(restored.length, 'task')} restored.`);
      } },
    });
  };
  const deleteTask = (task) => deleteWithUndo([task], 'Task deleted.');
  const clearCompleted = () => {
    const done = tasks.filter((task) => task.completed && inScope(task, workspaceChoice));
    deleteWithUndo(done, `Cleared ${plural(done.length, 'completed task')}.`);
  };

  const editTaskDueDate = (task) => { setEditingDueTaskId(task.id); setEditingDueValue(toLocalDateTime(task.due_at)); };
  const saveTaskDueDate = async (task, valueOverride) => {
    setSavingDueTaskId(task.id);
    setError('');
    const value = valueOverride ?? editingDueValue;
    const dueAt = value ? new Date(value).toISOString() : null;
    const outcome = await saveTaskChanges(task, { due_at: dueAt }, 'The due date couldn’t be saved. Try again.');
    if (outcome === 'saved') { noticeIfReminderMoved(task, dueAt); refreshReminders(); }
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
    setSelectedCalendarDay(dateKey);
    const outcome = await saveTaskChanges(task, { due_at: dueAt }, 'The task couldn’t be moved. Try again.');
    if (outcome === 'saved') { noticeIfReminderMoved(task, dueAt); refreshReminders(); }
  };
  const clearCategoryDraft = (taskId) => setCategoryDrafts((current) => { const next = { ...current }; delete next[taskId]; return next; });
  const updateTaskOrganization = async (task, changes) => {
    const outcome = await saveTaskChanges(task, changes, 'Priority, category or time needed couldn’t be saved. Try again.');
    clearCategoryDraft(task.id);
    if (outcome !== 'failed' && changes.category) rememberCategory(userId, task.title, changes.category);
  };

  // --- AI planning -------------------------------------------------------------------------
  /** Save new due dates one by one; a custom reminder moves with its task. Offers Undo. */
  const rescheduleTasks = async (moves, message) => {
    setError('');
    const done = [];
    for (const { task, due_at: dueAt } of moves) {
      const iso = new Date(dueAt).toISOString();
      if (iso === task.due_at) continue;
      const changes = { due_at: iso };
      if (task.reminder_mode === 'custom' && task.reminder_at && task.due_at) {
        changes.reminder_at = new Date(new Date(task.reminder_at).getTime() + (new Date(iso) - new Date(task.due_at))).toISOString();
      }
      const outcome = await saveTaskChanges(task, changes, 'Some due dates couldn’t be saved. Try again.');
      if (outcome !== 'failed') done.push({ task, changes });
    }
    setDialog(null);
    refreshReminders();
    if (!done.length) return;
    setNotice({
      text: message(done.length),
      action: { label: 'Undo', onClick: async () => {
        for (const { task, changes } of done) {
          const restore = Object.fromEntries(Object.keys(changes).map((key) => [key, task[key] ?? null]));
          await saveTaskChanges({ ...task, ...changes }, restore, 'Some due dates couldn’t be put back. Try again.');
        }
        refreshReminders();
        setNotice('Due dates put back.');
      } },
    });
  };
  /**
   * Make one change the chat assistant suggested, after the person pressed Apply on it. It goes
   * through the same paths as doing it by hand (row-level security, offline queue, Undo for
   * deletes). Resolves to an error message, or null when it worked.
   */
  const applyChatProposal = async (proposal) => {
    if (proposal.kind === 'create') {
      const dueAt = localToIso(proposal.due);
      const ok = await addTask({
        title: proposal.title, dueAt, priority: proposal.priority || 'normal', category: proposal.category || '', notes: proposal.notes || '', repeatRule: 'none',
        reminder: reminderColumns(dueAt ? defaultReminderChoice : 'none', ''), assignedTo: null,
        workspaceId: proposal.space_id || undefined,
      });
      return ok ? null : 'The task couldn’t be added.';
    }
    const task = tasks.find((item) => item.id === proposal.task_id);
    if (!task) return 'That task isn’t in your list any more.';
    if (proposal.kind === 'delete') { deleteWithUndo([task], `Deleted “${task.title}”.`); return null; }
    if (proposal.kind === 'complete' || proposal.kind === 'reopen') {
      if (task.completed === (proposal.kind === 'complete')) return null;
      await toggleTask(task);
      return null;
    }
    const changes = proposalChanges(proposal);
    if (!Object.keys(changes).length) return 'Nothing to change.';
    const outcome = await saveTaskChanges(task, changes, 'That change couldn’t be saved. Try again.');
    if (outcome === 'failed') return 'That change couldn’t be saved.';
    if ('due_at' in changes) refreshReminders();
    return null;
  };
  const showTask = (task) => { setQuery(''); setFilter('all'); setCategoryFilter(''); setAssigneeFilter(''); setView('list'); switchDetails(task); };
  const commitCategory = (task, value) => {
    if (value.trim() !== (task.category || '')) updateTaskOrganization(task, { category: value.trim() });
    else clearCategoryDraft(task.id);
  };
  /**
   * Closing a task's details (or opening another task's) with unsaved edits keeps them one tap
   * away: the notice offers to reopen the task with the edits still in place.
   */
  const leaveDetails = () => {
    const task = detailsTaskId && tasks.find((item) => item.id === detailsTaskId);
    if (!task) return;
    const changed = titleDraft.trim() !== task.title || notesDraft.trim() !== (task.notes || '').trim()
      || JSON.stringify(subtasksDraft) !== JSON.stringify(Array.isArray(task.subtasks) ? task.subtasks : []) || subtaskDraft.trim() !== '';
    if (!changed) return;
    const drafts = { title: titleDraft, notes: notesDraft, subtasks: subtasksDraft, step: subtaskDraft };
    setNotice({
      text: `Your changes to “${task.title}” weren’t saved.`,
      action: { label: 'Reopen', onClick: () => {
        setDetailsTaskId(task.id); setTitleDraft(drafts.title); setNotesDraft(drafts.notes); setSubtasksDraft(drafts.subtasks); setSubtaskDraft(drafts.step);
        setNotice(null);
      } },
    });
  };
  const closeDetails = () => { leaveDetails(); setDetailsTaskId(null); };
  const switchDetails = (task) => { if (detailsTaskId !== task.id) leaveDetails(); openDetails(task); };

  const saveTaskDetails = async (task) => {
    const title = titleDraft.trim();
    if (!title) return;
    setSavingDetails(true);
    const changes = { notes: notesDraft.trim(), subtasks: subtasksDraft };
    if (title !== task.title) changes.title = title;
    const outcome = await saveTaskChanges(task, changes, 'Task details couldn’t be saved. Try again.');
    setSavingDetails(false);
    if (outcome !== 'failed') { setDetailsTaskId(null); setNotice(outcome === 'queued' ? 'Changes saved offline. They’ll sync when you reconnect.' : 'Changes saved.'); }
  };

  const assignTask = async (task, assignedTo) => {
    setError('');
    const outcome = await saveTaskChanges(task, { assigned_to: assignedTo }, 'The assignment couldn’t be saved. The person may have left the space.');
    if (outcome === 'failed') return;
    setNotice(assignedTo ? `Assigned to ${personLabel(people.get(assignedTo), userId)}.${task.reminder_mode && task.reminder_mode !== 'none' ? ' The reminder goes to them now.' : ''}` : 'Task unassigned.');
    refreshReminders();
  };
  const spaceName = (id) => (id === 'personal' || !id ? 'Personal' : workspaces.find((workspace) => workspace.id === id)?.name || 'that space');
  const confirmMove = async () => {
    const { task, target } = moveRequest;
    setMoveRequest(null);
    const workspaceId = target === 'personal' ? null : target;
    const outcome = await saveTaskChanges(task, { workspace_id: workspaceId, ...(task.assigned_to ? { assigned_to: null } : {}) }, 'The task couldn’t be moved. Only the person who added it can move it.');
    if (outcome === 'failed') return;
    setDetailsTaskId(null);
    setNotice(`Moved “${task.title}” to ${spaceName(target)}.`);
    refreshReminders();
  };

  // Names used in downloaded files. Members are only loaded for the open space, so an assignee in
  // another space is shown as "Another member".
  const exportNames = {
    spaceName: (id) => (!id ? 'Personal' : workspaces.find((workspace) => workspace.id === id)?.name || 'Shared space'),
    assigneeName: (id) => (id === userId ? 'Me' : people.get(id)?.email || 'Another member'),
  };
  // Drafts come from ImportDialog, already parsed, previewed and chosen by the user.
  const importTasks = async (drafts) => {
    const rows = toTaskRows(drafts, workspaceChoice === 'personal' ? null : workspaceChoice);
    const queueAll = () => { if (enqueue(...rows.map((row) => ({ type: 'insert', row })))) setTasks((current) => [...rows, ...current]); };
    if (!navigator.onLine) queueAll();
    else {
      const { error: importError } = await supabase.from('tasks').insert(rows);
      if (importError && isNetworkFailure(importError)) queueAll();
      else if (importError) return { error: importError.message || 'The tasks couldn’t be imported. Try again.' };
      else await refreshTasks();
    }
    setDialog(null);
    setAiDrafts(null);
    setError('');
    setNotice(`Imported ${plural(rows.length, 'task')} into ${scopeName}.`);
    return {};
  };

  // --- Spaces ------------------------------------------------------------------------------
  const createSpace = async (details) => {
    const { name } = details;
    const result = await spaces.create(details);
    if (result.error) return result;
    chooseWorkspace(result.workspaceId);
    setDialog(null);
    setNotice(`Created “${name}”. Invite someone to start planning together.`);
    return result;
  };
  const spaceApi = {
    ...spaces,
    leave: (id) => { departing.current.add(id); return spaces.leave(id); },
    remove: (id) => { departing.current.add(id); return spaces.remove(id); },
  };
  const leaveScope = (space, message) => {
    setTasks((current) => current.filter((task) => task.workspace_id !== space.id));
    chooseWorkspace('personal');
    setDialog(null);
    setNotice(message);
  };

  const email = session.user.email || 'Your account';
  const accountEmailConfirmed = Boolean(session.user.email_confirmed_at || session.user.confirmed_at);
  const deliveryOn = notificationSettings.email_enabled || notificationSettings.sms_enabled;
  const views = [
    { id: 'all', label: 'All tasks', count: scopedTasks.length },
    { id: 'active', label: 'Open', count: scopedTasks.length - completedCount },
    { id: 'today', label: 'Due today', count: dueTodayCount },
    { id: 'overdue', label: 'Overdue', count: overdueCount },
    { id: 'completed', label: 'Completed', count: completedCount },
  ];
  const greetingSummary = [
    dueTodayCount ? `${plural(dueTodayCount, 'task')} due today` : 'Nothing due today',
    overdueCount ? `${overdueCount} overdue` : null,
  ].filter(Boolean).join(', ');
  const reminderHandlers = { byTask: remindersByTask, settings: notificationSettings, email, onSave: updateTaskReminder, onOpenSettings: openNotificationSettings };
  const rowHandlers = {
    due: { editingId: editingDueTaskId, value: editingDueValue, savingId: savingDueTaskId, onChange: setEditingDueValue, onEdit: editTaskDueDate, onSave: saveTaskDueDate, onCancel: () => setEditingDueTaskId(null) },
    details: {
      openId: detailsTaskId, onOpen: switchDetails, onClose: closeDetails, onSave: saveTaskDetails, saving: savingDetails,
      title: titleDraft, setTitle: setTitleDraft, notes: notesDraft, setNotes: setNotesDraft, subtasks: subtasksDraft, setSubtasks: setSubtasksDraft, subtaskDraft, setSubtaskDraft,
      suggestSteps: assistant.suggestSteps,
    },
  };
  const spaceHandlers = (workspaces.length || currentWorkspace) ? {
    userId, people, members, canAssign, spaces: workspaces, onAssign: assignTask, onRequestMove: (task, target) => setMoveRequest({ task, target }),
  } : null;
  const showGroupHeadings = filter === 'all' || filter === 'active';
  const defaultReminderChoice = notificationSettings.default_offset_minutes == null ? 'none' : String(notificationSettings.default_offset_minutes);
  const openTasks = scopedTasks.filter((task) => !task.completed);
  const closeChat = useCallback(() => setChatOpen(false), []);
  // In a shared space, your plan holds what's assigned to you or to nobody.
  const planTasks = currentWorkspace ? scopedTasks.filter((task) => !task.assigned_to || task.assigned_to === userId) : scopedTasks;

  return <div className="app-shell">
    <a className="skip-link" href="#main">Skip to tasks</a>
    <Sidebar views={views} filter={filter} onFilter={setFilter} workspaces={workspaces} workspaceChoice={workspaceChoice} onWorkspace={chooseWorkspace} onNewSpace={() => { setDialog('new-space'); setSidebarOpen(false); }}
      isOnline={sync.isOnline} pendingSyncCount={sync.pendingSyncCount} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

    <div className="main-column">
      <header className="topbar">
        <button type="button" className="icon-button topbar-menu" onClick={() => setSidebarOpen(true)} aria-label="Open navigation"><Menu size={19} aria-hidden="true" /></button>
        <div className="topbar-scope">
          {currentWorkspace ? <span className={`space-dot space-${currentWorkspace.color || 'pine'}`} aria-hidden="true" /> : null}
          <span className="topbar-scope-name">{scopeName}</span>
          {currentWorkspace && <span className="scope-badge">Shared</span>}
          {currentWorkspace && <button type="button" className="icon-button" onClick={() => setDialog('manage-space')} aria-label="Space settings" title="Members and space settings"><Settings2 size={17} aria-hidden="true" /></button>}
        </div>
        <div className="topbar-actions">
          {(!sync.isOnline || sync.pendingSyncCount > 0) && <span className="topbar-sync" role="status">{!sync.isOnline ? 'Offline' : `${sync.pendingSyncCount} to sync`}</span>}
          <button type="button" className={`icon-button with-label reminder-toggle ${deliveryOn ? 'is-on' : ''}`} onClick={openNotificationSettings} aria-haspopup="dialog" aria-label="Reminders" title="Email, SMS and browser reminder settings">
            {deliveryOn ? <Bell size={17} aria-hidden="true" /> : <BellOff size={17} aria-hidden="true" />}<span>Reminders</span>
          </button>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} compact />
          <AccountMenu email={email} onExport={() => setDialog('export')} onImport={() => setDialog('import')} onSignOut={signOut} onDeleteAccount={() => setDialog('delete-account')} onNotificationSettings={openNotificationSettings} onAiInsights={() => setDialog('ai-insights')} />
        </div>
      </header>

      <main className="workspace" id="main" tabIndex={-1}>
        <section className={`today-header ${currentWorkspace ? 'is-space' : ''}`}>
          {currentWorkspace ? <SpaceOverview space={currentWorkspace} tasks={scopedTasks} members={members} userId={userId} now={now} canAssign={canAssign}
            onFilter={(next) => { setFilter(next); setView('list'); }} onAssigneeFilter={(next) => { setAssigneeFilter(next); setFilter('active'); setView('list'); }}
            onOpenSettings={() => setDialog('manage-space')} onInvite={() => setDialog('invite')} /> : <div className="today-copy">
            <p className="today-date">{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
            <h1>{greetingFor(now)}.</h1>
            <p className="today-summary">
              {greetingSummary}.
              {overdueCount > 0 && filter !== 'overdue' && <> <button type="button" className="text-button" onClick={() => { setFilter('overdue'); setView('list'); }}>Review overdue</button></>}
            </p>
          </div>}
          <DayArc tasks={scopedTasks} />
        </section>

        <div className="ai-actions" role="group" aria-label="AI planning">
          <button type="button" className="button button-ghost button-sm" onClick={() => setDialog('plan')}><CalendarClock size={15} aria-hidden="true" />Plan my day</button>
          {overdueTasks.length > 0 && <button type="button" className="button button-ghost button-sm" onClick={() => setDialog('catch-up')}><CalendarSync size={15} aria-hidden="true" />Catch up on {plural(overdueTasks.length, 'overdue task')}</button>}
          {currentWorkspace && <button type="button" className="button button-ghost button-sm" onClick={() => setDialog('space-summary')}><FileText size={15} aria-hidden="true" />Summarise this space</button>}
        </div>

        <Composer ref={composerRef} placeholder={currentWorkspace ? `Add a task to ${scopeName}` : 'What needs doing?'} defaultReminderChoice={defaultReminderChoice}
          settings={notificationSettings} email={email} onOpenSettings={openNotificationSettings} onAdd={addTask} onInvalid={setError}
          ai={{ engine: assistant.engine, read: (text) => assistant.read(text, categories), onManyTasks: (drafts) => { setAiDrafts(drafts); setDialog('import'); } }}
          assignees={canAssign && members.length > 1 ? members : null} userId={userId} existingTasks={openTasks} onShowTask={showTask} showEstimate={hasEstimateColumn()} />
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
            {canAssign && <select className="select-compact" aria-label="Filter by assignee" value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)}>
              <option value="">Everyone</option>
              <option value="me">Assigned to me</option>
              <option value="none">Unassigned</option>
              {members.filter((member) => member.user_id !== userId).map((member) => <option key={member.user_id} value={member.user_id}>{member.email}</option>)}
            </select>}
            {completedCount > 0 && <button className="button button-ghost button-sm" onClick={clearCompleted} type="button"><Trash2 size={15} aria-hidden="true" />Clear completed</button>}
          </div>
        </div>

        {search.labels.length > 0 && <p className="search-understood" role="status">
          Showing tasks: {search.labels.join(', ')}{search.text ? <> matching “{search.text}”</> : null}
        </p>}

        {error && <div className="banner banner-error" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <p>{error}</p>
          <button onClick={() => { void refreshTasks(); void sync.flush(); }} type="button" className="button button-quiet button-sm"><RefreshCw size={14} aria-hidden="true" />Retry</button>
          <button onClick={() => setError('')} type="button" className="icon-button icon-button-sm" aria-label="Dismiss message"><X size={15} aria-hidden="true" /></button>
        </div>}

        {view === 'list' ? <div className="task-panel" aria-live="polite" aria-busy={loading}>
          {loading ? <SkeletonRows /> : visibleTasks.length === 0
            ? <EmptyState filter={filter} query={query} hasAnyTasks={scopedTasks.length > 0} onClearSearch={() => setQuery('')} onFocusComposer={() => composerRef.current?.focus()} onImport={() => setDialog('import')} />
            : taskGroups.map((group) => <section className={`task-group group-${group.id}`} key={group.id} aria-label={showGroupHeadings || taskGroups.length > 1 ? group.label : FILTER_TITLES[filter]}>
              {(showGroupHeadings || taskGroups.length > 1) && <h3 className="task-group-title">{group.label}<span>{group.tasks.length}</span></h3>}
              {group.tasks.map((task) => <TaskRow key={task.id} task={task} now={now} onToggle={toggleTask} onDelete={deleteTask} due={rowHandlers.due} details={rowHandlers.details} reminders={reminderHandlers} space={spaceHandlers}
                organization={{ categoryDraft: categoryDrafts[task.id], onCategoryDraft: (value) => setCategoryDrafts((current) => ({ ...current, [task.id]: value })), onCategoryBlur: commitCategory, onUpdate: updateTaskOrganization, showEstimate: hasEstimateColumn() }} />)}
            </section>)}
        </div> : <CalendarView mode={view === 'week' ? 'week' : 'month'} calendarMonth={calendarMonth} calendarCells={calendarCells} weekDays={weekDays} tasksByDay={calendarTasksByDay}
          selectedDay={selectedCalendarDay} onSelectDay={selectCalendarDay} onChangeMonth={changeCalendarMonth} onShiftWeek={shiftWeek} onShowToday={showCurrentMonth} onMoveTask={moveTaskToDay}
          onToggle={toggleTask} unscheduledCount={unscheduledCount} onShowList={() => setView('list')} now={now} />}

        <footer className="workspace-foot">
          <p><kbd>N</kbd> new task <kbd>/</kbd> search</p>
          <p>{currentWorkspace ? 'Tasks in this space are visible to everyone invited to it.' : 'Personal tasks are private to your account.'}</p>
        </footer>
      </main>
    </div>

    <Toast key={toast?.id} toast={toast} onDismiss={() => setToast(null)} />
    {assistant.engine === 'gemini' && <>
      {!chatOpen && <ChatButton open={chatOpen} onClick={() => setChatOpen(true)} />}
      <ChatPanel open={chatOpen} onClose={closeChat} onApply={applyChatProposal} now={now} />
    </>}

    <NewSpaceDialog open={dialog === 'new-space'} onClose={() => setDialog(null)} onCreate={createSpace} />
    <InviteDialog open={dialog === 'invite'} onClose={() => setDialog(null)} scopeName={scopeName} onInvite={(target) => spaces.createInvite(workspaceChoice, target)} />
    <ManageSpaceDialog open={dialog === 'manage-space'} onClose={() => setDialog(null)} space={currentWorkspace} userId={userId} taskCount={scopedTasks.length} api={spaceApi}
      onInvite={() => setDialog('invite')}
      onChanged={() => { void reloadMembers(); }}
      onLeft={(space) => leaveScope(space, `You left “${space.name}”.`)}
      onDeleted={(space) => leaveScope(space, `Deleted “${space.name}” and its tasks.`)} />

    <Dialog open={dialog === 'notifications'} onClose={() => setDialog(null)} size="wide" labelledBy="notification-dialog-title" title="Notification settings"
      description="Get reminded before tasks are due, even when Daylight is closed." icon={<BellRing size={19} aria-hidden="true" />}>
      {settingsLoaded ? <NotificationSettings settings={notificationSettings} onSave={saveNotificationSettings} onSettingsReplaced={(next) => { setNotificationSettings(next); refreshReminders(); }}
        email={email} emailConfirmed={accountEmailConfirmed} deliveries={recentDeliveries}
        push={VAPID_PUBLIC_KEY ? { enabled: push.enabled, onToggle: push.toggle, error: push.pushError } : null} /> : <SkeletonRows />}
      <div className="dialog-actions"><button type="button" className="button button-primary" onClick={() => setDialog(null)}>Done</button></div>
    </Dialog>

    <Dialog open={Boolean(moveRequest)} onClose={() => setMoveRequest(null)} labelledBy="move-task-title" title={moveRequest ? `Move to ${spaceName(moveRequest.target)}?` : ''} icon={<ArrowRightLeft size={19} aria-hidden="true" />}
      description={!moveRequest ? '' : moveRequest.target === 'personal'
        ? `“${moveRequest.task.title}” will become private to you. Others in ${spaceName(moveRequest.task.workspace_id)} will no longer see it${moveRequest.task.assigned_to ? ', and its assignee is cleared' : ''}.`
        : `Everyone in ${spaceName(moveRequest.target)} will be able to see and edit “${moveRequest.task.title}”, including its notes and steps.${moveRequest.task.assigned_to ? ' Its assignee is cleared.' : ''}`}>
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={() => setMoveRequest(null)}>Cancel</button><button type="button" className="button button-primary" onClick={confirmMove}>Move task</button></div>
    </Dialog>

    {dialog === 'export' && <ExportDialog open onClose={() => setDialog(null)} scopeName={scopeName} scopedTasks={scopedTasks} allTasks={tasks} spaceCount={workspaces.length}
      {...exportNames} onDone={(message) => { setDialog(null); setNotice(message); }} />}
    {dialog === 'import' && <ImportDialog open onClose={() => { setDialog(null); setAiDrafts(null); }} scopeName={scopeName} existingTitles={scopedTasks.map((task) => task.title)} onImport={importTasks}
      ai={{ read: (text) => assistant.read(text, categories), readImage: assistant.readImage ? (base64) => assistant.readImage(base64, categories) : null }} initialDrafts={aiDrafts} />}
    {dialog === 'plan' && <PlanDialog open onClose={() => setDialog(null)} tasks={planTasks} assistant={assistant} userId={userId} scope={workspaceChoice} now={now}
      onSetTimes={(moves) => rescheduleTasks(moves, (count) => `Gave ${plural(count, 'task')} a due date from your plan.`)} />}
    {dialog === 'catch-up' && <CatchUpDialog open onClose={() => setDialog(null)} overdue={overdueTasks} now={now}
      onApply={(moves) => rescheduleTasks(moves, (count) => `Rescheduled ${plural(count, 'overdue task')}.`)} />}
    {dialog === 'space-summary' && currentWorkspace && <SpaceSummaryDialog open onClose={() => setDialog(null)} spaceName={scopeName} engine={assistant.engine}
      summarize={() => assistant.summarizeSpace(scopedTasks, { now: new Date(), people })} />}
    {dialog === 'ai-insights' && <InsightsDialog open onClose={() => setDialog(null)} engine={assistant.engine} userId={userId} />}
    <DeleteAccountDialog open={dialog === 'delete-account'} onClose={() => setDialog(null)} email={email} taskCount={tasks.filter((task) => !task.workspace_id).length} onDeleted={signOut} />
  </div>;
}
