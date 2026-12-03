// Phone number normalisation. Numbers are stored in E.164 form (+8801XXXXXXXXX).

const BANGLADESH_MOBILE = /^\+8801[3-9]\d{8}$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Accepts common ways people type a number and returns E.164, or null when it is not a valid
 * phone number. Bangladeshi local numbers (01XXXXXXXXX) are expanded with the 880 country code.
 */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let value = input.trim().replace(/[\s\-().]/g, '');
  if (!value || value.length > 20) return null;
  if (/^01[3-9]\d{8}$/.test(value)) return `+88${value}`;
  if (/^8801[3-9]\d{8}$/.test(value)) return `+${value}`;
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  if (value.startsWith('+880') && !BANGLADESH_MOBILE.test(value)) return null;
  return E164.test(value) ? value : null;
}

export const isBangladeshMobile = (e164: string) => BANGLADESH_MOBILE.test(e164);
