// Input clean-up, format detection and dispatch.

import { ScheduleError } from './fields.js';
import { parseCron } from './parse-cron.js';
import { parseQuartz, parseEventBridge } from './parse-quartz.js';
import { parseSystemd, SHORTHANDS } from './parse-systemd.js';

export const INPUT_FORMATS = {
  auto: 'Auto-detect',
  cron: 'cron (5 fields)',
  quartz: 'Quartz (6–7 fields)',
  eventbridge: 'AWS EventBridge',
  systemd: 'systemd OnCalendar',
};

const PARSERS = { cron: parseCron, quartz: parseQuartz, eventbridge: parseEventBridge, systemd: parseSystemd };

/** Strip YAML/TOML/JSON wrappers people paste: `- cron: '…'`, `schedule: "…"`, quotes, trailing comments. */
export function cleanInput(input) {
  let s = String(input ?? '').trim();
  s = s.replace(/\s+#\s.*$/, '').trim(); // YAML / shell comment (Quartz "6#3" has no space)
  s = s.replace(/^-\s*/, '');
  s = s.replace(/^(cron|schedule|"schedule"|crons)\s*[:=]\s*/i, '');
  s = s.replace(/^\[\s*(.*?)\s*\]$/, '$1');
  s = s.replace(/,$/, '').trim();
  const q = s.match(/^(['"`])(.*)\1$/);
  if (q) s = q[2].trim();
  return s.replace(/\s+/g, ' ');
}

export function detectFormat(text) {
  const s = text.trim();
  if (/^OnCalendar\s*=/i.test(s)) return 'systemd';
  if (/^(cron|rate)\s*\(/i.test(s)) return 'eventbridge';
  if (/^@/.test(s) || /^(CRON_)?TZ=/.test(s)) return 'cron';
  if (SHORTHANDS[s.toLowerCase()]) return 'systemd';
  const t = s.split(' ');
  if (s.includes(':') || s.includes('..') || s.includes('~') || /\d-\d+-|^\*-|-\*-/.test(s)) return 'systemd';
  if (/^[A-Za-z]/.test(s)) return 'systemd'; // cron/Quartz never start with a letter
  if (t.length === 5) return 'cron';
  if (t.length === 6 || t.length === 7) return 'quartz-or-eventbridge';
  if (t.length > 7) return 'cron';
  return null;
}

/**
 * Parse any supported schedule.
 * Returns { format, model, warnings, tz?, ignored? }; throws ScheduleError with a readable message.
 */
export function parseSchedule(input, format = 'auto') {
  const text = cleanInput(input);
  if (text === '') throw new ScheduleError('Enter a schedule, e.g. "*/5 * * * *".');
  if (format !== 'auto') {
    const p = PARSERS[format];
    if (!p) throw new ScheduleError(`Unknown format "${format}".`);
    return { format, ...p(text) };
  }
  const f = detectFormat(text);
  if (f === 'quartz-or-eventbridge') {
    const t = text.split(' ');
    let firstErr;
    try {
      return { format: 'quartz', ...parseQuartz(text) };
    } catch (e) {
      if (!(e instanceof ScheduleError)) throw e;
      firstErr = e;
    }
    if (t.length === 6) {
      try {
        return { format: 'eventbridge', ...parseEventBridge(text) };
      } catch (e) {
        if (!(e instanceof ScheduleError)) throw e;
      }
    }
    // A crontab line with a command after the five fields?
    try {
      const r = parseCron(text);
      return { format: 'cron', ...r };
    } catch {
      /* fall through */
    }
    throw new ScheduleError(
      `${firstErr.message} (6–7 fields read as Quartz. For EventBridge use cron( … ) with 6 fields; for standard cron use 5 fields.)`
    );
  }
  if (!f) throw new ScheduleError('Couldn\'t recognise this schedule. Try 5-field cron like "*/5 * * * *", Quartz, cron(…)/rate(…), or an OnCalendar= value.');
  return { format: f, ...PARSERS[f](text) };
}
