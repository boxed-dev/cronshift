// Quartz (sec min hour dom month dow [year]) and AWS EventBridge
// (cron(min hour dom month dow year) and rate(n unit)).

import { ScheduleError, FIELDS, MONTH_NAMES, DOW_NAMES, parseList, parseValue } from './fields.js';
import { calendar, normalise } from './model.js';

const MONTH_MAP = Object.fromEntries(MONTH_NAMES.map((n, i) => [n, i + 1]));
// Quartz numbers days of week 1-7 with 1 = Sunday.
const QDOW_MAP = Object.fromEntries(DOW_NAMES.map((n, i) => [n, i + 1]));

const SPECS = {
  second: { ...FIELDS.second, startStep: true },
  minute: { ...FIELDS.minute, startStep: true },
  hour: { ...FIELDS.hour, startStep: true },
  dom: { ...FIELDS.dom, startStep: true },
  month: { ...FIELDS.month, names: MONTH_MAP, startStep: true, minName: 'JAN', maxName: 'DEC' },
  dow: {
    ...FIELDS.dow, min: 1, max: 7, names: QDOW_MAP, startStep: true,
    toInternal: (v) => v - 1, minName: 'SUN', maxName: 'SAT',
  },
  year: { ...FIELDS.year, startStep: true },
};

function parseDom(text, label) {
  if (text === '?') return { question: true, value: { days: FIELDS_ALL_DOM(), special: null } };
  const up = text.toUpperCase();
  if (/[LW]/.test(up)) {
    if (up.includes(',') || up.includes('/')) {
      throw new ScheduleError(`${label}: "${text}" — L and W can't be combined with lists or steps.`);
    }
    if (up === 'L') return { value: { days: [], special: { type: 'last', offset: 0 } } };
    if (up === 'LW') return { value: { days: [], special: { type: 'lastWeekday' } } };
    let m = up.match(/^L-(\d+)$/);
    if (m) {
      const offset = Number(m[1]);
      if (offset < 1 || offset > 30) throw new ScheduleError(`${label}: offset in "${text}" must be 1–30.`);
      return { value: { days: [], special: { type: 'last', offset } } };
    }
    m = up.match(/^(\d+)W$/);
    if (m) {
      const day = Number(m[1]);
      if (day < 1 || day > 31) throw new ScheduleError(`${label}: day in "${text}" must be 1–31.`);
      return { value: { days: [], special: { type: 'nearestWeekday', day } } };
    }
    throw new ScheduleError(`${label}: "${text}" isn't valid. Use L, L-3, LW or 15W.`);
  }
  return { value: { days: parseList(text, { ...SPECS.dom, label }), special: null } };
}

function FIELDS_ALL_DOM() {
  return Array.from({ length: 31 }, (_, i) => i + 1);
}

function parseDow(text, label) {
  if (text === '?') return { question: true, value: { days: [0, 1, 2, 3, 4, 5, 6], special: null } };
  const up = text.toUpperCase();
  const spec = { ...SPECS.dow, label };
  if (up === 'L') return { value: { days: [6], special: null } };
  let m = up.match(/^([0-9]+|[A-Z]{3})L$/);
  if (m) return { value: { days: [], special: { type: 'last', day: parseValue(m[1], spec) - 1 } } };
  m = up.match(/^([0-9]+|[A-Z]{3})#(\d+)$/);
  if (m) {
    const n = Number(m[2]);
    if (n < 1 || n > 5) throw new ScheduleError(`${label}: "#${m[2]}" must be #1–#5.`);
    return { value: { days: [], special: { type: 'nth', day: parseValue(m[1], spec) - 1, n } } };
  }
  if (/[L#]/.test(up)) {
    throw new ScheduleError(`${label}: "${text}" — L and # must be used alone, e.g. 6L (last Friday) or 2#1 (first Monday).`);
  }
  return { value: { days: parseList(text, spec), special: null } };
}

function buildModel(raw, { hasSeconds, flavour }) {
  const warnings = [];
  const label = (k) => `${FIELDS[k].label} field`;
  const seconds = hasSeconds ? parseList(raw.second, SPECS.second) : [0];
  for (const k of ['second', 'minute', 'hour', 'month', 'year']) {
    if (raw[k] === '?') throw new ScheduleError(`${label(k)}: "?" is only allowed in day-of-month or day-of-week.`);
  }
  const minutes = parseList(raw.minute, SPECS.minute);
  const hours = parseList(raw.hour, SPECS.hour);
  const months = parseList(raw.month, SPECS.month);
  const dom = parseDom(raw.dom, label('dom'));
  const dow = parseDow(raw.dow, label('dow'));
  if (dom.question && dow.question) {
    throw new ScheduleError(`Only one of day-of-month and day-of-week can be "?". Use "*" in the other.`);
  }
  if (!dom.question && !dow.question) {
    throw new ScheduleError(
      `${flavour} needs "?" in either day-of-month or day-of-week (it can't combine both). ` +
        `Put "?" in the one you don't use, e.g. ${flavour === 'EventBridge' ? 'cron(0 12 * * ? *)' : '0 0 12 * * ?'}.`
    );
  }
  let years = null;
  if (raw.year !== undefined && raw.year !== '*' && raw.year !== '') {
    years = parseList(raw.year, SPECS.year);
  }
  const model = normalise(
    calendar({ seconds, minutes, hours, months, dom: dom.value, dow: dow.value, years, dayMode: 'and' })
  );
  return { model, warnings };
}

/** Quartz: 6 or 7 fields, seconds first. */
export function parseQuartz(input) {
  const text = input.trim().replace(/\s+/g, ' ');
  if (text === '') throw new ScheduleError('Enter a Quartz expression, e.g. "0 0/5 * * * ?".');
  const t = text.split(' ');
  if (t.length < 6 || t.length > 7) {
    throw new ScheduleError(
      `Quartz needs 6 or 7 fields (second minute hour day-of-month month day-of-week [year]); found ${t.length}.`
    );
  }
  const raw = { second: t[0], minute: t[1], hour: t[2], dom: t[3], month: t[4], dow: t[5], year: t[6] };
  return buildModel(raw, { hasSeconds: true, flavour: 'Quartz' });
}

const RATE_RE = /^rate\(\s*(\d+)\s+([a-z]+)\s*\)$/i;

/** EventBridge: cron(min hour dom month dow year) or rate(n unit). Bare 6 fields accepted. */
export function parseEventBridge(input) {
  let text = input.trim().replace(/\s+/g, ' ');
  if (text === '') throw new ScheduleError('Enter an EventBridge expression, e.g. "cron(0 12 * * ? *)".');
  if (/^rate\s*\(/i.test(text)) {
    const m = text.match(RATE_RE);
    if (!m) throw new ScheduleError('rate() looks like rate(5 minutes): a whole number and minute(s), hour(s) or day(s).');
    const value = Number(m[1]);
    const unitRaw = m[2].toLowerCase();
    const unit = unitRaw.replace(/s$/, '');
    if (!['minute', 'hour', 'day'].includes(unit)) {
      throw new ScheduleError(`rate(): unit "${m[2]}" must be minute(s), hour(s) or day(s).`);
    }
    if (value < 1) throw new ScheduleError('rate(): the value must be at least 1.');
    const plural = unitRaw.endsWith('s');
    if (value === 1 && plural) throw new ScheduleError(`rate(): EventBridge requires the singular unit for 1, e.g. rate(1 ${unit}).`);
    if (value > 1 && !plural) throw new ScheduleError(`rate(): EventBridge requires the plural unit, e.g. rate(${value} ${unit}s).`);
    return { model: { kind: 'rate', value, unit }, warnings: [] };
  }
  const m = text.match(/^cron\((.*)\)$/i);
  if (m) text = m[1].trim();
  else if (/^cron\(/i.test(text)) throw new ScheduleError('Missing closing parenthesis in cron( … ).');
  const t = text.split(' ');
  if (t.length !== 6) {
    throw new ScheduleError(
      `EventBridge cron() needs exactly 6 fields (minute hour day-of-month month day-of-week year); found ${t.length}.`
    );
  }
  const raw = { minute: t[0], hour: t[1], dom: t[2], month: t[3], dow: t[4], year: t[5] };
  return buildModel(raw, { hasSeconds: false, flavour: 'EventBridge' });
}
