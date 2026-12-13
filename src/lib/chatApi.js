// The chat assistant (Gemini only): sends the conversation to the ai-chat Edge Function and turns
// its proposals into changes the app applies after the person confirms each one.

import { callAiFunction, localNow } from './aiApi';
import { formatDueDate } from './taskUtils';

const PRIORITY_WORDS = { high: 'high', normal: 'normal', low: 'low' };

/**
 * Sends the conversation ([{ role: 'user' | 'assistant', text }]); the last message is the person's.
 * Resolves to { reply, proposals } or { error }.
 */
export async function sendChat(messages) {
  const result = await callAiFunction('ai-chat', {
    messages: messages.slice(-12).map(({ role, text }) => ({ role, text })),
    now: localNow(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
  if (result.error) return { error: result.error };
  const reply = typeof result.data?.reply === 'string' ? result.data.reply : '';
  const proposals = Array.isArray(result.data?.proposals) ? result.data.proposals : [];
  return { reply, proposals: proposals.map((proposal, index) => ({ ...proposal, key: `${Date.now()}-${index}` })) };
}

/** "YYYY-MM-DDTHH:mm" (the person's local time) to an ISO instant, or null. */
export function localToIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The column changes an "update" proposal makes. */
export function proposalChanges(proposal) {
  const changes = {};
  if (proposal.title) changes.title = proposal.title;
  if (proposal.due) changes.due_at = localToIso(proposal.due);
  else if (proposal.clear_due) changes.due_at = null;
  if (proposal.priority) changes.priority = proposal.priority;
  if (proposal.category) changes.category = proposal.category;
  if (proposal.notes != null) changes.notes = proposal.notes;
  return changes;
}

/** A one-line description of a proposal for its confirmation card. */
export function describeProposal(proposal, now = new Date()) {
  const name = `“${proposal.current_title || proposal.title || 'this task'}”`;
  const due = proposal.due ? formatDueDate(localToIso(proposal.due), now) : null;
  switch (proposal.kind) {
    case 'create': return `Add ${name}${due ? `, due ${due}` : ''}${proposal.priority && proposal.priority !== 'normal' ? `, ${PRIORITY_WORDS[proposal.priority]} priority` : ''}`;
    case 'complete': return `Mark ${name} done`;
    case 'reopen': return `Reopen ${name}`;
    case 'delete': return `Delete ${name}`;
    default: {
      const parts = [];
      if (proposal.title && proposal.title !== proposal.current_title) parts.push(`rename it “${proposal.title}”`);
      if (due) parts.push(`due ${due}`);
      if (proposal.clear_due && !proposal.due) parts.push('remove the due date');
      if (proposal.priority) parts.push(`${PRIORITY_WORDS[proposal.priority]} priority`);
      if (proposal.category) parts.push(`category ${proposal.category}`);
      if (proposal.notes != null) parts.push('new notes');
      return `Change ${name}: ${parts.join(', ') || 'details'}`;
    }
  }
}
