// Retry and late-delivery policy, kept free of I/O so it can be unit tested.

import type { DeliveryResult } from '../_shared/delivery.ts';

export type ClaimedReminder = {
  reminder_id: string;
  task_id: string;
  user_id: string;
  channel: 'email' | 'sms';
  scheduled_at: string;
  timezone: string;
  attempt_count: number;
  task_title: string;
  task_notes: string | null;
  task_due_at: string | null;
  task_priority: string;
  task_completed: boolean;
  workspace_name: string | null;
  email: string | null;
  email_confirmed: boolean;
  display_name: string | null;
  phone_e164: string | null;
  phone_verified: boolean;
  email_enabled: boolean;
  sms_enabled: boolean;
};

/** Total delivery attempts, including the first. */
export const MAX_ATTEMPTS = 4;
/** Wait before attempt 2, 3 and 4. */
export const RETRY_DELAYS_MINUTES = [1, 5, 15];
/** Matches sync_task_reminders(): late reminders are dropped an hour after the deadline (or reminder time). */
export const LATE_LIMIT_MS = 60 * 60 * 1000;

export function isStale(reminder: Pick<ClaimedReminder, 'scheduled_at' | 'task_due_at'>, now: Date): boolean {
  const scheduled = new Date(reminder.scheduled_at).getTime();
  const reference = Math.max(scheduled, reminder.task_due_at ? new Date(reminder.task_due_at).getTime() : scheduled);
  return now.getTime() > reference + LATE_LIMIT_MS;
}

export type Decision =
  | { status: 'sent'; providerMessageId: string | null }
  | { status: 'pending'; nextAttemptAt: string; error: string }
  | { status: 'failed'; error: string };

/** attemptCount is the number of attempts made so far, including the one that produced `result`. */
export function decideOutcome(result: DeliveryResult, attemptCount: number, now: Date): Decision {
  if (result.ok) return { status: 'sent', providerMessageId: result.providerMessageId };
  if (result.retryable && attemptCount < MAX_ATTEMPTS) {
    const delay = RETRY_DELAYS_MINUTES[Math.min(attemptCount - 1, RETRY_DELAYS_MINUTES.length - 1)];
    return { status: 'pending', nextAttemptAt: new Date(now.getTime() + delay * 60000).toISOString(), error: `Attempt ${attemptCount} failed, retrying: ${result.error}` };
  }
  const suffix = result.retryable ? ` (gave up after ${attemptCount} attempts)` : '';
  return { status: 'failed', error: `${result.error}${suffix}`.slice(0, 500) };
}
