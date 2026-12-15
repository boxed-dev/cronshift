// Plain-English description of a schedule model.

import { DOW_LONG, MONTH_LONG, ordinal, joinList, pad2 } from './fields.js';
import { domRestricted, dowRestricted } from './model.js';

const NTH = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

function arith(values) {
  if (values.length < 2) return 0;
  const s = values[1] - values[0];
  for (let i = 2; i < values.length; i++) if (values[i] - values[i - 1] !== s) return 0;
  return s;
}

function contiguous(values) {
  return values.length > 1 && values[values.length - 1] - values[0] === values.length - 1;
}

/** "1, 2, 3, 7" → "1–3 and 7" */
function compactNumbers(values, fmt = String) {
  const parts = [];
  let i = 0;
  while (i < values.length) {
    let j = i;
    while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
    if (j - i >= 2) parts.push(`${fmt(values[i])}–${fmt(values[j])}`);
    else for (let k = i; k <= j; k++) parts.push(fmt(values[k]));
    i = j + 1;
  }
  return joinList(parts);
}

const hm = (h, m) => `${pad2(h)}:${pad2(m)}`;
const hms = (h, m, s) => `${pad2(h)}:${pad2(m)}:${pad2(s)}`;

function secondsPhrase(S) {
  if (S.length === 60) return 'every second';
  const step = arith(S);
  if (step > 1 && S[S.length - 1] + step > 59) {
    return S[0] === 0 ? `every ${step} seconds` : `every ${step} seconds starting at second ${S[0]}`;
  }
  return `at second${S.length > 1 ? 's' : ''} ${compactNumbers(S)}`;
}

function hoursWindow(H, lastMinute) {
  if (contiguous(H)) return `from ${hm(H[0], 0)} through ${hm(H[H.length - 1], lastMinute)}`;
  if (H.length === 1) return `from ${hm(H[0], 0)} through ${hm(H[0], lastMinute)}`;
  return `during the ${compactNumbers(H, (h) => hm(h, 0))} hours`;
}

export function timePhrase(m) {
  const S = m.seconds;
  const M = m.minutes;
  const H = m.hours;
  const allM = M.length === 60;
  const allH = H.length === 24;
  const singleSec = S.length === 1;
  const sec = S[0];
  const mStep = arith(M);
  const mPeriodic = mStep > 1 && M[M.length - 1] + mStep > 59;

  if (!singleSec) {
    const sp = secondsPhrase(S);
    if (allM && allH) return sp;
    if (M.length === 1 && H.length === 1) return `${sp} during the minute ${hm(H[0], M[0])}`;
    if (allM) return `${sp}, ${hoursWindow(H, 59)}`;
    return `${sp}, in the minutes matching (${minuteHourPhrase(m, 0)})`;
  }
  const base = minuteHourPhrase(m, sec);
  if (sec !== 0 && !(M.length * H.length <= 6 && !(allM || mPeriodic))) return `${base}, at second ${sec}`;
  return base;
}

function minuteHourPhrase(m, sec) {
  const M = m.minutes;
  const H = m.hours;
  const allM = M.length === 60;
  const allH = H.length === 24;
  const mStep = arith(M);
  const mPeriodic = mStep > 1 && M[M.length - 1] + mStep > 59;
  const hStep = arith(H);
  const hPeriodic = hStep > 1 && H[H.length - 1] + hStep > 23;
  const t = (h, mi) => (sec ? hms(h, mi, sec) : hm(h, mi));

  if (allM && allH) return 'every minute';
  if (allM) return `every minute ${hoursWindow(H, 59)}`;
  if (mPeriodic && M[0] < mStep) {
    const every = M[0] === 0 ? `every ${mStep} minutes` : `every ${mStep} minutes, starting at minute ${M[0]}`;
    if (allH) return every;
    if (contiguous(H) || H.length === 1) {
      return `${every} from ${t(H[0], M[0])} through ${t(H[H.length - 1], M[M.length - 1])}`;
    }
    return `${every} during the ${compactNumbers(H, (h) => hm(h, 0))} hours`;
  }
  if (M.length * H.length <= 6) {
    const times = [];
    for (const h of H) for (const mi of M) times.push(t(h, mi));
    return `at ${joinList(times)}`;
  }
  if (M.length === 1) {
    const at = M[0] === 0 ? 'on the hour' : `at minute ${M[0]}`;
    if (allH) return M[0] === 0 ? 'every hour, on the hour' : `every hour at minute ${M[0]} (${'xx:' + pad2(M[0])})`;
    if (hPeriodic && H[0] < hStep) {
      return `every ${hStep} hours ${at}, starting at ${t(H[0], M[0])}`;
    }
    if (contiguous(H)) return `every hour ${at} from ${t(H[0], M[0])} through ${t(H[H.length - 1], M[0])}`;
    return `${at} past the ${compactNumbers(H, (h) => hm(h, 0))} hours`;
  }
  const mins = `at minutes ${compactNumbers(M)}`;
  if (allH) return `${mins} past every hour`;
  if (contiguous(H)) return `${mins} past each hour from ${hm(H[0], 0)} through ${hm(H[H.length - 1], 59)}`;
  return `${mins} past the ${compactNumbers(H, (h) => hm(h, 0))} hours`;
}

function domPhrase(dom) {
  const sp = dom.special;
  if (sp) {
    if (sp.type === 'last') return sp.offset === 0 ? 'on the last day of the month' : `${sp.offset} day${sp.offset > 1 ? 's' : ''} before the last day of the month`;
    if (sp.type === 'lastWeekday') return 'on the last weekday (Mon–Fri) of the month';
    if (sp.type === 'nearestWeekday') return `on the weekday (Mon–Fri) nearest the ${ordinal(sp.day)} of the month`;
    if (sp.type === 'lastDays') return `on the last ${sp.count} days of the month`;
  }
  const D = dom.days;
  const step = arith(D);
  if (step > 1 && D[D.length - 1] + step > 31 && D.length >= 3) {
    return `on every ${ordinal(step)} day of the month (${D.slice(0, 3).join(', ')}, …)`;
  }
  if (contiguous(D) && D.length >= 3) return `on days ${D[0]}–${D[D.length - 1]} of the month`;
  return `on the ${joinList(D.map(ordinal))} of the month`;
}

function dowPhrase(dow) {
  const sp = dow.special;
  if (sp) {
    if (sp.type === 'nth') return `on the ${NTH[sp.n]} ${DOW_LONG[sp.day]} of the month`;
    if (sp.type === 'last') return `on the last ${DOW_LONG[sp.day]} of the month`;
  }
  const D = dow.days;
  const key = D.join(',');
  if (key === '1,2,3,4,5') return 'on weekdays (Monday to Friday)';
  if (key === '0,6') return 'on weekends (Saturday and Sunday)';
  if (D.length === 1) return `on ${DOW_LONG[D[0]]}s`;
  // Present Monday-first so "Mon–Fri"-like spans read naturally.
  const mon = D.map((d) => (d + 6) % 7).sort((a, b) => a - b);
  const names = (i) => DOW_LONG[(i + 1) % 7];
  if (contiguous(mon) && mon.length >= 3) return `on ${names(mon[0])} through ${names(mon[mon.length - 1])}`;
  return `on ${joinList(mon.map(names))}`;
}

export function dayPhrase(m) {
  const dr = domRestricted(m);
  const wr = dowRestricted(m);
  if (!dr && !wr) return 'every day';
  if (dr && !wr) return domPhrase(m.dom);
  if (!dr && wr) return dowPhrase(m.dow);
  if (m.dayMode === 'or') {
    return `${domPhrase(m.dom)}, and also ${dowPhrase(m.dow)} (either one is enough)`;
  }
  // AND (systemd, or Vixie's "*/n" quirk). Recognise the common "n-th weekday" shapes.
  const D = m.dom.days;
  if (!m.dow.special && m.dow.days.length === 1) {
    const name = DOW_LONG[m.dow.days[0]];
    if (!m.dom.special && D.length === 7 && D[6] - D[0] === 6 && (D[0] - 1) % 7 === 0) {
      return `on the ${NTH[(D[0] - 1) / 7 + 1]} ${name} of the month`;
    }
    if (m.dom.special?.type === 'lastDays' && m.dom.special.count === 7) return `on the last ${name} of the month`;
  }
  return `${dowPhrase(m.dow)} that fall ${domPhrase(m.dom)}`;
}

function monthPhrase(months) {
  if (months.length === 12) return '';
  if (contiguous(months) && months.length >= 3) {
    return `from ${MONTH_LONG[months[0] - 1]} through ${MONTH_LONG[months[months.length - 1] - 1]}`;
  }
  return `in ${joinList(months.map((x) => MONTH_LONG[x - 1]))}`;
}

function yearPhrase(years) {
  if (!years) return '';
  if (contiguous(years) && years.length >= 3) return `in the years ${years[0]}–${years[years.length - 1]}`;
  return `in ${joinList(years.map(String))}`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function describe(model) {
  if (model.kind === 'reboot') return 'Once, when the cron daemon starts (usually at boot). This is not a calendar schedule.';
  if (model.kind === 'rate') {
    const u = model.value === 1 ? model.unit : `${model.unit}s`;
    return `Every ${model.value === 1 ? '' : model.value + ' '}${u}, counted from when the rule is created (not aligned to the clock).`.replace('Every  ', 'Every ');
  }
  const parts = [timePhrase(model), dayPhrase(model), monthPhrase(model.months), yearPhrase(model.years)].filter(Boolean);
  return cap(parts.join(', ')) + '.';
}
