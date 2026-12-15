// The canonical schedule model every parser produces and every generator reads.
//
// {
//   kind: 'calendar',
//   seconds, minutes, hours, months: sorted number[]
//   dom: { days: number[1..31], special: null | {type:'last', offset} | {type:'lastWeekday'}
//          | {type:'nearestWeekday', day} | {type:'lastDays', count} }
//   dow: { days: number[0..6] (0 = Sunday), special: null | {type:'nth', day, n} | {type:'last', day} }
//   years: null | number[]
//   dayMode: 'or' | 'and'   how day-of-month and day-of-week combine when BOTH are restricted
// }
// Other kinds: { kind: 'rate', value, unit: 'minute'|'hour'|'day' } and { kind: 'reboot' }.

import { ALL, range } from './fields.js';

export function calendar(parts = {}) {
  return {
    kind: 'calendar',
    seconds: parts.seconds ?? [0],
    minutes: parts.minutes ?? ALL.minute,
    hours: parts.hours ?? ALL.hour,
    dom: parts.dom ?? { days: ALL.dom, special: null },
    months: parts.months ?? ALL.month,
    dow: parts.dow ?? { days: ALL.dow, special: null },
    years: parts.years ?? null,
    dayMode: parts.dayMode ?? 'and',
  };
}

export const domRestricted = (m) => m.dom.special !== null || m.dom.days.length < 31;
export const dowRestricted = (m) => m.dow.special !== null || m.dow.days.length < 7;
export const monthsRestricted = (m) => m.months.length < 12;

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function weekday(y, m, d) {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function domMatches(dom, y, m, d) {
  const sp = dom.special;
  if (!sp) return dom.days.includes(d);
  const dim = daysInMonth(y, m);
  switch (sp.type) {
    case 'last':
      return d === dim - sp.offset;
    case 'lastDays':
      return d > dim - sp.count;
    case 'lastWeekday': {
      let t = dim;
      const w = weekday(y, m, dim);
      if (w === 6) t = dim - 1;
      else if (w === 0) t = dim - 2;
      return d === t;
    }
    case 'nearestWeekday': {
      if (sp.day > dim) return false;
      let t = sp.day;
      const w = weekday(y, m, sp.day);
      if (w === 6) t = sp.day === 1 ? 3 : sp.day - 1;
      else if (w === 0) t = sp.day === dim ? sp.day - 2 : sp.day + 1;
      return d === t;
    }
    default:
      throw new Error(`unknown dom special ${sp.type}`);
  }
}

export function dowMatches(dow, y, m, d) {
  const w = weekday(y, m, d);
  const sp = dow.special;
  if (!sp) return dow.days.includes(w);
  if (w !== sp.day) return false;
  if (sp.type === 'nth') return Math.ceil(d / 7) === sp.n;
  if (sp.type === 'last') return d + 7 > daysInMonth(y, m);
  throw new Error(`unknown dow special ${sp.type}`);
}

export function dayMatches(model, y, m, d) {
  if (!model.months.includes(m)) return false;
  if (model.years && !model.years.includes(y)) return false;
  const dr = domRestricted(model);
  const wr = dowRestricted(model);
  if (dr && wr && model.dayMode === 'or') {
    return domMatches(model.dom, y, m, d) || dowMatches(model.dow, y, m, d);
  }
  return (!dr || domMatches(model.dom, y, m, d)) && (!wr || dowMatches(model.dow, y, m, d));
}

/** Every calendar day of every year (no day, month or year restriction). */
export function everyDay(model) {
  return !domRestricted(model) && !dowRestricted(model) && model.months.length === 12 && !model.years;
}

/** Interval in seconds for a rate model. */
export function rateSeconds(model) {
  const mult = { minute: 60, hour: 3600, day: 86400 }[model.unit];
  return model.value * mult;
}

/** Clock-aligned calendar equivalent of a rate (same frequency, different phase), or null. */
export function alignedRate(model) {
  const { value: n, unit } = model;
  if (unit === 'minute') {
    if (n < 60 && 60 % n === 0) return calendar({ minutes: range(0, 59, n) });
    if (n % 60 === 0 && 24 % (n / 60) === 0) return calendar({ minutes: [0], hours: range(0, 23, n / 60) });
    if (n === 1440) return calendar({ minutes: [0], hours: [0] });
    return null;
  }
  if (unit === 'hour') {
    if (n < 24 && 24 % n === 0) return calendar({ minutes: [0], hours: range(0, 23, n) });
    if (n === 24) return calendar({ minutes: [0], hours: [0] });
    return null;
  }
  if (unit === 'day' && n === 1) return calendar({ minutes: [0], hours: [0] });
  return null;
}

/** Normalise after parsing: cron's OR rule with one full field means "every day". */
export function normalise(model) {
  if (model.kind !== 'calendar') return model;
  const dr = domRestricted(model);
  const wr = dowRestricted(model);
  if (!dr || !wr) model.dayMode = 'and';
  return model;
}
