// Field definitions, list parsing shared by cron and Quartz, and compact
// field formatting for every output dialect. Pure functions, no DOM.

export class ScheduleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScheduleError';
  }
}

export const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const DOW_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
export const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const FIELDS = {
  second: { label: 'Seconds', min: 0, max: 59 },
  minute: { label: 'Minute', min: 0, max: 59 },
  hour: { label: 'Hour', min: 0, max: 23 },
  dom: { label: 'Day-of-month', min: 1, max: 31 },
  month: { label: 'Month', min: 1, max: 12 },
  dow: { label: 'Day-of-week', min: 0, max: 6 },
  year: { label: 'Year', min: 1970, max: 2099 },
};

export function range(a, b, step = 1) {
  const out = [];
  for (let v = a; v <= b; v += step) out.push(v);
  return out;
}

export const ALL = {
  second: range(0, 59),
  minute: range(0, 59),
  hour: range(0, 23),
  dom: range(1, 31),
  month: range(1, 12),
  dow: range(0, 6),
};

export function isFull(values, field) {
  const f = FIELDS[field];
  return values.length === f.max - f.min + 1;
}

/**
 * Parse a comma separated list of cron items into a sorted unique array.
 *
 * spec: {
 *   label, min, max            external numbering bounds (e.g. Quartz DOW 1-7)
 *   names?: {NAME: externalNumber}
 *   toInternal?: (ext) => internal value
 *   startStep: allow "5/15" (Quartz) meaning 5-max/15
 *   starMax?: upper bound used for "*" (defaults to max)
 * }
 */
export function parseList(text, spec) {
  if (text === '') throw new ScheduleError(`${spec.label} field is empty.`);
  const out = new Set();
  const toInternal = spec.toInternal || ((v) => v);
  for (const item of text.split(',')) {
    if (item === '') {
      throw new ScheduleError(`${spec.label} field: empty item in the list "${text}".`);
    }
    const slash = item.split('/');
    if (slash.length > 2) throw new ScheduleError(`${spec.label} field: "${item}" has more than one "/".`);
    const [rangePart, stepPart] = slash;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) {
        throw new ScheduleError(`${spec.label} field: step "${stepPart}" in "${item}" must be a whole number.`);
      }
      step = Number(stepPart);
      if (step === 0) throw new ScheduleError(`${spec.label} field: step can't be 0 (in "${item}").`);
    }
    let lo;
    let hi;
    if (rangePart === '*') {
      lo = spec.min;
      hi = spec.starMax ?? spec.max;
    } else if (rangePart.includes('-')) {
      const parts = rangePart.split('-');
      if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
        throw new ScheduleError(`${spec.label} field: "${rangePart}" is not a valid range (use start-end, e.g. 1-5).`);
      }
      lo = parseValue(parts[0], spec);
      hi = parseValue(parts[1], spec);
      if (lo > hi) {
        throw new ScheduleError(
          `${spec.label} field: range "${rangePart}" runs backwards. Ranges don't wrap around; split it, e.g. "${parts[0]}-${spec.maxName ?? spec.max},${spec.minName ?? spec.min}-${parts[1]}".`
        );
      }
    } else {
      lo = parseValue(rangePart, spec);
      hi = lo;
      if (stepPart !== undefined) {
        if (!spec.startStep) {
          throw new ScheduleError(
            `${spec.label} field: "${item}" isn't standard cron. Write "${rangePart}-${spec.max}/${stepPart}" for "from ${rangePart}, every ${stepPart}".`
          );
        }
        hi = spec.starMax ?? spec.max;
      }
    }
    for (let v = lo; v <= hi; v += step) out.add(toInternal(v));
  }
  return [...out].sort((a, b) => a - b);
}

export function parseValue(token, spec) {
  if (/^\d+$/.test(token)) {
    const n = Number(token);
    if (n < spec.min || n > spec.max) {
      throw new ScheduleError(`${spec.label} field: ${n} is out of range (${spec.min}–${spec.max}).`);
    }
    return n;
  }
  const upper = token.toUpperCase();
  if (spec.names && Object.prototype.hasOwnProperty.call(spec.names, upper)) return spec.names[upper];
  if (spec.names) {
    throw new ScheduleError(
      `${spec.label} field: "${token}" isn't a number or a name (${Object.keys(spec.names).slice(0, 3).join(', ')}, …).`
    );
  }
  throw new ScheduleError(`${spec.label} field: "${token}" isn't a valid number.`);
}

function isArithmetic(values) {
  if (values.length < 2) return 0;
  const step = values[1] - values[0];
  for (let i = 2; i < values.length; i++) if (values[i] - values[i - 1] !== step) return 0;
  return step;
}

/**
 * Format a sorted set of values as a compact field.
 * opts: {
 *   min, max,
 *   rangeSep: '-' | '..',
 *   step: 'cron' (`*\/s`, `a-b/s`), 'quartz' (`a/s`, `a-b/s`), 'systemd' (`a/s` only to the end), 'none'
 *   starStep: allow "*\/s" (cron) when the progression starts at min
 *   fmt: value -> string
 *   full: string for the full set (default '*')
 * }
 */
export function formatField(values, opts) {
  const { min, max } = opts;
  const fmt = opts.fmt || String;
  const sep = opts.rangeSep || '-';
  const style = opts.step || 'cron';
  if (values.length === max - min + 1) return opts.full ?? '*';
  const step = isArithmetic(values);
  if (step > 1 && style !== 'none') {
    const first = values[0];
    const last = values[values.length - 1];
    const reachesEnd = last + step > max;
    if (reachesEnd) {
      if (style === 'cron') {
        if (first === min && opts.starStep !== false) return `*/${step}`;
        if (values.length >= 3) return `${fmt(first)}-${fmt(max)}/${step}`;
      } else if (style === 'quartz' || style === 'systemd') {
        if (values.length >= 3 || first === min) return `${fmt(first)}/${step}`;
      }
    } else if (values.length >= 3 && (style === 'cron' || style === 'quartz')) {
      return `${fmt(first)}-${fmt(last)}/${step}`;
    }
  }
  // Runs of consecutive values.
  const parts = [];
  let i = 0;
  while (i < values.length) {
    let j = i;
    while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
    if (j - i >= 2) {
      parts.push(`${fmt(values[i])}${sep}${fmt(values[j])}`);
    } else {
      for (let k = i; k <= j; k++) parts.push(fmt(values[k]));
    }
    i = j + 1;
  }
  return parts.join(',');
}

export const pad2 = (n) => String(n).padStart(2, '0');

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function joinList(items, conj = 'and') {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} ${conj} ${items[items.length - 1]}`;
}
