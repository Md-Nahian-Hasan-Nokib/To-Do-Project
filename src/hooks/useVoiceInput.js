import { useEffect, useRef, useState } from 'react';

// Brave has the speech API but no speech service behind it, so it always fails with "network".
const recognitionClass = () => (typeof window === 'undefined' || navigator.brave ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null);
export const VOICE_LANG_KEY = 'daylight-voice-lang';
export const VOICE_LANGUAGES = [{ id: 'en-US', label: 'English' }, { id: 'bn-BD', label: 'বাংলা' }];

/** What to tell the person for each speech-recognition error code, or '' to say nothing. */
export function voiceErrorMessage(code, lang) {
  switch (code) {
    case 'aborted': return ''; // Stopped on purpose, or another tab took the microphone.
    case 'no-speech': return 'Didn’t catch that. Try again.';
    case 'not-allowed':
    case 'service-not-allowed':
      return typeof window !== 'undefined' && window.isSecureContext === false
        ? 'Voice input only works on a secure (https) page.'
        : 'Allow the microphone for this site to speak a task.';
    case 'audio-capture': return 'No microphone was found. Check that one is connected and allowed, then try again.';
    case 'network': return 'Your browser couldn’t reach its speech service. Voice input needs an internet connection and works best in Chrome or Edge.';
    case 'language-not-supported': return `This browser can’t recognise ${VOICE_LANGUAGES.find((option) => option.id === lang)?.label || 'that language'}. Choose another voice language in Details, or type the task.`;
    default: return `Voice input stopped${code ? ` (${code})` : ''}. Try again, or type the task.`;
  }
}

export function readVoiceLang() {
  try {
    const stored = window.localStorage.getItem(VOICE_LANG_KEY);
    if (VOICE_LANGUAGES.some((option) => option.id === stored)) return stored;
  } catch { /* Fall back to the browser language. */ }
  return /^bn/i.test(navigator.language || '') ? 'bn-BD' : 'en-US';
}

/**
 * Speech to text with the browser's own speech recognition (Web Speech API). In Chrome and Edge
 * the browser sends the audio to its maker's speech service; the app never sees or stores audio.
 * `onText(text)` gets what was said. Returns { supported, listening, error, start(lang), stop }.
 */
export default function useVoiceInput(onText) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const recognition = useRef(null);
  const latest = useRef(onText);
  useEffect(() => { latest.current = onText; });
  useEffect(() => () => recognition.current?.abort?.(), []);

  const start = (lang) => {
    const Recognition = recognitionClass();
    if (!Recognition || listening) return;
    const listener = new Recognition();
    listener.lang = lang;
    listener.interimResults = false;
    listener.continuous = false;
    listener.maxAlternatives = 1;
    listener.onresult = (event) => {
      const text = Array.from(event.results || []).map((result) => result[0]?.transcript || '').join(' ').trim();
      if (text) latest.current(text);
    };
    listener.onerror = (event) => setError(voiceErrorMessage(event.error, lang));
    listener.onend = () => setListening(false);
    recognition.current = listener;
    setError('');
    setListening(true);
    try { listener.start(); } catch { setListening(false); setError('Voice input couldn’t start. Try again, or type the task.'); }
  };
  const stop = () => recognition.current?.stop?.();

  return { supported: Boolean(recognitionClass()), listening, error, start, stop, clearError: () => setError('') };
}
