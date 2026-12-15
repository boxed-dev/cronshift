// systemd OnCalendar= calendar events (systemd.time(7)):
//   [WEEKDAYS] [[YEAR-]MONTH-DAY] [HOUR:MINUTE[:SECOND]] [TIME ZONE]
// Weekday and date are ANDed. Days can count from the month end with "~".

import { ScheduleError, FIELDS } from './fields.js';
import { calendar, normalise } from './model.js';
import { isValidTimeZone } from './tz.js';

export const SHORTHANDS = {
  minutely: '*-*-* *:*:00',
  hourly: '*-*-* *:00:00',
  daily: '*-*-* 00:00:00',
  monthly: '*-*-01 00:00:00',
  weekly: 'Mon *-*-* 00:00:00',
  yearly: '*-01-01 00:00:00',
  annually: '*-01-01 00:00:00',
  quarterly: '*-01,04,07,10-01 00:00:00',
  semiannually: '*-01,07-01 00:00:00',
};

const WEEKDAYS = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};

function parseWeekdays(token) {
  const out = new Set();
  for (const item of token.split(',')) {
    const r = item.split('..');
    if (r.length === 1) {
      const v = WEEKDAYS[item.toLowerCase()];
      if (v === undefined) throw new ScheduleError(`Weekday "${item}" isn't recognised (use Mon, Tue, … or Monday, …).`);
      out.add(v);
    } else if (r.length === 2) {
      const a = WEEKDAYS[r[0].toLowerCase()];
      const b = WEEKDAYS[r[1].toLowerCase()];
      if (a === undefined || b === undefined) throw new ScheduleError(`Weekday range "${item}" isn't recognised.`);
      // systemd ranges go Monday-first: Mon..Sun is the whole week.
      const ma = (a + 6) % 7;
      const mb = (b + 6) % 7;
      if (ma > mb) throw new ScheduleError(`Weekday range "${item}" runs backwards (weeks start on Monday in systemd). Split it with a comma.`);
      for (let v = ma; v <= mb; v++) out.add((v + 1) % 7);
    } else {
      throw new ScheduleError(`Weekday item "${item}" isn't valid.`);
    }
  }
  return [...out].sort((x, y) => x - y);
}

function num(text, spec) {
  if (!/^\d+$/.test(text)) throw new ScheduleError(`${spec.label}: "${text}" isn't a number.`);
  const n = Number(text);
  if (n < spec.min || n > spec.max) throw new ScheduleError(`${spec.label}: ${n} is out of range (${spec.min}–${spec.max}).`);
  return n;
}

/** One systemd component: "*", "5", "1,15", "8..17", "0/15", "8..17/2". */
function parseComponent(text, field) {
  const spec = FIELDS[field];
  if (text === '') throw new ScheduleError(`${spec.label}: empty value.`);
  const out = new Set();
  for (const item of text.split(',')) {
    let [rangePart, stepPart, extra] = item.split('/');
    if (extra !== undefined) throw new ScheduleError(`${spec.label}: "${item}" has more than one "/".`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) === 0) {
        throw new ScheduleError(`${spec.label}: repetition "/${stepPart}" must be a positive whole number.`);
      }
      step = Number(stepPart);
    }
    let lo;
    let hi;
    if (rangePart === '*') {
      lo = spec.min;
      hi = spec.max;
    } else if (rangePart.includes('..')) {
      const [a, b] = rangePart.split('..');
      lo = num(a, spec);
      hi = num(b, spec);
      if (lo > hi) throw new ScheduleError(`${spec.label}: range "${rangePart}" runs backwards.`);
    } else {
      lo = num(rangePart, spec);
      hi = stepPart !== undefined ? spec.max : lo;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

function parseDate(token) {
  const m = token.match(/^(?:([^-~]+)-)?([^-~]+)([-~])([^-~]+)$/);
  if (!m) throw new ScheduleError(`Date "${token}" isn't valid. Use YYYY-MM-DD, e.g. *-*-01 or 2027-01-*.`);
  const [, y = '*', mo, sep, d] = m;
  const years = y === '*' ? null : parseComponent(y, 'year');
  const months = parseComponent(mo, 'month');
  let dom;
  if (sep === '-') {
    dom = { days: parseComponent(d, 'dom'), special: null };
  } else {
    let mm = d.match(/^(\d+)$/);
    if (mm) {
      const n = num(mm[1], { label: 'Day (from month end)', min: 1, max: 31 });
      dom = { days: [], special: { type: 'last', offset: n - 1 } };
    } else if ((mm = d.match(/^(\d+)(?:\/1|\.\.0*1)$/))) {
      const n = num(mm[1], { label: 'Day (from month end)', min: 1, max: 31 });
      dom = { days: [], special: { type: 'lastDays', count: n } };
    } else {
      throw new ScheduleError(`"~${d}" isn't supported. CronShift handles "~N" (N-th last day) and "~N/1" (last N days).`);
    }
  }
  return { years, months, dom };
}

function parseTime(token) {
  const parts = token.split(':');
  if (parts.length < 2 || parts.length > 3) throw new ScheduleError(`Time "${token}" isn't valid. Use HH:MM or HH:MM:SS.`);
  let sec = parts[2] ?? '00';
  const frac = sec.match(/^(.*)\.(\d+)$/);
  if (frac) {
    if (/[1-9]/.test(frac[2])) throw new ScheduleError('Fractional seconds aren\'t supported by CronShift.');
    sec = frac[1];
  }
  return {
    hours: parseComponent(parts[0], 'hour'),
    minutes: parseComponent(parts[1], 'minute'),
    seconds: parseComponent(sec, 'second'),
  };
}

export function parseSystemd(input) {
  let text = input.trim().replace(/\s+/g, ' ');
  text = text.replace(/^OnCalendar\s*=\s*/i, '');
  if (text === '') throw new ScheduleError('Enter an OnCalendar expression, e.g. "Mon..Fri *-*-* 09:00:00".');
  const warnings = [];
  let tokens = text.split(' ');

  // Trailing time zone ("UTC", "Europe/Berlin").
  let tz;
  const last = tokens[tokens.length - 1];
  if (tokens.length > 1 && !last.includes(':') && /^[A-Za-z]/.test(last)) {
    const isWeekday = last.split(/,|\.\./).every((w) => WEEKDAYS[w.toLowerCase()] !== undefined);
    if (!isWeekday && isValidTimeZone(last)) {
      tz = last;
      tokens = tokens.slice(0, -1);
    }
  }

  const short = tokens.length === 1 ? SHORTHANDS[tokens[0].toLowerCase()] : undefined;
  if (short) tokens = short.split(' ');

  let weekdays = null;
  let date = null;
  let time = null;
  for (const tok of tokens) {
    if (tok.includes(':')) {
      if (time) throw new ScheduleError('Two time parts found; use one HH:MM:SS.');
      time = parseTime(tok);
    } else if (/^[A-Za-z]/.test(tok) && !tok.includes('-') && !tok.includes('~')) {
      if (weekdays || date || time) {
        if (isValidTimeZone(tok)) throw new ScheduleError(`Put the time zone "${tok}" at the very end.`);
        throw new ScheduleError(`Didn't understand "${tok}". Weekdays come first: "Mon..Fri *-*-* 09:00".`);
      }
      weekdays = parseWeekdays(tok);
    } else if (/[-~]/.test(tok)) {
      if (date) throw new ScheduleError('Two date parts found; use one YYYY-MM-DD.');
      if (time) throw new ScheduleError('The date must come before the time.');
      date = parseDate(tok);
    } else {
      throw new ScheduleError(`Didn't understand "${tok}". Expected weekdays, a date like *-*-01, or a time like 09:00.`);
    }
  }
  if (!weekdays && !date && !time) throw new ScheduleError('Nothing to schedule.');
  date = date || { years: null, months: FIELDS_MONTHS, dom: { days: DOMS, special: null } };
  time = time || { hours: [0], minutes: [0], seconds: [0] };

  const model = normalise(
    calendar({
      seconds: time.seconds,
      minutes: time.minutes,
      hours: time.hours,
      dom: date.dom,
      months: date.months,
      dow: { days: weekdays || [0, 1, 2, 3, 4, 5, 6], special: null },
      years: date.years,
      dayMode: 'and',
    })
  );
  return { model, warnings, tz };
}

const FIELDS_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const DOMS = Array.from({ length: 31 }, (_, i) => i + 1);
