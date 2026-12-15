// Standard 5-field cron (Vixie / cronie / POSIX), as used by crontab,
// Kubernetes, GitHub Actions, Vercel and Cloudflare.

import { ScheduleError, FIELDS, MONTH_NAMES, DOW_NAMES, ALL, parseList } from './fields.js';
import { calendar, normalise, domRestricted, dowRestricted } from './model.js';
import { isValidTimeZone } from './tz.js';

const MONTH_MAP = Object.fromEntries(MONTH_NAMES.map((n, i) => [n, i + 1]));
const DOW_MAP = Object.fromEntries(DOW_NAMES.map((n, i) => [n, i]));

export const MACROS = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const SPECS = {
  minute: { ...FIELDS.minute },
  hour: { ...FIELDS.hour },
  dom: { ...FIELDS.dom },
  month: { ...FIELDS.month, names: MONTH_MAP, minName: 'JAN', maxName: 'DEC' },
  // cron accepts 0-7 for day-of-week; 7 is Sunday again.
  dow: { ...FIELDS.dow, max: 7, starMax: 6, names: DOW_MAP, toInternal: (v) => v % 7, minName: 'SUN', maxName: 'SAT' },
};

const ORDER = ['minute', 'hour', 'dom', 'month', 'dow'];

/**
 * Parse a 5-field cron expression.
 * Returns { model, warnings: string[], tz?: string, ignored?: string }.
 */
export function parseCron(input) {
  const warnings = [];
  let text = input.trim().replace(/\s+/g, ' ');
  let tz;
  const tzm = text.match(/^(CRON_TZ|TZ)=(\S+)\s+(.*)$/);
  if (tzm) {
    if (!isValidTimeZone(tzm[2])) throw new ScheduleError(`Unknown time zone "${tzm[2]}" in ${tzm[1]}=.`);
    tz = tzm[2];
    text = tzm[3];
  }
  if (text === '') throw new ScheduleError('Enter a cron expression, e.g. "*/5 * * * *".');

  if (text.startsWith('@')) {
    const [macro, ...rest] = text.split(' ');
    const key = macro.toLowerCase();
    if (key === '@reboot') {
      return { model: { kind: 'reboot' }, warnings, tz, ignored: rest.join(' ') || undefined };
    }
    if (!MACROS[key]) {
      throw new ScheduleError(
        `Unknown macro "${macro}". Supported: ${Object.keys(MACROS).join(', ')}, @reboot.`
      );
    }
    const r = parseCron(MACROS[key]);
    return { ...r, tz, ignored: rest.join(' ') || undefined };
  }

  const tokens = text.split(' ');
  if (tokens.length < 5) {
    throw new ScheduleError(
      `Standard cron needs 5 fields (minute hour day-of-month month day-of-week); found ${tokens.length}.`
    );
  }
  let ignored;
  if (tokens.length > 5) {
    if (/^[0-9*?/,\-LW#]+$/i.test(tokens[5])) {
      throw new ScheduleError(
        `Standard cron has 5 fields; found ${tokens.length}. With seconds first (or a year at the end) this is Quartz or EventBridge.`
      );
    }
    ignored = tokens.slice(5).join(' ');
  }
  const raw = Object.fromEntries(ORDER.map((k, i) => [k, tokens[i]]));

  for (const k of ['dom', 'dow']) {
    if (raw[k] === '?') {
      warnings.push(`"?" isn't standard cron (it's Quartz/EventBridge syntax). Read it as "*", like Kubernetes does.`);
      raw[k] = '*';
    }
  }
  const quartzOnly = { dom: /[LW#]/i, dow: /#|\dL$|^L$/i };
  for (const k of ['dom', 'dow']) {
    if (quartzOnly[k].test(raw[k])) {
      throw new ScheduleError(
        `${FIELDS[k].label} field: "${raw[k]}" uses L, W or #, which standard cron doesn't support. Those need Quartz (6–7 fields, seconds first) or EventBridge cron( … ).`
      );
    }
  }

  const values = {};
  for (const k of ORDER) values[k] = parseList(raw[k], SPECS[k]);

  // Vixie cron: a day field counts as unrestricted ("star") when it starts with "*",
  // even "*/2". Day-of-month and day-of-week are ORed only when neither is a star.
  const domStar = raw.dom.startsWith('*');
  const dowStar = raw.dow.startsWith('*');
  const dayMode = !domStar && !dowStar ? 'or' : 'and';

  let model = calendar({
    minutes: values.minute,
    hours: values.hour,
    dom: { days: values.dom, special: null },
    months: values.month,
    dow: { days: values.dow, special: null },
    dayMode,
  });

  if (dayMode === 'or' && (!domRestricted(model) || !dowRestricted(model))) {
    warnings.push(
      `Both day fields are set, so cron runs when EITHER matches. Because one of them covers every day, this runs every day.`
    );
    model.dom = { days: ALL.dom, special: null };
    model.dow = { days: ALL.dow, special: null };
  }
  if (domStar !== dowStar && domRestricted(model) && dowRestricted(model)) {
    const which = domStar ? raw.dom : raw.dow;
    warnings.push(
      `"${which}" starts with "*", so Vixie cron and cronie treat it as unrestricted and require BOTH day fields to match. ` +
        `Other implementations (e.g. Kubernetes) treat it as a restriction and run when EITHER matches. CronShift follows Vixie here; avoid this pattern if the job moves between systems.`
    );
  }
  if (dayMode === 'or' && domRestricted(model) && dowRestricted(model)) {
    warnings.push(
      'Both day-of-month and day-of-week are restricted, so cron runs on days matching EITHER one (not both).'
    );
  }
  model = normalise(model);
  return { model, warnings, tz, ignored };
}
