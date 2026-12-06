// Finds dates, times and repeats in a short piece of text, in English or Bangla, and reports
// which parts of the text they came from so the caller can remove them from the task title.
//
//   parseWhen('call mum tomorrow at 6pm', now)
//   -> { due: Date(tomorrow 18:00), repeat: 'none', spans: [[9, 17], [18, 25]] }

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
export const toAsciiDigits = (text) => text.replace(/[০-৯]/g, (digit) => String(BN_DIGITS.indexOf(digit)));

const WEEKDAYS = {
  sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, saturday: 6,
  // "sun" and "sat" are left out: "sun cream", "SAT exam".
};
const BN_WEEKDAYS = { রবিবার: 0, সোমবার: 1, মঙ্গলবার: 2, বুধবার: 3, বৃহস্পতিবার: 4, বৃহঃস্পতিবার: 4, শুক্রবার: 5, শনিবার: 6 };
const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, few: 3 };
// A time of day named without a clock time.
const PERIODS = { morning: [9, 0], noon: [12, 0], midday: [12, 0], afternoon: [15, 0], evening: [18, 0], night: [20, 0], tonight: [20, 0], midnight: [23, 59] };
const BN_PERIODS = { সকাল: [9, 0], দুপুর: [13, 0], বিকাল: [16, 0], বিকেল: [16, 0], সন্ধ্যা: [18, 0], রাত: [20, 0] };

const alt = (words) => Object.keys(words).sort((a, b) => b.length - a.length).join('|');
const WD = alt(WEEKDAYS);
const BN_WD = alt(BN_WEEKDAYS);
const MON = alt(MONTHS);
const NUM = `\\d+|${alt(NUMBER_WORDS)}`;
const BN_PERIOD = alt(BN_PERIODS);

// Word edges that also work for Bangla, where \b does not.
const word = (pattern) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${pattern})(?![\\p{L}\\p{M}\\p{N}])`, 'giu');
const amount = (value) => (/^\d+$/.test(value) ? Number(value) : NUMBER_WORDS[value] ?? 1);
const to24 = (hour, minute, meridiem) => {
  let h = hour;
  if (meridiem) h = (hour % 12) + (/^p/i.test(meridiem) ? 12 : 0);
  return h > 23 || minute > 59 ? null : [h, minute];
};

// Each rule fills one slot of the result (date, time or repeat). The first rule to fill a slot
// wins; later matches for a filled slot stay in the text.
const RULES = [
  // Repeats
  { slot: 'repeat', re: word(`every\\s+(${WD})`), apply: (m, r) => { r.repeat = 'weekly'; r.weekday = WEEKDAYS[m[1].toLowerCase()]; } },
  { slot: 'repeat', re: word(`প্রতি\\s*(${BN_WD})`), apply: (m, r) => { r.repeat = 'weekly'; r.weekday = BN_WEEKDAYS[m[1]]; } },
  { slot: 'repeat', re: word('every\\s+(?:single\\s+)?day|everyday|daily|প্রতিদিন|রোজ'), apply: (m, r) => { r.repeat = 'daily'; } },
  { slot: 'repeat', re: word('every\\s+(morning|evening|night)'), apply: (m, r) => { r.repeat = 'daily'; r.period ??= PERIODS[m[1].toLowerCase()]; } },
  { slot: 'repeat', re: word('every\\s+week|weekly|প্রতি\\s*সপ্তাহে'), apply: (m, r) => { r.repeat = 'weekly'; } },
  { slot: 'repeat', re: word('every\\s+month|monthly|প্রতি\\s*মাসে'), apply: (m, r) => { r.repeat = 'monthly'; } },

  // Relative days
  { slot: 'date', re: word('(?:the\\s+)?day\\s+after\\s+tomorrow|পরশু'), apply: (m, r) => { r.dayOffset = 2; } },
  { slot: 'date', re: word('tonight'), apply: (m, r) => { r.dayOffset = 0; r.period ??= PERIODS.tonight; } },
  { slot: 'date', re: word('today|আজ(?:কে)?'), apply: (m, r) => { r.dayOffset = 0; } },
  { slot: 'date', re: word('tomorrow|tomorow|tmrw|tmr|আগামীকাল|কাল(?:কে)?'), apply: (m, r) => { r.dayOffset = 1; } },
  { slot: 'date', re: word(`(?:in|within|after)\\s+(${NUM})\\s+(min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?)`), apply: (m, r) => {
    const n = amount(m[1].toLowerCase());
    const unit = m[2].toLowerCase();
    if (/^(min|hour|hr)/.test(unit)) r.minutesFromNow = n * (unit.startsWith('min') ? 1 : 60);
    else if (unit.startsWith('day')) r.dayOffset = n;
    else if (unit.startsWith('week')) r.dayOffset = n * 7;
    else r.monthOffset = n;
  } },
  { slot: 'date', re: word('next\\s+week|আগামী\\s*সপ্তাহে'), apply: (m, r) => { r.weekday = 1; r.nextWeek = true; } },
  { slot: 'date', re: word('next\\s+month|আগামী\\s*মাসে'), apply: (m, r) => { r.monthOffset = 1; r.firstOfMonth = true; } },
  { slot: 'date', re: word('(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?month|মাসের\\s*শেষে'), apply: (m, r) => { r.endOfMonth = true; } },

  // Calendar dates
  { slot: 'date', re: word('(\\d{4})-(\\d{1,2})-(\\d{1,2})'), apply: (m, r) => { r.ymd = [Number(m[1]), Number(m[2]) - 1, Number(m[3])]; } },
  { slot: 'date', re: word(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON})\\.?(?:,?\\s+(\\d{4}))?`), apply: (m, r) => { r.ymd = [m[3] ? Number(m[3]) : null, MONTHS[m[2].toLowerCase()], Number(m[1])]; } },
  { slot: 'date', re: word(`(${MON})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`), apply: (m, r) => { r.ymd = [m[3] ? Number(m[3]) : null, MONTHS[m[1].toLowerCase()], Number(m[2])]; } },
  { slot: 'date', re: word('(\\d{1,2})[/.](\\d{1,2})(?:[/.](\\d{2}|\\d{4}))?(?!\\s*(?:am|pm|a\\.m|p\\.m))'), apply: (m, r, ctx) => {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const monthFirst = b > 12 || (a <= 12 && /^en-US$/i.test(ctx.locale));
    const [month, day] = monthFirst ? [a, b] : [b, a];
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    r.ymd = [m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null, month - 1, day];
  } },
  { slot: 'date', re: word('(?:(?:on|by)\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)'), apply: (m, r) => { r.dayOfMonth = Number(m[1]); } },

  // Weekdays: "friday", "this fri", "next friday", "শুক্রবার", "আগামী শুক্রবার"
  { slot: 'date', re: word(`(?:(this|next|coming)\\s+)?(${WD})`), apply: (m, r) => { r.weekday = WEEKDAYS[m[2].toLowerCase()]; r.weekdayNext = (m[1] || '').toLowerCase() === 'next'; } },
  { slot: 'date', re: word(`(?:(আগামী|এই)\\s*)?(${BN_WD})`), apply: (m, r) => { r.weekday = BN_WEEKDAYS[m[2]]; r.weekdayNext = m[1] === 'আগামী'; } },

  // Clock times
  { slot: 'time', re: word(`(?:(${BN_PERIOD})(?:ের|ে|য়)?\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*(?:টা|টায়|টার|টার\\s*মধ্যে)`), apply: (m, r) => {
    let hour = Number(m[2]);
    const minute = Number(m[3] || 0);
    if (m[1] && m[1] !== 'সকাল' && hour < 12) hour += 12;
    if (!m[1] && hour >= 1 && hour <= 7) hour += 12; // "৫টা" on its own is almost always 5 in the afternoon
    const time = to24(hour, minute);
    if (!time) return false;
    r.time = time;
  } },
  { slot: 'time', re: word('(?:(?:at|by|@)\\s*)?(\\d{1,2})[:.](\\d{2})\\s*(am|pm|a\\.m\\.?|p\\.m\\.?)?'), apply: (m, r) => {
    const time = to24(Number(m[1]), Number(m[2]), m[3]);
    if (!time) return false;
    r.time = time;
  } },
  { slot: 'time', re: word('(?:(?:at|by|@)\\s*)?(\\d{1,2})\\s*(am|pm|a\\.m\\.?|p\\.m\\.?)'), apply: (m, r) => {
    const time = to24(Number(m[1]), 0, m[2]);
    if (!time) return false;
    r.time = time;
  } },
  { slot: 'time', re: word('(?:at|@)\\s*(\\d{1,2})'), apply: (m, r) => {
    const hour = Number(m[1]);
    if (hour > 23) return false;
    r.time = [hour >= 1 && hour <= 7 ? hour + 12 : hour, 0]; // "at 5" means 5 pm
  } },
  { slot: 'period', re: word(`(?:in\\s+the\\s+|this\\s+|at\\s+)?(${alt(PERIODS)})`), apply: (m, r) => { r.period = PERIODS[m[1].toLowerCase()]; } },
  { slot: 'period', re: word(`(${BN_PERIOD})(?:ের|ে|য়|বেলা)?`), apply: (m, r) => { r.period = BN_PERIODS[m[1]]; } },
];

const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

function resolve(r, now) {
  if (r.minutesFromNow != null) return { due: new Date(now.getTime() + r.minutesFromNow * 60000), hasTime: true };
  const today = startOfDay(now);
  let day = null;
  if (r.dayOffset != null) day = addDays(today, r.dayOffset);
  else if (r.endOfMonth) day = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  else if (r.monthOffset != null) {
    const lastDay = new Date(today.getFullYear(), today.getMonth() + r.monthOffset + 1, 0).getDate();
    day = new Date(today.getFullYear(), today.getMonth() + r.monthOffset, r.firstOfMonth ? 1 : Math.min(today.getDate(), lastDay));
  }
  else if (r.ymd) {
    const [year, month, date] = r.ymd;
    day = new Date(year ?? today.getFullYear(), month, date);
    if (day.getMonth() !== month) return null; // 31 February and the like
    if (year == null && day < today) day = new Date(today.getFullYear() + 1, month, date);
  } else if (r.dayOfMonth) {
    day = new Date(today.getFullYear(), today.getMonth(), r.dayOfMonth);
    if (day < today || day.getDate() !== r.dayOfMonth) day = new Date(today.getFullYear(), today.getMonth() + 1, r.dayOfMonth);
  } else if (r.weekday != null) {
    let ahead = (r.weekday - today.getDay() + 7) % 7;
    if (ahead === 0 && (r.nextWeek || r.weekdayNext)) ahead = 7;
    day = addDays(today, ahead);
  }

  const time = r.time || r.period;
  if (!day && !time && r.repeat === 'none') return null;
  if (!day) day = today;
  const due = new Date(day);
  if (time) due.setHours(time[0], time[1], 0, 0);
  else due.setHours(23, 59, 0, 0);
  // A time with no day that has already passed means the next one: "8am" said at 9pm is tomorrow.
  const noDay = r.dayOffset == null && r.monthOffset == null && !r.endOfMonth && !r.ymd && !r.dayOfMonth && r.weekday == null;
  if (due <= now && noDay) due.setDate(due.getDate() + 1);
  // "monday 9am" said on a Monday evening means next Monday.
  if (due <= now && r.weekday != null && !r.weekdayNext && !r.nextWeek) due.setDate(due.getDate() + 7);
  return { due, hasTime: Boolean(time) };
}

/**
 * Reads the date, time and repeat from `text`.
 * Returns { due: Date | null, hasTime, repeat: 'none' | 'daily' | 'weekly' | 'monthly', spans: [start, end][] }.
 */
export function parseWhen(text, now = new Date(), { locale = (typeof navigator !== 'undefined' && navigator.language) || 'en-GB' } = {}) {
  const work = toAsciiDigits(text).toLowerCase();
  const found = { repeat: 'none' };
  const filled = new Set();
  const spans = [];
  const taken = (start, end) => spans.some(([a, b]) => start < b && end > a);
  for (const rule of RULES) {
    if (filled.has(rule.slot) || (rule.slot === 'period' && filled.has('time'))) continue;
    rule.re.lastIndex = 0;
    for (const match of work.matchAll(rule.re)) {
      const start = match.index;
      const end = start + match[0].length;
      if (taken(start, end)) continue;
      if (rule.apply(match, found, { locale }) === false) continue;
      filled.add(rule.slot);
      spans.push([start, end]);
      break;
    }
  }
  const resolved = resolve(found, now);
  return { due: resolved?.due ?? null, hasTime: resolved?.hasTime ?? false, repeat: found.repeat, spans: spans.sort((a, b) => a[0] - b[0]) };
}
