// One call for the UI and the page generator: parse, explain, next runs, warnings, conversions.

import { parseSchedule, INPUT_FORMATS } from './parse.js';
import { describe } from './explain.js';
import { nextRuns, dstIssues } from './next.js';
import { convertAll, TARGETS } from './convert.js';
import { isValidTimeZone, formatOffset } from './tz.js';
import { ScheduleError, pad2 } from './fields.js';

export { INPUT_FORMATS, TARGETS, ScheduleError, isValidTimeZone };

const FORMAT_NAMES = {
  cron: 'Standard cron',
  quartz: 'Quartz',
  eventbridge: 'AWS EventBridge',
  systemd: 'systemd OnCalendar',
};

const t = (w) => `${pad2(w.hour)}:${pad2(w.minute)}${w.second ? ':' + pad2(w.second) : ''}`;
const d = (w) => `${w.year}-${pad2(w.month)}-${pad2(w.day)}`;

export function dstWarning(issue, tz) {
  const times = issue.times.map(t);
  const more = issue.count > times.length ? ` and ${issue.count - times.length} more` : '';
  const list = `${times.join(', ')}${more}`;
  if (issue.type === 'gap') {
    return `DST: on ${d(issue.wallStart)} clocks in ${tz} jump from ${t(issue.wallStart)} to ${t(issue.wallEnd)} (${formatOffset(issue.before)} → ${formatOffset(issue.after)}). ` +
      `Scheduled time${issue.count > 1 ? 's' : ''} ${list} ${issue.count > 1 ? 'don\'t' : 'doesn\'t'} exist that day: most schedulers skip ${issue.count > 1 ? 'them' : 'it'}, cronie runs ${issue.count > 1 ? 'them' : 'it'} right after the jump.`;
  }
  return `DST: on ${d(issue.wallStart)} the hour ${t(issue.wallStart)}–${t(issue.wallEnd)} happens twice in ${tz} (${formatOffset(issue.before)} → ${formatOffset(issue.after)}). ` +
    `${list} could run twice or once depending on the scheduler (cronie runs fixed-time jobs once).`;
}

/**
 * @param {string} input
 * @param {{format?: string, tz?: string, now?: number, count?: number}} opts
 */
export function analyze(input, { format = 'auto', tz, now = Date.now(), count = 10 } = {}) {
  let parsed;
  try {
    parsed = parseSchedule(input, format);
  } catch (e) {
    if (e instanceof ScheduleError) return { ok: false, error: e.message };
    throw e;
  }
  const warnings = [...parsed.warnings];
  let zone = tz;
  if (parsed.tz) {
    if (zone && zone !== parsed.tz) warnings.push(`The expression sets its own time zone (${parsed.tz}); using that instead of ${zone}.`);
    zone = parsed.tz;
  }
  if (!zone || !isValidTimeZone(zone)) {
    if (zone) warnings.push(`Unknown time zone "${zone}"; using UTC.`);
    zone = 'UTC';
  }
  if (parsed.ignored) warnings.push(`Ignored the command after the schedule: "${parsed.ignored}".`);

  const model = parsed.model;
  const runs = nextRuns(model, { tz: zone, from: now, count });
  const dst = dstIssues(model, { tz: zone, from: now });
  for (const issue of dst) warnings.push(dstWarning(issue, zone));
  if (model.kind === 'calendar' && runs.length === 0) {
    warnings.push('This schedule never runs in the next 10 years (for example, February 30 or a past year).');
  }
  if (model.kind === 'rate') warnings.push('rate() has no fixed clock times. The run times below assume the rule was created right now.');

  return {
    ok: true,
    format: parsed.format,
    formatName: FORMAT_NAMES[parsed.format],
    tz: zone,
    model,
    description: describe(model),
    runs,
    dst,
    warnings,
    conversions: convertAll(model, { tz: zone, from: now }),
  };
}
