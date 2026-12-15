// Next run times and DST analysis.
//
// Definition used here: a run is every real instant whose local wall-clock time
// in the chosen zone matches the schedule. So a local time skipped by a DST jump
// produces no run, and a local time that happens twice produces two runs (flagged
// `repeated`). Schedulers differ on both cases; dstIssues() reports them.

import { dayMatches, rateSeconds } from './model.js';
import { wallClock, wallMs, windowResolver, offsetMinutes, findTransitions } from './tz.js';

const DAY = 86400000;
const HOUR = 3600000;

function wallParts(wall) {
  const d = new Date(wall);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
  };
}

/**
 * @returns {{ms:number, wall:object, offset:number, repeated:boolean}[]}
 */
export function nextRuns(model, { tz = 'UTC', from = Date.now(), count = 10, maxYears = 10 } = {}) {
  if (model.kind === 'rate') {
    const step = rateSeconds(model) * 1000;
    const out = [];
    for (let i = 1; i <= count; i++) {
      const ms = from + i * step;
      out.push({ ms, wall: wallClock(ms, tz), offset: offsetMinutes(ms, tz), repeated: false });
    }
    return out;
  }
  if (model.kind !== 'calendar') return [];

  const results = [];
  const fromWall = wallMs(from, tz);
  const earliest = fromWall - 3 * HOUR; // DST shifts are at most a couple of hours
  const startWall = Date.UTC(...ymd(fromWall)) - DAY;
  const endWall = startWall + maxYears * 366 * DAY;
  const lastYear = model.years ? model.years[model.years.length - 1] : Infinity;

  for (let day = startWall; day <= endWall && results.length < count; day += DAY) {
    const dt = new Date(day);
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    if (y > lastYear) break;
    if (!model.months.includes(m)) {
      // Jump to the first day of the next month.
      day = Date.UTC(y, m, 1) - DAY;
      continue;
    }
    if (!dayMatches(model, y, m, d)) continue;
    for (const h of model.hours) {
      const hourWall = day + h * HOUR;
      if (hourWall + HOUR <= earliest) continue;
      const win = windowResolver(hourWall, HOUR, tz);
      const batch = [];
      for (const mi of model.minutes) {
        for (const s of model.seconds) {
          const wall = hourWall + mi * 60000 + s * 1000;
          if (wall < earliest) continue;
          const instants = win.resolve(wall);
          for (const ms of instants) {
            if (ms > from) {
              batch.push({ ms, wall: wallParts(wall), offset: Math.round((wall - ms) / 60000), repeated: instants.length > 1 });
            }
          }
        }
        if (win.stable && results.length + batch.length >= count) break;
      }
      batch.sort((a, b) => a.ms - b.ms);
      for (const r of batch) results.push(r);
      if (results.length >= count) break;
    }
  }
  results.sort((a, b) => a.ms - b.ms);
  return results.slice(0, count);
}

function ymd(wall) {
  const d = new Date(wall);
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
}

/** Scheduled wall times inside [wallStart, wallEnd). */
function scheduledWallsIn(model, wallStart, wallEnd, limit = 500) {
  const out = [];
  for (let day = Date.UTC(...ymd(wallStart)); day < wallEnd; day += DAY) {
    const dt = new Date(day);
    if (!dayMatches(model, dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())) continue;
    for (const h of model.hours) {
      const hw = day + h * HOUR;
      if (hw + HOUR <= wallStart || hw >= wallEnd) continue;
      for (const mi of model.minutes) {
        for (const s of model.seconds) {
          const w = hw + mi * 60000 + s * 1000;
          if (w >= wallStart && w < wallEnd) {
            out.push(w);
            if (out.length >= limit) return out;
          }
        }
      }
    }
  }
  return out;
}

/**
 * DST transitions in the next `days` days that affect this schedule.
 * @returns {{type:'gap'|'overlap', at:number, before:number, after:number,
 *            wallStart:object, wallEnd:object, times:object[], count:number}[]}
 */
export function dstIssues(model, { tz = 'UTC', from = Date.now(), days = 366 } = {}) {
  if (model.kind !== 'calendar') return [];
  const out = [];
  for (const t of findTransitions(from, from + days * DAY, tz)) {
    const a = t.at + Math.min(t.before, t.after) * 60000;
    const b = t.at + Math.max(t.before, t.after) * 60000;
    const walls = scheduledWallsIn(model, a, b);
    if (walls.length === 0) continue;
    out.push({
      type: t.after > t.before ? 'gap' : 'overlap',
      at: t.at,
      before: t.before,
      after: t.after,
      wallStart: wallParts(a),
      wallEnd: wallParts(b),
      times: walls.slice(0, 5).map(wallParts),
      count: walls.length,
    });
  }
  return out;
}
