// Time zone math on top of Intl.DateTimeFormat. No libraries.
// "Wall ms" = the local wall-clock time encoded as if it were UTC (Date.UTC of the local parts).

const formatters = new Map();

function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || tz === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Local wall-clock parts of an instant. */
export function wallClock(ms, tz) {
  const parts = formatter(tz).formatToParts(new Date(ms));
  const o = {};
  for (const p of parts) if (p.type !== 'literal') o[p.type] = Number(p.value);
  if (o.hour === 24) o.hour = 0;
  return { year: o.year, month: o.month, day: o.day, hour: o.hour, minute: o.minute, second: o.second };
}

export function wallMs(ms, tz) {
  const w = wallClock(ms, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
}

/** UTC offset in minutes at an instant (local = UTC + offset). */
export function offsetMinutes(ms, tz) {
  const whole = Math.floor(ms / 1000) * 1000;
  return Math.round((wallMs(whole, tz) - whole) / 60000);
}

/**
 * All instants whose local wall-clock time in tz equals the given wall ms.
 * Returns [] for a time skipped by a DST jump, two instants for a repeated time.
 */
export function wallToInstants(wall, tz) {
  const offs = new Set([
    offsetMinutes(wall - 86400000, tz),
    offsetMinutes(wall, tz),
    offsetMinutes(wall + 86400000, tz),
  ]);
  const out = [];
  for (const o of offs) {
    const t = wall - o * 60000;
    if (wallMs(t, tz) === wall && !out.includes(t)) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Returns a fast resolver wall ms -> instants[] valid for wall times in
 * [wallStart, wallStart + spanMs). Uses at most a handful of Intl calls, so
 * per-second schedules stay quick even across DST transitions.
 */
export function windowResolver(wallStart, spanMs, tz) {
  const lo = wallStart - 15 * 3600000;
  const hi = wallStart + spanMs + 15 * 3600000;
  const oLo = offsetMinutes(lo, tz);
  const oHi = offsetMinutes(hi, tz);
  const trans = oLo === oHi ? [] : findTransitions(lo, hi, tz);
  if (trans.length === 0) {
    const fixed = oLo * 60000;
    return { stable: true, resolve: (wall) => [wall - fixed] };
  }
  const offsets = [...new Set([oLo, ...trans.map((t) => t.after)])];
  const offsetAt = (t) => {
    let o = oLo;
    for (const tr of trans) if (t >= tr.at) o = tr.after;
    return o;
  };
  return {
    stable: false,
    resolve: (wall) => {
      const out = [];
      for (const o of offsets) {
        const t = wall - o * 60000;
        if (offsetAt(t) === o && !out.includes(t)) out.push(t);
      }
      return out.sort((a, b) => a - b);
    },
  };
}

/** Offset transitions between two instants: [{ at, before, after }] (offsets in minutes). */
export function findTransitions(fromMs, toMs, tz) {
  const out = [];
  const step = 6 * 3600000;
  let prevT = fromMs;
  let prevO = offsetMinutes(fromMs, tz);
  for (let t = fromMs + step; t <= toMs + step; t += step) {
    const o = offsetMinutes(t, tz);
    if (o !== prevO) {
      let lo = prevT;
      let hi = t;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2 / 1000) * 1000;
        if (mid <= lo || mid >= hi) break;
        if (offsetMinutes(mid, tz) === prevO) lo = mid;
        else hi = mid;
      }
      if (hi <= toMs) out.push({ at: hi, before: prevO, after: o });
      prevO = o;
    }
    prevT = t;
  }
  return out;
}

export function formatOffset(min) {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `UTC${sign}${h}${m ? ':' + String(m).padStart(2, '0') : ''}`;
}

/** Short zone name like "EST" / "CET" / "GMT+5:30" for display; falls back to the offset. */
export function zoneAbbrev(ms, tz) {
  try {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(new Date(ms))
      .find((x) => x.type === 'timeZoneName');
    return p ? p.value : formatOffset(offsetMinutes(ms, tz));
  } catch {
    return formatOffset(offsetMinutes(ms, tz));
  }
}

/** Distinct offsets of tz over the next `days` days plus the transitions. */
export function zoneInfo(tz, fromMs, days = 366) {
  const current = offsetMinutes(fromMs, tz);
  const transitions = findTransitions(fromMs, fromMs + days * 86400000, tz);
  const offsets = [...new Set([current, ...transitions.map((t) => t.after)])];
  return { tz, current, transitions, offsets };
}
