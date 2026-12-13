import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signUp: vi.fn(),
  signIn: vi.fn(),
  resetPassword: vi.fn(),
  updateUser: vi.fn(),
  resend: vi.fn(),
  signOut: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('./supabaseClient', () => ({
  isConfigured: true,
  supabase: { auth: {
    getSession: mocks.getSession,
    onAuthStateChange: mocks.onAuthStateChange,
    signUp: mocks.signUp,
    signInWithPassword: mocks.signIn,
    resetPasswordForEmail: mocks.resetPassword,
    updateUser: mocks.updateUser,
    resend: mocks.resend,
    signOut: mocks.signOut,
  },
  from: mocks.from,
  rpc: mocks.rpc,
  channel: mocks.channel,
  removeChannel: mocks.removeChannel,
  functions: { invoke: mocks.invoke },
}}));

const DEFAULT_TEST_SETTINGS = { user_id: 'user-1', email_enabled: true, sms_enabled: false, default_channel: 'email', default_offset_minutes: 15, timezone: 'UTC', phone_e164: null, phone_verified_at: null };

/** A chainable query whose awaited result is `result`, like a Supabase query builder. */
function makeQuery(result) {
  const query = {};
  ['select', 'order', 'insert', 'update', 'delete', 'eq', 'is', 'in', 'limit', 'range'].forEach((method) => { query[method] = vi.fn(() => query); });
  query.single = vi.fn().mockResolvedValue({ data: { id: 'new-task', title: 'New task', completed: false, created_at: '2026-11-25T00:00:00Z' }, error: null });
  query.maybeSingle = vi.fn().mockResolvedValue(result);
  query.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return query;
}

function configureWorkspace(tasks, { settings = DEFAULT_TEST_SETTINGS, reminders = [], spaces = [] } = {}) {
  const query = makeQuery({ data: tasks, error: null });
  const queries = {
    tasks: query,
    notification_settings: makeQuery({ data: settings, error: null }),
    task_reminders: makeQuery({ data: reminders, error: null }),
    workspace_members: makeQuery({ data: spaces, error: null }),
  };
  mocks.from.mockImplementation((table) => queries[table] || makeQuery({ data: [], error: null }));
  mocks.rpc.mockImplementation((name) => Promise.resolve(name === 'save_my_notification_settings' ? { data: settings || DEFAULT_TEST_SETTINGS, error: null } : { data: null, error: null }));
  mocks.invoke.mockResolvedValue({ data: { email: { configured: true }, sms: { configured: false, bangladeshOnly: true } }, error: null });
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1', email: 'person@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } } });
  return query;
}

/** A datetime-local value `days` from now at `hour`:00 local time. */
function localDateTime(days, hour) {
  const date = new Date(); date.setDate(date.getDate() + days); date.setHours(hour, 0, 0, 0);
  const pad = (value) => String(value).padStart(2, '0');
  return { value: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(hour)}:00`, date };
}

describe('Daylight account access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ data: { session: null } });
    mocks.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    mocks.signUp.mockResolvedValue({ data: { session: null }, error: null });
    mocks.signIn.mockResolvedValue({ data: { session: null }, error: { message: 'Invalid login credentials' } });
    mocks.resetPassword.mockResolvedValue({ error: null });
    mocks.from.mockReset();
    window.history.replaceState({}, '', '/');
    window.localStorage.clear();
    mocks.channel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });

  it('asks the user to confirm their email after account creation', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'person@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/check your email/i);
    expect(screen.getByRole('heading', { name: 'Check your inbox' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('person@example.com');
    expect(screen.getByRole('button', { name: /Resend email in \d+s/ })).toBeDisabled();
    expect(mocks.signUp).toHaveBeenCalledWith({ email: 'person@example.com', password: 'a-long-password-123', options: { emailRedirectTo: window.location.origin } });
  });

  it('explains a confirmation email failure in plain words', async () => {
    mocks.signUp.mockResolvedValue({ data: { session: null }, error: { message: 'Error sending confirmation email', code: 'unexpected_failure' } });
    render(<App />);
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'person@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn’t send the email just now/i);
    expect(alert).not.toHaveTextContent('Error sending confirmation email');
  });

  it('offers to resend the confirmation link when signing in unconfirmed', async () => {
    mocks.signIn.mockResolvedValue({ data: { session: null }, error: { message: 'Email not confirmed', code: 'email_not_confirmed' } });
    mocks.resend.mockResolvedValue({ error: null });
    render(<App />);
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'person@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/confirm your email first/i);
    fireEvent.click(screen.getByRole('button', { name: 'Resend confirmation email' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/new confirmation link is on its way to person@example.com/);
    expect(mocks.resend).toHaveBeenCalledWith(expect.objectContaining({ type: 'signup', email: 'person@example.com' }));
  });

  it('enforces the minimum password length before sending a signup request', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'person@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 10 characters/i);
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it('uses a privacy-preserving message for password reset requests', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'person@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/if an account exists/i);
    expect(mocks.resetPassword).toHaveBeenCalled();
  });

  it('loads a signed-in user’s tasks and saves completion changes', async () => {
    const task = { id: 'task-1', title: 'Write project brief', completed: false, created_at: '2026-11-25T00:00:00Z' };
    const query = configureWorkspace([task]);
    render(<App />);
    expect(await screen.findByText('Write project brief')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Complete Write project brief' }));

    expect(query.update).toHaveBeenCalledWith({ completed: true });
    expect(query.eq).toHaveBeenCalledWith('id', 'task-1');
  });

  it('creates a task in the signed-in user’s database', async () => {
    const query = configureWorkspace([]);
    render(<App />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'New task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(await screen.findByText('New task')).toBeInTheDocument();
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ title: 'New task', completed: false, due_at: null, priority: 'normal', category: '', notes: '', subtasks: [], repeat_rule: 'none', series_id: null, workspace_id: null }));
    expect(query.insert.mock.calls[0][0].id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('creates a shared space from a dialog instead of a browser prompt', async () => {
    configureWorkspace([]);
    mocks.rpc.mockImplementation((name) => Promise.resolve(name === 'create_space' ? { data: 'space-1', error: null } : { data: DEFAULT_TEST_SETTINGS, error: null }));
    const prompt = vi.spyOn(window, 'prompt');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New shared space' }));
    fireEvent.change(screen.getByLabelText('Space name'), { target: { value: 'Thesis group' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create space' }));

    expect(await screen.findByText(/Created “Thesis group”/)).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('create_space', { p_name: 'Thesis group', p_description: '', p_color: 'pine' });
    expect(prompt).not.toHaveBeenCalled();
    prompt.mockRestore();
  });

  it('groups overdue tasks and lists them under the Overdue view', async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString();
    configureWorkspace([
      { id: 'late', title: 'Submit lab report', completed: false, created_at: '2026-11-20T00:00:00Z', due_at: yesterday },
      { id: 'later', title: 'Book flights', completed: false, created_at: '2026-11-21T00:00:00Z', due_at: nextWeek },
    ]);
    render(<App />);
    expect(await screen.findByRole('region', { name: 'Overdue' })).toHaveTextContent('Submit lab report');
    expect(screen.getByRole('region', { name: 'Upcoming' })).toHaveTextContent('Book flights');

    fireEvent.click(screen.getByRole('button', { name: /^Overdue/ }));
    expect(screen.getByRole('heading', { level: 2, name: 'Overdue' })).toBeInTheDocument();
    expect(screen.queryByText('Book flights')).not.toBeInTheDocument();
    expect(screen.getByText('Submit lab report')).toBeInTheDocument();
  });

  it('previews an imported file and reports a successful import as a notice, not an error', async () => {
    const query = configureWorkspace([]);
    query.insert.mockResolvedValue({ error: null });
    render(<App />);
    await screen.findByRole('textbox', { name: 'New task' });
    fireEvent.click(await screen.findByRole('button', { name: 'Import tasks' }));
    const file = new File([JSON.stringify([{ title: 'Imported task' }])], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Choose a file to import'), { target: { files: [file] } });

    const list = await screen.findByRole('list', { name: 'Tasks to import' });
    expect(within(list).getByText('Imported task')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 task' }));

    expect(await screen.findByText(/Imported 1 task into Personal/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('downloads only the chosen tasks as a spreadsheet from the account menu', async () => {
    configureWorkspace([
      { id: 'a', title: 'Write essay', completed: false, created_at: '2026-11-20T00:00:00Z', due_at: null, priority: 'high', category: 'Learning', notes: '', subtasks: [], repeat_rule: 'none' },
      { id: 'b', title: 'Old chore', completed: true, created_at: '2026-11-19T00:00:00Z', due_at: null, priority: 'normal', category: '', notes: '', subtasks: [], repeat_rule: 'none' },
    ]);
    const blobs = [];
    const createObjectURL = vi.fn((blob) => { blobs.push(blob); return 'blob:export'; });
    vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(<App />);
      await screen.findByText('Write essay');
      fireEvent.click(screen.getByRole('button', { name: /Account menu for/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Download my tasks…' }));
      fireEvent.click(screen.getByRole('button', { name: 'Not done (1)' }));
      expect(screen.getByRole('radio', { name: /Spreadsheet/ })).toBeChecked();
      fireEvent.click(screen.getByRole('button', { name: 'Download 1 task' }));

      expect(await screen.findByText('Downloaded 1 task from Personal.')).toBeInTheDocument();
      const csv = await blobs[0].text();
      expect(csv).toContain('Write essay,,High,Learning');
      expect(csv).not.toContain('Old chore');
      expect(click).toHaveBeenCalled();
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('imports a pasted list, leaving out tasks the user unticks', async () => {
    const query = configureWorkspace([]);
    query.insert.mockResolvedValue({ error: null });
    render(<App />);
    await screen.findByRole('textbox', { name: 'New task' });
    fireEvent.click(await screen.findByRole('button', { name: 'Import tasks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Paste a list' }));
    fireEvent.change(screen.getByLabelText('Your list'), { target: { value: '# Home\n- Buy milk\n- [x] Pay rent\n- Call plumber' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview tasks' }));

    fireEvent.click(await screen.findByRole('checkbox', { name: /Call plumber/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 tasks' }));

    expect(await screen.findByText(/Imported 2 tasks into Personal/)).toBeInTheDocument();
    const rows = query.insert.mock.calls.at(-1)[0];
    expect(rows.map((row) => [row.title, row.category, row.completed])).toEqual([['Buy milk', 'Home', false], ['Pay rent', 'Home', true]]);
  });
  it('applies the default reminder to a task with a due time and confirms the schedule', async () => {
    const query = configureWorkspace([]);
    render(<App />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'Submit final assignment' } });
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    const due = localDateTime(2, 10);
    fireEvent.change(screen.getByLabelText('Due date and time'), { target: { value: due.value } });

    expect(screen.getByLabelText('Reminder')).toHaveValue('15');
    expect(screen.getByText('person@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

    expect(await screen.findByText(/Task added\. Your email reminder is scheduled for/)).toBeInTheDocument();
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ due_at: due.date.toISOString(), reminder_mode: 'offset', reminder_offset_minutes: 15, reminder_at: null, reminder_channel: 'default' }));
  });

  it('asks for a due date before saving a relative reminder', async () => {
    const query = configureWorkspace([]);
    render(<App />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'Call the bank' } });
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    fireEvent.change(screen.getByLabelText('Reminder'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Add a due date for this reminder/);
    expect(query.insert).not.toHaveBeenCalled();
  });

  it('saves a custom reminder time with the chosen delivery method', async () => {
    const query = configureWorkspace([], { settings: { ...DEFAULT_TEST_SETTINGS, sms_enabled: true, phone_e164: '+8801712345678', phone_verified_at: '2026-11-01T00:00:00Z' } });
    render(<App />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'Pay rent' } });
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    const remindAt = localDateTime(3, 8);
    fireEvent.change(screen.getByLabelText('Reminder'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Remind me at'), { target: { value: remindAt.value } });
    fireEvent.change(screen.getByLabelText('Send by'), { target: { value: 'both' } });
    expect(await screen.findByText('+880 1712-345678')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

    expect(await screen.findByText(/Your email and SMS reminder is scheduled for/)).toBeInTheDocument();
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ due_at: null, reminder_mode: 'custom', reminder_at: remindAt.date.toISOString(), reminder_channel: 'both' }));
  });

  it('shows reminder delivery status and turns a reminder off from task details', async () => {
    const due = localDateTime(1, 9).date.toISOString();
    const task = { id: 'task-1', title: 'Write project brief', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: due, reminder_mode: 'offset', reminder_offset_minutes: 15, reminder_at: null, reminder_channel: 'default' };
    const reminder = { id: 'r1', task_id: 'task-1', channel: 'email', status: 'pending', scheduled_at: new Date(new Date(due).getTime() - 900000).toISOString(), attempt_count: 0, sent_at: null, last_error: null, recipient: null, updated_at: '2026-11-25T00:00:00Z' };
    const query = configureWorkspace([task], { reminders: [reminder] });
    render(<App />);
    expect(await screen.findByText('15 min before')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Details for Write project brief' }));
    expect(await screen.findByText(/Email scheduled for/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Reminder'), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off reminder' }));

    expect(await screen.findByText(/Reminder turned off/)).toBeInTheDocument();
    expect(query.update).toHaveBeenCalledWith({ reminder_mode: 'none', reminder_offset_minutes: null, reminder_at: null, reminder_channel: 'default' });
    expect(query.eq).toHaveBeenCalledWith('id', 'task-1');
  });

  it('copies the reminder to the next instance of a repeating task', async () => {
    const due = '2026-12-10T04:00:00.000Z';
    const task = { id: 'task-1', title: 'Weekly report', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: due, repeat_rule: 'weekly', series_id: 'series-1', reminder_mode: 'offset', reminder_offset_minutes: 60, reminder_at: null, reminder_channel: 'sms' };
    const query = configureWorkspace([task]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Weekly report' }));

    await waitFor(() => expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ due_at: '2026-12-17T04:00:00.000Z', reminder_mode: 'offset', reminder_offset_minutes: 60, reminder_channel: 'sms' })));
  });

  it('opens notification settings with delivery history and unconfigured SMS', async () => {
    const failedReminder = { id: 'r2', task_id: 'task-1', channel: 'email', status: 'failed', scheduled_at: '2026-11-30T03:00:00Z', attempt_count: 4, sent_at: null, last_error: 'Resend rejected the email (HTTP 403): domain not verified', recipient: 'pe••••@example.com', updated_at: '2026-11-30T03:20:00Z' };
    configureWorkspace([{ id: 'task-1', title: 'Renew passport', completed: false, created_at: '2026-11-25T00:00:00Z' }], { reminders: [failedReminder] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));

    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    expect(await within(dialog).findByRole('switch', { name: 'Email reminders' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).queryByRole('switch', { name: 'Text message (SMS)' })).not.toBeInTheDocument();
    expect(within(dialog).getByText('person@example.com')).toBeInTheDocument();
    expect(await within(dialog).findByText('Coming soon')).toBeInTheDocument();
    expect(within(dialog).getByText(/Text reminders aren’t available yet/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Mobile number')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Renew passport')).toBeInTheDocument();
    expect(within(dialog).getByText('1 failed')).toBeInTheDocument();
    expect(within(dialog).getByText('Failed')).toBeInTheDocument();
    expect(within(dialog).getByText(/domain not verified/)).toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledWith('notification-contact', { body: { action: 'status' } });
  });

  it('saves notification preferences through the settings function', async () => {
    configureWorkspace([]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    fireEvent.change(await within(dialog).findByLabelText('Remind me'), { target: { value: '60' } });

    expect(await within(dialog).findByText('Saved')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('save_my_notification_settings', { p_email_enabled: true, p_sms_enabled: false, p_default_channel: 'email', p_default_offset_minutes: 60, p_timezone: 'UTC' });
  });

  it('explains a server-side email problem without blaming the address, keeping the details', async () => {
    configureWorkspace([]);
    const serviceStatus = { data: { email: { configured: true }, sms: { configured: false } }, error: null };
    mocks.invoke.mockImplementation((name, { body }) => Promise.resolve(body.action === 'send-test'
      ? { data: null, error: { name: 'FunctionsHttpError', message: 'non-2xx', context: { status: 502, json: async () => ({ sent: false, error: 'The mail server refused the login (535). For Gmail, use an App Password and check SMTP_USER.' }) } } }
      : serviceStatus));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Send test email' }));

    expect(await within(dialog).findByText(/problem on our side, not with your address/)).toBeInTheDocument();
    expect(within(dialog).getByText('Technical details')).toBeInTheDocument();
    expect(within(dialog).getByText(/refused the login \(535\)/)).toBeInTheDocument();
  });

  it('counts down instead of erroring when a test was sent moments ago', async () => {
    configureWorkspace([]);
    const serviceStatus = { data: { email: { configured: true }, sms: { configured: false } }, error: null };
    mocks.invoke.mockImplementation((name, { body }) => Promise.resolve(body.action === 'send-test'
      ? { data: null, error: { name: 'FunctionsHttpError', message: 'non-2xx', context: { status: 429, json: async () => ({ error: 'Wait a minute before sending another test.', retryAfter: 45 }) } } }
      : serviceStatus));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Send test email' }));

    expect(await within(dialog).findByRole('button', { name: /Send again in 4\ds/ })).toBeDisabled();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lets an unconfirmed account resend its confirmation link', async () => {
    configureWorkspace([]);
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1', email: 'person@example.com', email_confirmed_at: null } } } });
    mocks.resend.mockResolvedValue({ error: null });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    expect(await within(dialog).findByText('Not confirmed')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Send test email' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resend confirmation link' }));

    expect(await within(dialog).findByText(/We sent a new confirmation link to person@example.com/)).toBeInTheDocument();
    expect(mocks.resend).toHaveBeenCalledWith(expect.objectContaining({ type: 'signup', email: 'person@example.com' }));
    expect(within(dialog).getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled();
  });

  it('explains an Auth mailer failure when changing the email address', async () => {
    configureWorkspace([]);
    mocks.updateUser.mockResolvedValue({ data: null, error: { message: 'Error sending email change email' } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notification settings' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Change email' }));
    fireEvent.change(within(dialog).getByLabelText('New email address'), { target: { value: 'new@example.com' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send link' }));

    expect(await within(dialog).findByText(/problem on our side, not with the address/)).toBeInTheDocument();
    expect(within(dialog).getByText('Error sending email change email')).toBeInTheDocument();
  });

  it('opens the task linked from a reminder email', async () => {
    const taskId = '7f8b1f5c-3a3e-4c55-9e2a-0d6f1a2b3c4d';
    window.history.replaceState({}, '', `/?task=${taskId}`);
    configureWorkspace([{ id: taskId, title: 'Submit lab report', completed: false, created_at: '2026-11-20T00:00:00Z', notes: 'Bring the printed copy' }]);
    render(<App />);

    expect(await screen.findByRole('textbox', { name: 'Notes for Submit lab report' })).toHaveValue('Bring the printed copy');
    expect(window.location.search).toBe('');
  });

  it('deletes a task only after the undo window, and Undo brings it back untouched', async () => {
    const query = configureWorkspace([
      { id: 'task-1', title: 'Water plants', completed: false, created_at: '2026-11-25T00:00:00Z' },
      { id: 'task-2', title: 'Pay rent', completed: false, created_at: '2026-11-24T00:00:00Z' },
    ]);
    render(<App />);
    await screen.findByText('Water plants');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Delete Water plants' }));
      expect(screen.queryByText('Water plants')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      expect(await screen.findByText('Water plants')).toBeInTheDocument();
      expect(screen.getByText('Task restored.')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Delete Pay rent' }));
      expect(query.delete).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6100);
      expect(query.delete).toHaveBeenCalledTimes(1);
      expect(query.in).toHaveBeenCalledWith('id', ['task-2']);
      expect(screen.getByText('Water plants')).toBeInTheDocument();
      expect(screen.queryByText('Pay rent')).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('clears only this scope’s completed tasks, by id, with undo', async () => {
    const query = configureWorkspace([
      { id: 'done-1', title: 'Old errand', completed: true, created_at: '2026-11-25T00:00:00Z' },
      { id: 'done-2', title: 'Shared chore', completed: true, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1' },
      { id: 'open-1', title: 'Still open', completed: false, created_at: '2026-11-25T00:00:00Z' },
    ]);
    render(<App />);
    await screen.findByText('Old errand');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Clear completed' }));
      expect(await screen.findByText('Cleared 1 completed task.')).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(6100);
      expect(query.in).toHaveBeenCalledWith('id', ['done-1']);
    } finally { vi.useRealTimers(); }
  });

  it('renames a task from its details', async () => {
    const query = configureWorkspace([{ id: 'task-1', title: 'Write brief', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write brief' }));
    const title = screen.getByRole('textbox', { name: 'Title for Write brief' });
    fireEvent.change(title, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.change(title, { target: { value: 'Write project brief' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Changes saved.')).toBeInTheDocument();
    expect(query.update).toHaveBeenCalledWith(expect.objectContaining({ title: 'Write project brief', notes: '', subtasks: [] }));
    expect(screen.getByRole('button', { name: 'Write project brief' })).toBeInTheDocument();
  });

  it('offers to reopen task details closed with unsaved changes', async () => {
    const query = configureWorkspace([{ id: 'task-1', title: 'Write brief', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write brief' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Title for Write brief' }), { target: { value: 'Write the final brief' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(await screen.findByText('Your changes to “Write brief” weren’t saved.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Title for Write brief' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(screen.getByRole('textbox', { name: 'Title for Write brief' })).toHaveValue('Write the final brief');
    expect(query.update).not.toHaveBeenCalled();
  });

  it('closes unchanged task details without a notice', async () => {
    configureWorkspace([{ id: 'task-1', title: 'Write brief', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write brief' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('textbox', { name: 'Title for Write brief' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
  });

  it('puts a change back and explains when the task was deleted elsewhere', async () => {
    const query = configureWorkspace([{ id: 'task-1', title: 'Write project brief', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    const select = query.select.getMockImplementation();
    query.select.mockImplementation((columns) => (columns === 'id' ? makeQuery({ data: [], error: null }) : select(columns)));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Write project brief' }));

    expect(await screen.findByText('This task was deleted, or you can no longer change it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Complete Write project brief' })).toBeInTheDocument();
  });

  it('says the next repeat is already scheduled when completing a task again', async () => {
    const task = { id: 'task-1', title: 'Weekly report', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: '2026-12-10T04:00:00.000Z', repeat_rule: 'weekly', series_id: 'series-1' };
    const query = configureWorkspace([task]);
    query.single.mockResolvedValue({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "tasks_series_due_at_idx"' } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Weekly report' }));

    expect(await screen.findByText('Done. The next “Weekly report” is already scheduled.')).toBeInTheDocument();
    expect(screen.queryByText(/next repeat couldn’t be created/)).not.toBeInTheDocument();
  });

  it('moves a task a day later from the calendar without dragging', async () => {
    const due = new Date(); due.setHours(15, 0, 0, 0);
    const query = configureWorkspace([{ id: 'task-1', title: 'Lab report', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: due.toISOString() }]);
    render(<App />);
    await screen.findByText('Lab report');
    fireEvent.click(within(screen.getByRole('group', { name: 'Task view' })).getByRole('button', { name: 'Month' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move “Lab report” to the day after' }));

    const next = new Date(due); next.setDate(next.getDate() + 1);
    await waitFor(() => expect(query.update).toHaveBeenCalledWith({ due_at: next.toISOString() }));
  });

  describe('browser push on a shared computer', () => {
    let subscription;
    beforeEach(() => {
      subscription = { endpoint: 'https://push.example.com/abc', unsubscribe: vi.fn().mockResolvedValue(true), toJSON: () => ({ endpoint: 'https://push.example.com/abc' }) };
      const registration = { pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) } };
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: vi.fn().mockResolvedValue(registration), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    });
    afterEach(() => { delete navigator.serviceWorker; });
    const withPushRow = (row) => {
      const pushQuery = makeQuery({ data: null, error: null });
      pushQuery.maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
      const original = mocks.from.getMockImplementation();
      mocks.from.mockImplementation((table) => (table === 'push_subscriptions' ? pushQuery : original(table)));
      return pushQuery;
    };

    it('stops this browser’s reminders when you sign out', async () => {
      configureWorkspace([]);
      const pushQuery = withPushRow({ endpoint: subscription.endpoint });
      mocks.signOut.mockResolvedValue({ error: null });
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: /Account menu for/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

      await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
      expect(pushQuery.delete).toHaveBeenCalled();
      expect(pushQuery.eq).toHaveBeenCalledWith('endpoint', subscription.endpoint);
      expect(subscription.unsubscribe).toHaveBeenCalled();
    });

    it('drops reminders someone else left on this browser', async () => {
      configureWorkspace([]);
      withPushRow(null);
      render(<App />);
      await waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalled());
    });

    it('keeps your own reminders on when you come back', async () => {
      configureWorkspace([]);
      const pushQuery = withPushRow({ endpoint: subscription.endpoint });
      render(<App />);
      await waitFor(() => expect(pushQuery.maybeSingle).toHaveBeenCalled());
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
    });
  });

  it('finds tasks by words in their notes and steps', async () => {
    configureWorkspace([
      { id: 'task-1', title: 'Trip prep', completed: false, created_at: '2026-11-25T00:00:00Z', notes: 'Renew passport first', subtasks: [] },
      { id: 'task-2', title: 'Groceries', completed: false, created_at: '2026-11-25T00:00:00Z', subtasks: [{ id: 's1', title: 'Buy oat milk', completed: false }] },
    ]);
    render(<App />);
    await screen.findByText('Trip prep');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks' }), { target: { value: 'passport' } });
    expect(screen.getByText('Trip prep')).toBeInTheDocument();
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks' }), { target: { value: 'oat milk' } });
    expect(screen.getByText('Groceries')).toBeInTheDocument();
    expect(screen.queryByText('Trip prep')).not.toBeInTheDocument();
  });

  it('drops an offline change the server rejects so later changes still sync', async () => {
    window.localStorage.setItem('daylight-task-queue:user-1', JSON.stringify([
      { type: 'update', id: 'gone-task', changes: { completed: true }, queued_at: '2026-11-25T00:00:00Z' },
      { type: 'update', id: 'task-1', changes: { title: 'Renamed offline' }, queued_at: '2026-11-25T00:01:00Z' },
    ]));
    const query = configureWorkspace([{ id: 'task-1', title: 'Original', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    const eq = query.eq.getMockImplementation();
    query.eq.mockImplementation((column, value) => (value === 'gone-task' ? makeQuery({ error: { code: '42501', message: 'permission denied for table tasks' }, status: 403 }) : eq(column, value)));
    render(<App />);

    expect(await screen.findByText(/1 offline change was rejected by the server and discarded \(42501: permission denied/)).toBeInTheDocument();
    expect(query.update).toHaveBeenCalledWith({ title: 'Renamed offline' });
    await waitFor(() => expect(query.select.mock.calls.length).toBeGreaterThanOrEqual(2)); // the list was refreshed after syncing
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(screen.getByText(/rejected by the server and discarded/)).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('daylight-task-queue:user-1'))).toEqual([]);
  });

  it('keeps the cached list on screen when a refresh fails offline', async () => {
    window.localStorage.setItem('daylight-task-cache:user-1', JSON.stringify([{ id: 'task-1', title: 'Cached task', completed: false, created_at: '2026-11-25T00:00:00Z' }]));
    const query = configureWorkspace([]);
    query.order.mockImplementation(() => makeQuery({ data: null, error: { message: 'TypeError: Failed to fetch' } }));
    render(<App />);
    expect(await screen.findByText('Cached task')).toBeInTheDocument();
    fireEvent.focus(window);
    await waitFor(() => expect(query.order.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText('Cached task')).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('daylight-task-cache:user-1'))).toHaveLength(1);
  });

  it('keeps offline changes queued, in order, while the network is down', async () => {
    window.localStorage.setItem('daylight-task-queue:user-1', JSON.stringify([
      { type: 'update', id: 'task-1', changes: { completed: true }, queued_at: '2026-11-25T00:00:00Z' },
      { type: 'update', id: 'task-1', changes: { title: 'Second' }, queued_at: '2026-11-25T00:01:00Z' },
    ]));
    const query = configureWorkspace([{ id: 'task-1', title: 'Original', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
    query.eq.mockImplementation(() => Promise.resolve({ error: { message: 'TypeError: Failed to fetch' }, status: 0 }));
    render(<App />);

    expect(await screen.findByText(/still waiting to sync/)).toBeInTheDocument();
    expect(query.update).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem('daylight-task-queue:user-1'))).toHaveLength(2);
  });

  it('lets the owner manage a shared space: members, invitations and deletion', async () => {
    configureWorkspace([{ id: 'task-9', title: 'Shared chore', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1' }],
      { spaces: [{ role: 'owner', workspace: { id: 'space-1', name: 'Flat 4B' } }] });
    const members = [
      { user_id: 'user-1', email: 'person@example.com', role: 'owner', joined_at: '2026-11-01T00:00:00Z' },
      { user_id: 'user-2', email: 'mate@example.com', role: 'member', joined_at: '2026-11-02T00:00:00Z' },
    ];
    const results = {
      list_workspace_members: { data: members, error: null },
      list_workspace_invites: { data: [{ id: 'inv-1', invite_email: 'new@example.com', invite_token: 'tok', expires_at: '2026-12-30T00:00:00Z' }], error: null },
    };
    mocks.rpc.mockImplementation((name) => Promise.resolve(results[name] || { data: name === 'save_my_notification_settings' ? DEFAULT_TEST_SETTINGS : null, error: null }));
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /^Flat 4B/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Space settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    expect(await within(dialog).findByText('mate@example.com')).toBeInTheDocument();
    expect(within(dialog).getByText('new@example.com')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove mate@example.com' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByText(/mate@example.com was removed/)).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('remove_workspace_member', { p_workspace_id: 'space-1', p_user_id: 'user-2' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke invitation for new@example.com' }));
    await waitFor(() => expect(within(dialog).queryByText('new@example.com')).not.toBeInTheDocument());

    fireEvent.click(within(dialog).getByRole('button', { name: /Delete space/ }));
    const confirmButton = within(dialog).getByRole('button', { name: 'Delete space' });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'Flat 4B' } });
    fireEvent.click(confirmButton);

    expect(await screen.findByText('Deleted “Flat 4B” and its tasks.')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('delete_workspace', { p_workspace_id: 'space-1' });
    expect(screen.queryByRole('button', { name: /^Flat 4B/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Shared chore')).not.toBeInTheDocument();
  });

  it('lets a member leave a shared space, and shows server explanations', async () => {
    configureWorkspace([], { spaces: [{ role: 'member', workspace: { id: 'space-2', name: 'Thesis group' } }] });
    let leaveError = { message: 'The owner cannot leave a space. Delete it instead' };
    mocks.rpc.mockImplementation((name) => {
      if (name === 'list_workspace_members') return Promise.resolve({ data: [{ user_id: 'user-1', email: 'person@example.com', role: 'member', joined_at: '2026-11-02T00:00:00Z' }], error: null });
      if (name === 'leave_workspace') { const result = { data: null, error: leaveError }; leaveError = null; return Promise.resolve(result); }
      return Promise.resolve({ data: name === 'save_my_notification_settings' ? DEFAULT_TEST_SETTINGS : null, error: null });
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Thesis group' }));
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Space settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    expect(await within(dialog).findByText('You')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Space name')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Leave space/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave space' }));
    expect(await within(dialog).findByText('The owner cannot leave a space. Delete it instead.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave space' }));
    expect(await screen.findByText('You left “Thesis group”.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });

  it('explains when space management needs the latest schema', async () => {
    configureWorkspace([], { spaces: [{ role: 'owner', workspace: { id: 'space-1', name: 'Flat 4B' } }] });
    mocks.rpc.mockImplementation((name) => Promise.resolve(name === 'list_workspace_members'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.list_workspace_members in the schema cache' } }
      : { data: name === 'save_my_notification_settings' ? DEFAULT_TEST_SETTINGS : null, error: null }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^Flat 4B/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Space settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    expect(await within(dialog).findByText(/needs the latest supabase\/schema.sql/)).toBeInTheDocument();
  });

  describe('shared spaces', () => {
    const SPACE = { role: 'owner', workspace: { id: 'space-1', name: 'Flat 4B', description: 'Chores for the flat', color: 'sky' } };
    const MEMBERS = [
      { user_id: 'user-1', email: 'person@example.com', role: 'owner', joined_at: '2026-11-01T00:00:00Z' },
      { user_id: 'user-2', email: 'mate@example.com', role: 'member', joined_at: '2026-11-02T00:00:00Z' },
    ];
    const spaceRpc = (extra = {}) => mocks.rpc.mockImplementation((name, args) => {
      if (extra[name]) return Promise.resolve(typeof extra[name] === 'function' ? extra[name](args) : extra[name]);
      if (name === 'list_workspace_members') return Promise.resolve({ data: MEMBERS, error: null });
      if (name === 'list_workspace_invites') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: name === 'save_my_notification_settings' ? DEFAULT_TEST_SETTINGS : null, error: null });
    });
    const openSpace = async () => fireEvent.click(await screen.findByRole('button', { name: /^Flat 4B/ }));

    it('creates a space with a description and colour', async () => {
      configureWorkspace([]);
      spaceRpc({ create_space: { data: 'space-9', error: null } });
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'New shared space' }));
      fireEvent.change(screen.getByLabelText('Space name'), { target: { value: 'Study group' } });
      fireEvent.change(screen.getByLabelText(/What it’s for/), { target: { value: 'Final-year project' } });
      fireEvent.click(screen.getByRole('radio', { name: 'Plum' }));
      fireEvent.click(screen.getByRole('button', { name: 'Create space' }));
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('create_space', { p_name: 'Study group', p_description: 'Final-year project', p_color: 'plum' }));
    });

    it('falls back to the original function when schema.sql hasn’t been re-run', async () => {
      configureWorkspace([]);
      spaceRpc({ create_space: { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.create_space in the schema cache' } }, create_workspace: { data: 'space-9', error: null } });
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'New shared space' }));
      fireEvent.change(screen.getByLabelText('Space name'), { target: { value: 'Study group' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create space' }));
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('create_workspace', { workspace_name: 'Study group' }));
    });

    it('shows an overview of the space and filters by assignee', async () => {
      configureWorkspace([
        { id: 'task-1', title: 'Take out bins', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1', user_id: 'user-1', assigned_to: 'user-2' },
        { id: 'task-2', title: 'Buy soap', completed: false, created_at: '2026-11-24T00:00:00Z', workspace_id: 'space-1', user_id: 'user-2', assigned_to: 'user-1' },
        { id: 'task-3', title: 'Fix tap', completed: true, created_at: '2026-11-23T00:00:00Z', workspace_id: 'space-1', user_id: 'user-1', assigned_to: null },
        { id: 'task-4', title: 'My diary', completed: false, created_at: '2026-11-23T00:00:00Z', user_id: 'user-1' },
      ], { spaces: [SPACE] });
      spaceRpc();
      render(<App />);
      await openSpace();

      expect(screen.getByRole('heading', { level: 1, name: 'Flat 4B' })).toBeInTheDocument();
      expect(screen.getByText('Chores for the flat')).toBeInTheDocument();
      expect(screen.getByText('1 of 3 done')).toBeInTheDocument();
      expect(screen.queryByText('My diary')).not.toBeInTheDocument();
      expect(await screen.findByText('mate')).toBeInTheDocument();

      fireEvent.change(screen.getByRole('combobox', { name: 'Filter by assignee' }), { target: { value: 'me' } });
      expect(screen.getByText('Buy soap')).toBeInTheDocument();
      expect(screen.queryByText('Take out bins')).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole('combobox', { name: 'Filter by assignee' }), { target: { value: 'none' } });
      expect(screen.getByText('Fix tap')).toBeInTheDocument();
      expect(screen.queryByText('Buy soap')).not.toBeInTheDocument();
    });

    it('assigns a task to a member from its details', async () => {
      const query = configureWorkspace([{ id: 'task-1', title: 'Take out bins', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1', user_id: 'user-1', assigned_to: null }], { spaces: [SPACE] });
      spaceRpc();
      render(<App />);
      await openSpace();
      fireEvent.click(await screen.findByRole('button', { name: 'Take out bins' }));
      const assignee = await screen.findByRole('combobox', { name: 'Assignee for Take out bins' });
      await waitFor(() => expect(within(assignee).getByRole('option', { name: 'mate@example.com' })).toBeInTheDocument());
      fireEvent.change(assignee, { target: { value: 'user-2' } });

      expect(await screen.findByText('Assigned to mate.')).toBeInTheDocument();
      expect(query.update).toHaveBeenCalledWith({ assigned_to: 'user-2' });
    });

    it('assigns a new task while adding it', async () => {
      const query = configureWorkspace([], { spaces: [SPACE] });
      spaceRpc();
      render(<App />);
      await openSpace();
      fireEvent.change(screen.getByRole('textbox', { name: 'New task' }), { target: { value: 'Pay internet bill' } });
      fireEvent.click(screen.getByRole('button', { name: /Details/ }));
      fireEvent.change(await screen.findByLabelText('Assign to'), { target: { value: 'user-2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
      await waitFor(() => expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ title: 'Pay internet bill', workspace_id: 'space-1', assigned_to: 'user-2' })));
    });

    it('asks before moving a private task into a space, explaining who will see it', async () => {
      const query = configureWorkspace([{ id: 'task-1', title: 'Plan party', completed: false, created_at: '2026-11-25T00:00:00Z', user_id: 'user-1', notes: 'Secret guest list' }], { spaces: [SPACE] });
      spaceRpc();
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Plan party' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Move Plan party' }), { target: { value: 'space-1' } });

      const dialog = await screen.findByRole('dialog', { name: 'Move to Flat 4B?' });
      expect(dialog).toHaveTextContent('Everyone in Flat 4B will be able to see and edit “Plan party”, including its notes and steps.');
      expect(query.update).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move task' }));

      expect(await screen.findByText('Moved “Plan party” to Flat 4B.')).toBeInTheDocument();
      expect(query.update).toHaveBeenCalledWith({ workspace_id: 'space-1' });
      expect(screen.queryByRole('button', { name: 'Plan party' })).not.toBeInTheDocument();
    });

    it('only lets the task’s creator move it', async () => {
      configureWorkspace([{ id: 'task-1', title: 'Buy soap', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1', user_id: 'user-2' }], { spaces: [SPACE] });
      spaceRpc();
      render(<App />);
      await openSpace();
      fireEvent.click(await screen.findByRole('button', { name: 'Buy soap' }));
      expect(await screen.findByText('Only mate (who added this task) can move it.')).toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Move Buy soap' })).not.toBeInTheDocument();
    });

    it('lets the owner hand the space to another member', async () => {
      configureWorkspace([], { spaces: [SPACE] });
      spaceRpc({ transfer_workspace_ownership: { data: null, error: null } });
      render(<App />);
      await openSpace();
      fireEvent.click(screen.getByRole('button', { name: 'Space settings' }));
      const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Make mate@example.com the owner' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Make owner' }));

      expect(await within(dialog).findByText(/mate@example.com now owns this space/)).toBeInTheDocument();
      expect(mocks.rpc).toHaveBeenCalledWith('transfer_workspace_ownership', { p_workspace_id: 'space-1', p_new_owner: 'user-2' });
      expect(within(dialog).getByRole('heading', { name: 'Leave this space' })).toBeInTheDocument();
    });

    it('explains server-side invitation rules, such as someone already being a member', async () => {
      configureWorkspace([], { spaces: [SPACE] });
      spaceRpc({ create_workspace_invite: { data: null, error: { code: 'P0001', message: 'That person is already a member of this space' } } });
      render(<App />);
      await openSpace();
      fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
      const dialog = await screen.findByRole('dialog', { name: 'Invite to Flat 4B' });
      fireEvent.change(within(dialog).getByLabelText('Their account email'), { target: { value: 'mate@example.com' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
      expect(await within(dialog).findByText('That person is already a member of this space.')).toBeInTheDocument();
    });

    it('explains an expired invitation link', async () => {
      window.history.replaceState({}, '', '/#invite=11111111-2222-3333-4444-555555555555');
      configureWorkspace([]);
      spaceRpc({ accept_workspace_invite: { data: null, error: { code: 'P0001', message: 'This invitation has expired. Ask the owner for a new one' } } });
      render(<App />);
      expect(await screen.findByText('This invitation has expired. Ask the owner for a new one.')).toBeInTheDocument();
    });

    it('returns to Personal with an explanation when you lose access to the open space', async () => {
      const spaces = [SPACE];
      const handlers = [];
      configureWorkspace([{ id: 'task-1', title: 'Take out bins', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1', user_id: 'user-1' }], { spaces });
      mocks.channel.mockImplementation(() => { const channel = { on: vi.fn((event, filter, callback) => { handlers.push({ table: filter.table, callback }); return channel; }), subscribe: vi.fn() }; return channel; });
      spaceRpc();
      render(<App />);
      await openSpace();
      expect(await screen.findByText('Take out bins')).toBeInTheDocument();

      spaces.length = 0; // The owner removed us.
      handlers.filter((handler) => handler.table === 'workspace_members').forEach((handler) => handler.callback());

      expect(await screen.findByText('You no longer have access to “Flat 4B”. Showing your personal tasks.')).toBeInTheDocument();
      expect(screen.queryByText('Take out bins')).not.toBeInTheDocument();
    });

    it('still loads tasks before the latest schema.sql has been run, without assignment', async () => {
      const query = configureWorkspace([{ id: 'task-1', title: 'Old project task', completed: false, created_at: '2026-11-25T00:00:00Z', workspace_id: 'space-1' }], { spaces: [SPACE] });
      const select = query.select.getMockImplementation();
      query.select.mockImplementation((columns) => (typeof columns === 'string' && columns.includes('assigned_to')
        ? makeQuery({ data: null, error: { code: '42703', message: 'column tasks.assigned_to does not exist' } })
        : select(columns)));
      spaceRpc();
      render(<App />);
      await openSpace();
      expect(await screen.findByText('Old project task')).toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Filter by assignee' })).not.toBeInTheDocument();
    });
  });

  describe('AI assistant', () => {
    const NOTIFICATION_STATUS = { data: { email: { configured: true }, sms: { configured: false, bangladeshOnly: true } }, error: null };
    // Answers ai-assist calls with `answers[action]`; every other function gets the usual status.
    const withAi = (answers) => mocks.invoke.mockImplementation((name, { body }) => Promise.resolve(name !== 'ai-assist'
      ? NOTIFICATION_STATUS
      : body.action === 'status' ? { data: { configured: true, dailyLimit: 30 }, error: null } : { data: answers[body.action], error: null }));
    const aiCall = (action) => mocks.invoke.mock.calls.find(([name, { body }]) => name === 'ai-assist' && body.action === action);

    // Waits until the app has asked the server about Gemini and switched to it.
    const fillButtonUsingGemini = async () => {
      const button = await screen.findByRole('button', { name: 'Fill with AI' });
      await waitFor(() => expect(button).toHaveAttribute('title', expect.stringContaining('Uses Google Gemini')));
      return button;
    };
    const localInput = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

    it('uses the free built-in assistant, in the browser, when the server has no Gemini key', async () => {
      const query = configureWorkspace([]);
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'remind me to pay the electricity bill tomorrow at 9am, urgent' } });
      await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('ai-assist', { body: { action: 'status' } }));
      const fill = screen.getByRole('button', { name: 'Fill with AI' });
      expect(fill).toHaveAttribute('title', expect.stringContaining('nothing leaves your browser'));
      fireEvent.click(fill);

      expect(await screen.findByText(/Filled in by AI/)).toBeInTheDocument();
      expect(aiCall('tasks')).toBeUndefined();
      const tomorrowAtNine = new Date();
      tomorrowAtNine.setDate(tomorrowAtNine.getDate() + 1);
      tomorrowAtNine.setHours(9, 0, 0, 0);
      expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('Pay the electricity bill');
      expect(screen.getByLabelText('Due date and time')).toHaveValue(localInput(tomorrowAtNine));
      expect(screen.getByLabelText('Category')).toHaveValue('Finance');
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

      await waitFor(() => expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Pay the electricity bill', priority: 'high', category: 'Finance', due_at: tomorrowAtNine.toISOString(),
      })));
    });

    it('sets the repeat from words like “every day” with the built-in assistant', async () => {
      configureWorkspace([]);
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'water the plants every day at 8am' } });
      fireEvent.click(screen.getByRole('button', { name: 'Fill with AI' }));

      expect(await screen.findByText(/Filled in by AI/)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('Water the plants');
      expect(screen.getByLabelText('Repeat')).toHaveValue('daily');
    });

    it('reads a pasted message into tasks with the built-in assistant', async () => {
      configureWorkspace([]);
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Import tasks' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Paste a list' }));
      fireEvent.change(screen.getByLabelText('Your list'), { target: { value: 'Hi all,\nThe project proposal is due on Thursday at 11:59 pm.\nThe midterm exam will be held next Sunday at 10am.\nThanks' } });
      fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

      const list = await screen.findByRole('list', { name: 'Tasks to import' });
      expect(within(list).getByText('Finish project proposal')).toBeInTheDocument();
      expect(within(list).getByText('Midterm exam')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Import 2 tasks' })).toBeInTheDocument();
    });

    it('suggests steps for the kind of task with the built-in assistant', async () => {
      configureWorkspace([{ id: 'task-1', title: 'Study for the chemistry final', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Study for the chemistry final' }));
      fireEvent.click(await screen.findByRole('button', { name: /Suggest steps with AI/ }));

      expect(await screen.findByText(/Added 6 suggested steps/)).toBeInTheDocument();
      expect(within(screen.getByRole('list', { name: 'Subtasks' })).getByText('List every topic the exam covers')).toBeInTheDocument();
      expect(aiCall('steps')).toBeUndefined();
    });

    it('fills the new-task form from plain words, for the person to check before adding', async () => {
      const query = configureWorkspace([]);
      withAi({ tasks: { tasks: [{ title: 'Submit lab report', due: '2026-12-11T17:00', priority: 'high', category: 'Learning', notes: 'Room 402', steps: ['Write intro', 'Add graphs'] }] } });
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'lab report fri 5pm important, room 402' } });
      fireEvent.click(await fillButtonUsingGemini());

      expect(await screen.findByText(/Filled in by AI/)).toBeInTheDocument();
      expect(aiCall('tasks')[1].body).toMatchObject({ text: 'lab report fri 5pm important, room 402', categories: expect.arrayContaining(['Work', 'Personal']) });
      expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('Submit lab report');
      expect(screen.getByLabelText('Due date and time')).toHaveValue('2026-12-11T17:00');
      fireEvent.click(screen.getByRole('button', { name: 'Remove step Add graphs' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

      await waitFor(() => expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Submit lab report', priority: 'high', category: 'Learning', notes: 'Room 402', due_at: new Date('2026-12-11T17:00').toISOString(),
        subtasks: [expect.objectContaining({ title: 'Write intro', completed: false })],
      })));
    });

    it('keeps the repeat Gemini reads from the text', async () => {
      configureWorkspace([]);
      withAi({ tasks: { tasks: [{ title: 'Team stand-up', due: '2026-12-14T09:30', priority: 'normal', category: 'Work', notes: '', steps: [], repeat: 'weekly' }] } });
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'team stand-up every monday 9:30' } });
      fireEvent.click(await fillButtonUsingGemini());

      expect(await screen.findByText(/Filled in by AI/)).toBeInTheDocument();
      expect(screen.getByLabelText('Repeat')).toHaveValue('weekly');
    });

    it('opens the import preview when the text holds several tasks', async () => {
      configureWorkspace([{ id: 'a', title: 'Buy milk', completed: false, created_at: '2026-11-20T00:00:00Z' }]);
      withAi({ tasks: { tasks: [
        { title: 'Buy milk', due: null, priority: 'normal', category: '', notes: '', steps: [] },
        { title: 'Pay electricity bill', due: '2026-12-15T23:59', priority: 'normal', category: 'Home', notes: '', steps: [] },
      ] } });
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'milk and pay the electricity bill by the 15th' } });
      fireEvent.click(await fillButtonUsingGemini());

      const list = await screen.findByRole('list', { name: 'Tasks to import' });
      expect(within(list).getByText('Pay electricity bill')).toBeInTheDocument();
      expect(within(list).getByRole('checkbox', { name: /Buy milk/ })).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Import 1 task' })).toBeInTheDocument();
    });

    const geminiLimitReached = () => mocks.invoke.mockImplementation((name, { body }) => {
      if (name !== 'ai-assist') return Promise.resolve(NOTIFICATION_STATUS);
      if (body.action === 'status') return Promise.resolve({ data: { configured: true }, error: null });
      return Promise.resolve({ data: null, error: { name: 'FunctionsHttpError', message: 'non-2xx', context: { status: 429, json: async () => ({ error: 'You’ve used all 30 AI requests for today. They reset at midnight UTC.' }) } } });
    });

    it('lets the built-in assistant answer when Gemini can’t', async () => {
      configureWorkspace([]);
      geminiLimitReached();
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'gym tomorrow 7am' } });
      fireEvent.click(await fillButtonUsingGemini());

      expect(await screen.findByText(/Filled in by AI/)).toBeInTheDocument();
      expect(aiCall('tasks')).toBeDefined();
      expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('Gym');
    });

    it('explains a failure instead of filling anything in', async () => {
      configureWorkspace([]);
      geminiLimitReached();
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'thanks' } });
      fireEvent.click(await fillButtonUsingGemini());

      expect(await screen.findByText(/used all 30 AI requests for today/)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'New task' })).toHaveValue('thanks');
    });

    it('suggests new steps for a task, which are kept only when the person saves', async () => {
      const query = configureWorkspace([{ id: 'task-1', title: 'Plan trip to Sylhet', completed: false, created_at: '2026-11-25T00:00:00Z', subtasks: [{ id: 's1', title: 'Book hotel', completed: false }] }]);
      withAi({ steps: { steps: ['Book hotel', 'Buy bus tickets', 'Pack rain jacket'] } });
      render(<App />);
      await fillButtonUsingGemini();
      fireEvent.click(await screen.findByRole('button', { name: 'Plan trip to Sylhet' }));
      fireEvent.click(await screen.findByRole('button', { name: /Suggest steps with AI/ }));

      expect(await screen.findByText(/Added 2 suggested steps/)).toBeInTheDocument();
      expect(aiCall('steps')[1].body).toEqual({ action: 'steps', title: 'Plan trip to Sylhet', notes: '', existing: ['Book hotel'] });
      expect(query.update).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(query.update).toHaveBeenCalledWith(expect.objectContaining({
        subtasks: [expect.objectContaining({ title: 'Book hotel' }), expect.objectContaining({ title: 'Buy bus tickets' }), expect.objectContaining({ title: 'Pack rain jacket' })],
      })));
    });

    it('understands searches like “overdue” and says what it is showing', async () => {
      configureWorkspace([
        { id: 'task-1', title: 'Late report', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: new Date(Date.now() - 2 * 86400000).toISOString() },
        { id: 'task-2', title: 'Future report', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: new Date(Date.now() + 20 * 86400000).toISOString() },
      ]);
      render(<App />);
      expect(await screen.findByText('Future report')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks' }), { target: { value: 'overdue report' } });

      expect(await screen.findByText(/Showing tasks: overdue/)).toHaveTextContent('Showing tasks: overdue matching “report”');
      expect(screen.getByText('Late report')).toBeInTheDocument();
      expect(screen.queryByText('Future report')).not.toBeInTheDocument();
    });

    it('warns about a task that is already on the list', async () => {
      configureWorkspace([{ id: 'task-1', title: 'Submit the lab report', completed: false, created_at: '2026-11-25T00:00:00Z' }]);
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'submit lab report' } });
      expect(await screen.findByText(/Already on your list/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
      expect(await screen.findByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    });

    it('remembers a category the person chose, in this browser only', async () => {
      configureWorkspace([]);
      render(<App />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'New task' }), { target: { value: 'Robotics club meeting' } });
      fireEvent.click(screen.getByRole('button', { name: /Details/ }));
      fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Clubs' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem('daylight-ai-corrections:user-1') || '[]')).toEqual([
        expect.objectContaining({ text: 'Robotics club meeting', label: 'Clubs' }),
      ]));
      window.localStorage.removeItem('daylight-ai-corrections:user-1');
    });

    it('plans the day with the built-in assistant without changing anything', async () => {
      const query = configureWorkspace([{ id: 'task-1', title: 'Overdue essay', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: new Date(Date.now() - 86400000).toISOString(), priority: 'high' }]);
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Plan my day' }));
      const plan = await screen.findByRole('list', { name: 'Today’s plan' });
      expect(within(plan).getByText('Overdue essay')).toBeInTheDocument();
      expect(query.update).not.toHaveBeenCalled();
      window.localStorage.clear();
    });

    it('spreads overdue tasks over the next days, with Undo', async () => {
      const due = new Date(Date.now() - 3 * 86400000);
      const query = configureWorkspace([{ id: 'task-1', title: 'Missed reading', completed: false, created_at: '2026-11-25T00:00:00Z', due_at: due.toISOString() }]);
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Catch up on 1 overdue task' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Reschedule 1 task' }));

      await waitFor(() => expect(query.update).toHaveBeenCalledWith({ due_at: expect.any(String) }));
      const moved = new Date(query.update.mock.calls[0][0].due_at);
      expect(moved.getTime()).toBeGreaterThan(Date.now());
      expect(moved.getHours()).toBe(due.getHours());
      expect(await screen.findByText('Rescheduled 1 overdue task.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(query.update).toHaveBeenLastCalledWith({ due_at: due.toISOString() }));
    });

    it('turns the weekly summary email on', async () => {
      configureWorkspace([]);
      const rpc = mocks.rpc.getMockImplementation();
      mocks.rpc.mockImplementation((name, args) => (name === 'set_weekly_digest' ? Promise.resolve({ data: { enabled: args.p_enabled }, error: null }) : rpc(name, args)));
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'Reminders' }));
      const toggle = await screen.findByRole('switch', { name: 'Weekly summary email' });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
      expect(mocks.rpc).toHaveBeenCalledWith('set_weekly_digest', { p_enabled: true });
    });

    describe('chat', () => {
      const TASK = { id: 'task-1', title: 'Old flyer', completed: false, created_at: '2026-11-25T00:00:00Z' };
      const withChat = (reply) => mocks.invoke.mockImplementation((name, { body }) => Promise.resolve(
        name === 'ai-chat' ? { data: reply, error: null }
          : name !== 'ai-assist' ? NOTIFICATION_STATUS
            : body.action === 'status' ? { data: { configured: true, dailyLimit: 30 }, error: null } : { data: null, error: null }));

      it('is only offered when Gemini is set up', async () => {
        configureWorkspace([]);
        render(<App />);
        await screen.findByRole('textbox', { name: 'New task' });
        await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('ai-assist', { body: { action: 'status' } }));
        expect(screen.queryByRole('button', { name: 'Ask Daylight' })).not.toBeInTheDocument();
      });

      it('changes nothing until the person applies a suggestion, and deletes with Undo', async () => {
        const query = configureWorkspace([TASK]);
        withChat({ reply: 'I suggest deleting it.', proposals: [{ kind: 'delete', task_id: 'task-1', current_title: 'Old flyer', reason: 'The event is over.' }] });
        render(<App />);
        fireEvent.click(await screen.findByRole('button', { name: 'Ask Daylight' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Message to the assistant' }), { target: { value: 'delete the old flyer task' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        expect(await screen.findByText('I suggest deleting it.')).toBeInTheDocument();
        const chatCall = mocks.invoke.mock.calls.find(([name]) => name === 'ai-chat');
        expect(chatCall[1].body.messages).toEqual([{ role: 'user', text: 'delete the old flyer task' }]);
        expect(screen.getByText('Delete “Old flyer”')).toBeInTheDocument();
        expect(screen.getByText('Old flyer')).toBeInTheDocument();
        expect(query.delete).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        expect(await screen.findByText('Deleted “Old flyer”.')).toBeInTheDocument();
        expect(screen.getByText('Applied')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(await screen.findByText('Task restored.')).toBeInTheDocument();
        expect(query.delete).not.toHaveBeenCalled();
      });

      it('applies a change through the normal save, and skips one the person declines', async () => {
        const query = configureWorkspace([TASK]);
        withChat({ reply: 'Two ideas.', proposals: [
          { kind: 'update', task_id: 'task-1', current_title: 'Old flyer', priority: 'high', reason: 'It’s urgent.' },
          { kind: 'complete', task_id: 'task-1', current_title: 'Old flyer', reason: 'Maybe done?' },
        ] });
        render(<App />);
        fireEvent.click(await screen.findByRole('button', { name: 'Ask Daylight' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Message to the assistant' }), { target: { value: 'make it urgent' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));

        const cards = await screen.findByRole('group', { name: 'Suggested changes' });
        fireEvent.click(within(cards).getAllByRole('button', { name: 'Skip' })[1]);
        fireEvent.click(within(cards).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(query.update).toHaveBeenCalledWith({ priority: 'high' }));
        expect(query.update).not.toHaveBeenCalledWith(expect.objectContaining({ completed: true }));
        expect(within(cards).getByText('Skipped')).toBeInTheDocument();
      });
    });
  });
});
