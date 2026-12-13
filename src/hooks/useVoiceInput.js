import { useEffect, useRef, useState } from 'react';

const recognitionClass = () => (typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null);
export const VOICE_LANG_KEY = 'daylight-voice-lang';
export const VOICE_LANGUAGES = [{ id: 'en-US', label: 'English' }, { id: 'bn-BD', label: 'বাংলা' }];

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
    listener.onerror = (event) => setError(event.error === 'not-allowed' || event.error === 'service-not-allowed'
      ? 'Allow the microphone for this site to speak a task.'
      : event.error === 'no-speech' ? 'Didn’t catch that. Try again.' : 'Voice input stopped. Try again, or type the task.');
    listener.onend = () => setListening(false);
    recognition.current = listener;
    setError('');
    setListening(true);
    try { listener.start(); } catch { setListening(false); }
  };
  const stop = () => recognition.current?.stop?.();

  return { supported: Boolean(recognitionClass()), listening, error, start, stop, clearError: () => setError('') };
}
