import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  ['select', 'order', 'insert', 'update', 'delete', 'eq', 'is', 'limit'].forEach((method) => { query[method] = vi.fn(() => query); });
  query.single = vi.fn().mockResolvedValue({ data: { id: 'new-task', title: 'New task', completed: false, created_at: '2026-11-25T00:00:00Z' }, error: null });
  query.maybeSingle = vi.fn().mockResolvedValue(result);
  query.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return query;
}

function configureWorkspace(tasks, { settings = DEFAULT_TEST_SETTINGS, reminders = [] } = {}) {
  const query = makeQuery({ data: tasks, error: null });
  const queries = {
    tasks: query,
    notification_settings: makeQuery({ data: settings, error: null }),
    task_reminders: makeQuery({ data: reminders, error: null }),
    workspace_members: makeQuery({ data: [], error: null }),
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
    mocks.rpc.mockImplementation((name) => Promise.resolve(name === 'create_workspace' ? { data: 'space-1', error: null } : { data: DEFAULT_TEST_SETTINGS, error: null }));
    const prompt = vi.spyOn(window, 'prompt');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New shared space' }));
    fireEvent.change(screen.getByLabelText('Space name'), { target: { value: 'Thesis group' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create space' }));

    expect(await screen.findByText(/Created “Thesis group”/)).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('create_workspace', { workspace_name: 'Thesis group' });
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

  it('reports a successful import as a notice, not an error', async () => {
    const query = configureWorkspace([]);
    query.insert.mockResolvedValue({ error: null });
    const { container } = render(<App />);
    await screen.findByRole('textbox', { name: 'New task' });
    const file = new File([JSON.stringify([{ title: 'Imported task' }])], 'backup.json', { type: 'application/json' });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });

    expect(await screen.findByText(/Imported 1 task into Personal/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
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
});
