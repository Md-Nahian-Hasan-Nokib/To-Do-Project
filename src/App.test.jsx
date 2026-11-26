import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signUp: vi.fn(),
  signIn: vi.fn(),
  resetPassword: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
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
    signOut: mocks.signOut,
  },
  from: mocks.from,
  rpc: mocks.rpc,
  channel: mocks.channel,
  removeChannel: mocks.removeChannel,
}}));

function configureWorkspace(tasks) {
  const query = {
    select: vi.fn(), order: vi.fn(), insert: vi.fn(), single: vi.fn(),
    update: vi.fn(), delete: vi.fn(), eq: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.order.mockResolvedValue({ data: tasks, error: null });
  query.insert.mockReturnValue(query);
  query.single.mockResolvedValue({ data: { id: 'new-task', title: 'New task', completed: false, created_at: '2026-11-25T00:00:00Z' }, error: null });
  query.update.mockReturnValue(query);
  query.delete.mockReturnValue(query);
  query.eq.mockResolvedValue({ error: null });
  mocks.from.mockReturnValue(query);
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1', email: 'person@example.com' } } } });
  return query;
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
    expect(mocks.signUp).toHaveBeenCalledWith({ email: 'person@example.com', password: 'a-long-password-123', options: { emailRedirectTo: window.location.origin } });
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
    await screen.findByRole('heading', { name: 'Make room for what matters.' });
    fireEvent.change(screen.getByRole('textbox', { name: 'New task' }), { target: { value: 'New task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));

    expect(await screen.findByText('New task')).toBeInTheDocument();
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ title: 'New task', completed: false, due_at: null, priority: 'normal', category: '', notes: '', subtasks: [], repeat_rule: 'none', series_id: null, workspace_id: null }));
    expect(query.insert.mock.calls[0][0].id).toMatch(/^[0-9a-f-]{36}$/i);
  });
});
