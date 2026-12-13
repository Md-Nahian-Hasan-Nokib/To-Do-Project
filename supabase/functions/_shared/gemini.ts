// Google Gemini, the AI behind ai-assist (and ai-chat). All Gemini SDK code lives here.
//
// Secrets: GEMINI_API_KEY (required; from https://aistudio.google.com/apikey)
//          GEMINI_MODEL   (optional; defaults to DEFAULT_MODEL)
//
// On Google's free tier, Google may use what is sent to improve its products. The privacy notice
// (public/privacy.html) says so; a paid Gemini API key doesn't have this.

import { ApiError, FinishReason, GoogleGenAI, ThinkingLevel } from 'npm:@google/genai@3.9.0';
import type { Content, GenerateContentConfig, GenerateContentResponse, Part } from 'npm:@google/genai@3.9.0';
import { env, sanitizeError } from './delivery.ts';

export const DEFAULT_MODEL = 'gemini-4-hydrogen';
export type { Content, Part };

export const geminiConfigured = () => Boolean(env('GEMINI_API_KEY'));
export const geminiModel = () => env('GEMINI_MODEL') || DEFAULT_MODEL;

let client: GoogleGenAI | null = null;
export function gemini(): GoogleGenAI {
  client ||= new GoogleGenAI({ apiKey: env('GEMINI_API_KEY') });
  return client;
}

/**
 * Light thinking keeps short jobs quick. Gemini 3 and later take a thinking level; older models
 * (if GEMINI_MODEL names one) don't, so they get no thinking setting at all.
 */
export function thinkingFor(model: string): Pick<GenerateContentConfig, 'thinkingConfig'> {
  return /^gemini-([3-9]|\d{2,})/.test(model) ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {};
}

/** Thrown when Gemini declines the request or its reply (safety and similar filters). */
export class GeminiRefusal extends Error {}

const BLOCKED_FINISH = new Set<string>([FinishReason.SAFETY, FinishReason.PROHIBITED_CONTENT, FinishReason.BLOCKLIST, FinishReason.SPII, FinishReason.RECITATION]);

/** Throws GeminiRefusal for a declined request or reply, and an Error for a cut-off one. */
export function checkFinished(response: GenerateContentResponse) {
  if (response.promptFeedback?.blockReason) throw new GeminiRefusal(String(response.promptFeedback.blockReason));
  const finish = response.candidates?.[0]?.finishReason;
  if (finish && BLOCKED_FINISH.has(finish)) throw new GeminiRefusal(String(finish));
  if (finish === FinishReason.MAX_TOKENS) throw new Error('The AI reply was cut off.');
}

/**
 * One request whose reply must match `schema` (structured output). Returns the parsed JSON.
 * `parts` are sent before the prompt, for example an image to read.
 */
export async function askJson({ system, prompt, schema, parts = [], maxOutputTokens = 8000 }: {
  system: string; prompt: string; schema: Record<string, unknown>; parts?: Part[]; maxOutputTokens?: number;
}): Promise<unknown> {
  const model = geminiModel();
  const response = await gemini().models.generateContent({
    model,
    contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
    config: {
      systemInstruction: system,
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      maxOutputTokens,
      ...thinkingFor(model),
    },
  });
  checkFinished(response);
  const text = response.text;
  if (!text) throw new Error('The AI sent no text.');
  return JSON.parse(text);
}

/** A failed Gemini call as { message for the person, HTTP status }, logged without personal data. */
export function geminiFailure(error: unknown, event: string): { message: string; status: number } {
  const log = (kind: string, status?: number) => console.error(JSON.stringify({ event, kind, status, error: sanitizeError(String((error as Error)?.message || error)) }));
  if (error instanceof GeminiRefusal) { log('refused'); return { message: 'The AI couldn’t help with this. Try rewording it.', status: 422 }; }
  if (error instanceof ApiError) {
    log('api', error.status);
    if (error.status === 429) return { message: 'The AI is busy or out of free requests right now. Try again in a minute.', status: 503 };
    if (error.status === 401 || error.status === 403) return { message: 'The AI assistant isn’t set up correctly on the server (the Gemini API key was refused).', status: 503 };
    if (error.status === 400 || error.status === 404) return { message: 'The AI service didn’t accept the request. Check GEMINI_MODEL on the server.', status: 502 };
    return { message: 'The AI service had a problem. Try again.', status: 502 };
  }
  if (error instanceof TypeError) { log('connection'); return { message: 'Couldn’t reach the AI service. Try again.', status: 502 }; }
  log(error instanceof SyntaxError ? 'bad_json' : 'unexpected');
  return { message: 'The AI reply couldn’t be read. Try again.', status: 502 };
}
