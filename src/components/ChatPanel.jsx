import { useEffect, useRef, useState } from 'react';
import { Check, MessageCircle, Send, Sparkles, Trash2, X } from 'lucide-react';
import { describeProposal, sendChat } from '../lib/chatApi';

const EXAMPLES = ['What’s overdue?', 'Plan tomorrow for me', 'Move my lab tasks to Friday', 'আজকে কী কী করতে হবে?'];
const STATUS_WORDS = { applied: 'Applied', skipped: 'Skipped', failed: 'Didn’t work' };

/** What the assistant said, plus what the person did with its suggestions, for the next turn. */
function historyText(message) {
  if (!message.proposals?.length) return message.text;
  const outcomes = message.proposals.map((proposal) => `${describeProposal(proposal)}: ${proposal.status === 'pending' ? 'not decided yet' : proposal.status}`);
  return `${message.text}\n(Suggested changes. ${outcomes.join('; ')}.)`;
}

/**
 * The chat assistant (Gemini). It can look up tasks and suggest changes; each suggestion is a card
 * the person applies or skips. `onApply(proposal)` makes the change and resolves to an error
 * message, or null when it worked.
 */
export default function ChatPanel({ open, onClose, onApply, now }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  useEffect(() => { listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight }); }, [messages, busy]);

  const send = async (text) => {
    const value = text.trim();
    if (!value || busy) return;
    const next = [...messages, { role: 'user', text: value }];
    setMessages(next); setInput(''); setError(''); setBusy(true);
    const result = await sendChat(next.map((message) => ({ role: message.role, text: message.role === 'assistant' ? historyText(message) : message.text })));
    setBusy(false);
    if (result.error) { setError(result.error); setMessages(messages); setInput(value); return; }
    setMessages([...next, { role: 'assistant', text: result.reply, proposals: result.proposals.map((proposal) => ({ ...proposal, status: 'pending' })) }]);
  };

  const setStatus = (key, status, problem = '') => setMessages((current) => current.map((message) => (!message.proposals ? message : {
    ...message, proposals: message.proposals.map((proposal) => (proposal.key === key ? { ...proposal, status, problem } : proposal)),
  })));
  const apply = async (proposal) => {
    setStatus(proposal.key, 'working');
    const problem = await onApply(proposal);
    setStatus(proposal.key, problem ? 'failed' : 'applied', problem || '');
  };
  const applyAll = async (proposals) => {
    for (const proposal of proposals) {
      if (proposal.status === 'pending') await apply(proposal);
    }
  };

  if (!open) return null;
  return <aside className="chat-panel" aria-label="Ask Daylight">
    <header className="chat-head">
      <span className="chat-title"><Sparkles size={16} aria-hidden="true" />Ask Daylight</span>
      {messages.length > 0 && <button type="button" className="icon-button icon-button-sm" onClick={() => { setMessages([]); setError(''); }} aria-label="Start a new chat" title="New chat" disabled={busy}><Trash2 size={15} aria-hidden="true" /></button>}
      <button type="button" className="icon-button icon-button-sm" onClick={onClose} aria-label="Close the assistant"><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="chat-messages" ref={listRef} aria-live="polite">
      {messages.length === 0 && <div className="chat-empty">
        <p>Ask about your tasks, or ask for changes. You confirm every change before it happens.</p>
        <div className="chat-examples">{EXAMPLES.map((example) => <button key={example} type="button" className="chip-button" onClick={() => send(example)}>{example}</button>)}</div>
      </div>}
      {messages.map((message, index) => <div key={index} className={`chat-message is-${message.role}`}>
        <p>{message.text}</p>
        {message.proposals?.length > 0 && <div className="chat-proposals" role="group" aria-label="Suggested changes">
          {message.proposals.map((proposal) => <div key={proposal.key} className={`chat-proposal is-${proposal.status} ${proposal.kind === 'delete' ? 'is-delete' : ''}`}>
            <p className="chat-proposal-what">{describeProposal(proposal, now)}</p>
            {proposal.reason && <p className="chat-proposal-why">{proposal.reason}</p>}
            {proposal.problem && <p className="chat-proposal-why is-error" role="alert">{proposal.problem}</p>}
            {proposal.status === 'pending' || proposal.status === 'working' ? <div className="chat-proposal-actions">
              <button type="button" className="button button-ghost button-sm" disabled={proposal.status === 'working'} onClick={() => setStatus(proposal.key, 'skipped')}>Skip</button>
              <button type="button" className={`button button-sm ${proposal.kind === 'delete' ? 'button-danger' : 'button-primary'}`} disabled={proposal.status === 'working'} onClick={() => apply(proposal)}>
                {proposal.status === 'working' ? 'Applying…' : proposal.kind === 'delete' ? 'Delete' : 'Apply'}
              </button>
            </div> : <p className="chat-proposal-status">{proposal.status === 'applied' && <Check size={13} aria-hidden="true" />}{STATUS_WORDS[proposal.status]}</p>}
          </div>)}
          {message.proposals.filter((proposal) => proposal.status === 'pending').length > 1 && <button type="button" className="text-button" onClick={() => applyAll(message.proposals)}>Apply all {message.proposals.filter((proposal) => proposal.status === 'pending').length}</button>}
        </div>}
      </div>)}
      {busy && <p className="chat-message is-assistant is-thinking" role="status">Thinking…</p>}
    </div>
    {error && <p className="form-message is-error chat-error" role="alert">{error}</p>}
    <form className="chat-form" onSubmit={(event) => { event.preventDefault(); send(input); }}>
      <textarea ref={inputRef} rows={2} value={input} maxLength={2000} aria-label="Message to the assistant" placeholder="Ask about your tasks…"
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(input); } }} />
      <button type="submit" className="button button-primary" disabled={!input.trim() || busy} aria-label="Send"><Send size={16} aria-hidden="true" /></button>
    </form>
    <p className="chat-note">Uses Google Gemini. Your messages and the tasks it looks up are sent to Google.</p>
  </aside>;
}

/** The button that opens the assistant. */
export function ChatButton({ onClick, open }) {
  return <button type="button" className="chat-launch button button-primary" onClick={onClick} aria-expanded={open} aria-label="Ask Daylight">
    <MessageCircle size={18} aria-hidden="true" /><span>Ask AI</span>
  </button>;
}
