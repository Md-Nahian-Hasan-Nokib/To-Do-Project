import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import useVoiceInput, { voiceErrorMessage } from './useVoiceInput';

class FakeRecognition {
  static last = null;
  constructor() { FakeRecognition.last = this; }
  start() {}
  stop() { this.onend?.(); }
}

describe('voice input', () => {
  afterEach(() => { delete window.webkitSpeechRecognition; delete navigator.brave; });

  it('explains each kind of failure instead of one general message', () => {
    expect(voiceErrorMessage('network', 'en-US')).toMatch(/couldn’t reach its speech service/);
    expect(voiceErrorMessage('audio-capture', 'en-US')).toMatch(/No microphone was found/);
    expect(voiceErrorMessage('language-not-supported', 'bn-BD')).toMatch(/can’t recognise বাংলা/);
    expect(voiceErrorMessage('not-allowed', 'en-US')).toMatch(/Allow the microphone/);
    expect(voiceErrorMessage('aborted', 'en-US')).toBe('');
    expect(voiceErrorMessage('something-new', 'en-US')).toBe('Voice input stopped (something-new). Try again, or type the task.');
  });

  it('passes on what was said and shows the reason it stopped', () => {
    window.webkitSpeechRecognition = FakeRecognition;
    const onText = vi.fn();
    const { result } = renderHook(() => useVoiceInput(onText));
    expect(result.current.supported).toBe(true);

    act(() => result.current.start('en-US'));
    expect(result.current.listening).toBe(true);
    act(() => { FakeRecognition.last.onresult({ results: [[{ transcript: 'buy milk tomorrow' }]] }); FakeRecognition.last.onend(); });
    expect(onText).toHaveBeenCalledWith('buy milk tomorrow');
    expect(result.current.listening).toBe(false);

    act(() => result.current.start('en-US'));
    act(() => { FakeRecognition.last.onerror({ error: 'network' }); FakeRecognition.last.onend(); });
    expect(result.current.error).toMatch(/speech service/);
  });

  it('is hidden in Brave, which has no speech service', () => {
    window.webkitSpeechRecognition = FakeRecognition;
    navigator.brave = { isBrave: () => Promise.resolve(true) };
    const { result } = renderHook(() => useVoiceInput(vi.fn()));
    expect(result.current.supported).toBe(false);
  });
});
