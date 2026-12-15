// Convert a schedule model into every target format, with honest status:
//   exact       same runs
//   workaround  same runs only with the included guard command
//   approx      runs differ in a way the warnings spell out
//   none        can't be expressed; notes say what the closest correct option is

import { formatField, DOW_NAMES, pad2, joinList } from './fields.js';
import { domRestricted, dowRestricted, everyDay, alignedRate } from './model.js';
import { zoneInfo, formatOffset } from './tz.js';
import { dayPhrase } from './explain.js';

export const TARGETS = [
  { id: 'crontab', name: 'crontab', sub: 'Vixie cron / cronie', lang: 'sh' },
  { id: 'kubernetes', name: 'Kubernetes', sub: 'CronJob', lang: 'yaml' },
  { id: 'github', name: 'GitHub Actions', sub: 'on.schedule, UTC only', lang: 'yaml' },
  { id: 'systemd', name: 'systemd', sub: '.timer unit', lang: 'ini' },
  { id: 'eventbridge', name: 'AWS EventBridge', sub: 'Scheduler & rules', lang: 'sh' },
  { id: 'quartz', name: 'Quartz', sub: 'Java scheduler', lang: 'java' },
  { id: 'vercel', name: 'Vercel Cron', sub: 'vercel.json, UTC only', lang: 'json' },
  { id: 'cloudflare', name: 'Cloudflare Workers', sub: 'wrangler.toml, UTC only', lang: 'toml' },
];

const RANK = { exact: 0, workaround: 1, approx: 2, none: 3 };
const worse = (a, b) => (RANK[a] >= RANK[b] ? a : b);

// ---------------------------------------------------------------- helpers

const ALL_DOM = Array.from({ length: 31 }, (_, i) => i + 1);
const ALL_DOW = [0, 1, 2, 3, 4, 5, 6];
const SD_DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; // Monday-first index

function range(a, b) {
  const out = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

const fmtMinute = (v) => formatField(v, { min: 0, max: 59 });
const fmtHour = (v) => formatField(v, { min: 0, max: 23 });
const fmtMonth = (v) => formatField(v, { min: 1, max: 12 });

/** Smallest gap between runs, in minutes (0 when there are several runs per minute). */
export function minIntervalMinutes(model) {
  if (model.kind === 'rate') return model.value * { minute: 1, hour: 60, day: 1440 }[model.unit];
  if (model.seconds.length > 1) return 0;
  const M = model.minutes;
  const H = model.hours;
  let gap = Infinity;
  for (let i = 1; i < M.length; i++) gap = Math.min(gap, M[i] - M[i - 1]);
  const consecutiveHours = H.length === 24 || H.some((h, i) => i > 0 && h - H[i - 1] === 1);
  if (consecutiveHours) gap = Math.min(gap, 60 - M[M.length - 1] + M[0]);
  if (gap === Infinity) {
    let hg = Infinity;
    for (let i = 1; i < H.length; i++) hg = Math.min(hg, H[i] - H[i - 1]);
    if (H.length === 24) hg = 1;
    gap = hg === Infinity ? 1440 : hg * 60;
  }
  return gap;
}

function secondsYearsIssues(model, { hasSeconds = false, hasYears = false } = {}) {
  const warnings = [];
  let status = 'exact';
  const S = model.seconds;
  if (!hasSeconds && !(S.length === 1 && S[0] === 0)) {
    status = 'approx';
    warnings.push(
      S.length === 1
        ? `No seconds field here: this runs at second 0, ${S[0]} s earlier than the original.`
        : `No seconds field here: this runs once a minute instead of ${S.length} times a minute.`
    );
  }
  if (!hasYears && model.years) {
    status = 'approx';
    warnings.push(`No year field here: this repeats every year, not only in ${joinList(model.years.map(String))}.`);
  }
  return { status, warnings };
}

// ------------------------------------------------------- 5-field cron core

function domGuard(dom) {
  const sp = dom.special;
  if (!sp) {
    return `date +\\%d | grep -qE '^(${dom.days.map(pad2).join('|')})$'`;
  }
  if (sp.type === 'last') return `[ "$(date -d '+${sp.offset + 1} day' +\\%d)" = "01" ]`;
  if (sp.type === 'lastDays') return `[ "$(date -d '+${sp.count} days' +\\%m)" != "$(date +\\%m)" ]`;
  return null;
}

function dowGuard(dow) {
  const sp = dow.special;
  if (!sp) return `date +\\%w | grep -qE '^(${dow.days.join('|')})$'`;
  if (sp.type === 'nth') return `[ "$(date +\\%d)" -ge ${7 * sp.n - 6} ] && [ "$(date +\\%d)" -le ${7 * sp.n} ]`;
  if (sp.type === 'last') return `[ "$(date -d '+7 days' +\\%m)" != "$(date +\\%m)" ]`;
  return null;
}

function domSuperset(dom) {
  const sp = dom.special;
  if (!sp) return dom.days;
  if (sp.type === 'last') return range(28 - sp.offset < 1 ? 1 : 28 - sp.offset, 31 - sp.offset);
  if (sp.type === 'lastDays') return range(Math.max(1, 29 - sp.count), 31);
  if (sp.type === 'lastWeekday') return range(26, 31);
  if (sp.type === 'nearestWeekday') return range(Math.max(1, sp.day - 2), Math.min(31, sp.day + 2));
  return ALL_DOM;
}

/**
 * Can this calendar model be written as standard 5-field cron day fields?
 * Returns { ok, or, fields, status, warnings } or { ok:false, reason, superset, guard }.
 */
function fiveField(model) {
  const { status, warnings } = secondsYearsIssues(model);
  const dr = domRestricted(model);
  const wr = dowRestricted(model);
  const base = { minute: model.minutes, hour: model.hours, month: model.months };
  if (model.dom.special || model.dow.special || (dr && wr && model.dayMode === 'and')) {
    let reason;
    if (model.dom.special || model.dow.special) {
      reason = `"${dayPhrase(model)}" needs L, W or # (or day ranges counted from the month end), which 5-field cron doesn't have.`;
    } else {
      reason = 'This needs day-of-month AND day-of-week to both match, but 5-field cron runs when EITHER matches.';
    }
    let superset;
    let guard;
    if (wr) {
      superset = { ...base, dom: ALL_DOM, dow: model.dow.special ? [model.dow.special.day] : model.dow.days };
      const parts = [];
      if (model.dow.special) parts.push(dowGuard(model.dow));
      if (dr) parts.push(domGuard(model.dom));
      guard = parts.includes(null) ? null : parts.join(' && ');
    } else {
      superset = { ...base, dom: domSuperset(model.dom), dow: ALL_DOW };
      guard = domGuard(model.dom);
    }
    return { ok: false, reason, superset, guard: guard || null, status, warnings };
  }
  return {
    ok: true,
    or: dr && wr,
    fields: { ...base, dom: model.dom.days, dow: model.dow.days },
    status,
    warnings,
  };
}

function cronString(f, { or = false, dowNames = false } = {}) {
  const dowRestr = f.dow.length < 7;
  // Never write "*/n" in a day field when the other day field is restricted:
  // implementations disagree on whether "*/n" counts as a restriction.
  const dom = formatField(f.dom, { min: 1, max: 31, starStep: !(dowRestr || or) });
  const dow = formatField(f.dow, {
    min: 0, max: 6, step: 'none', fmt: dowNames ? (i) => DOW_NAMES[i] : String,
  });
  return `${fmtMinute(f.minute)} ${fmtHour(f.hour)} ${dom} ${fmtMonth(f.month)} ${dow}`;
}

function supersetNote(ff, model, expr) {
  return `Closest correct option: schedule "${expr}" and have the job exit early on days that don't match "${dayPhrase(model)}".`;
}

// ------------------------------------------------------------ UTC shifting

/** Shift wall-clock fields by -offset minutes (local → UTC). May split into several models. */
export function shiftModel(model, offset) {
  if (offset === 0) return { ok: true, models: [model] };
  const groups = new Map();
  for (const h of model.hours) {
    for (const mi of model.minutes) {
      let total = h * 60 + mi - offset;
      const dd = Math.floor(total / 1440);
      total -= dd * 1440;
      if (!groups.has(dd)) groups.set(dd, new Map());
      const g = groups.get(dd);
      const nh = Math.floor(total / 60);
      if (!g.has(nh)) g.set(nh, new Set());
      g.get(nh).add(total % 60);
    }
  }
  const crossesDay = [...groups.keys()].some((dd) => dd !== 0);
  const dowOnly = !domRestricted(model) && !model.dow.special && model.months.length === 12 && !model.years;
  if (crossesDay && !everyDay(model) && !dowOnly) {
    return {
      ok: false,
      reason: 'Converting to UTC moves some runs onto a different calendar date, which can\'t be expressed for day-of-month, month or year rules.',
    };
  }
  const models = [];
  for (const dd of [...groups.keys()].sort((a, b) => a - b)) {
    const byMinutes = new Map();
    for (const [h, mins] of [...groups.get(dd)].sort((a, b) => a[0] - b[0])) {
      const key = [...mins].sort((a, b) => a - b).join(',');
      if (!byMinutes.has(key)) byMinutes.set(key, []);
      byMinutes.get(key).push(h);
    }
    for (const [key, hours] of byMinutes) {
      const dow = dd === 0 || !dowRestricted(model)
        ? model.dow
        : { days: model.dow.days.map((d) => (((d + dd) % 7) + 7) % 7).sort((a, b) => a - b), special: null };
      models.push({ ...model, hours, minutes: key.split(',').map(Number), dow });
    }
  }
  return { ok: true, models };
}

function fmtDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Plan for a target that only understands UTC.
 * { kind: 'same'|'fixed'|'dst'|'fail', models, alt, reason, note, warning }
 */
export function utcPlan(model, tz, from) {
  const info = zoneInfo(tz, from);
  if (info.offsets.length === 1 && info.current === 0) return { kind: 'same', models: [model], info };
  const cur = shiftModel(model, info.current);
  if (!cur.ok) return { kind: 'fail', reason: cur.reason, info };
  const off = formatOffset(info.current);
  if (info.offsets.length === 1) {
    return { kind: 'fixed', models: cur.models, info, note: `Shifted from ${tz} (${off}, no DST) to UTC. Exact.` };
  }
  const other = info.offsets.find((o) => o !== info.current);
  const alt = shiftModel(model, other);
  const diff = other - info.current;
  const change = info.transitions[0];
  const mins = Math.abs(diff);
  const amount = mins % 60 === 0 ? `${mins / 60} hour${mins === 60 ? '' : 's'}` : `${mins} minutes`;
  return {
    kind: 'dst',
    models: cur.models,
    alt: alt.ok ? alt.models : null,
    info,
    other,
    warning:
      `Only UTC is supported, so this is shifted for ${tz} at ${off} (its offset on ${fmtDate(from)}). ` +
      `From ${fmtDate(change.at)} ${tz} is ${formatOffset(change.after)} and these runs land ${amount} ${diff > 0 ? 'later' : 'earlier'} in local time. ` +
      `Swap in the ${formatOffset(other)} version at each DST change, or accept the drift.`,
  };
}

function utcComment(plan, tz) {
  if (plan.kind === 'same') return 'Times are UTC.';
  return `Times are UTC (shifted from ${tz} at ${formatOffset(plan.info.current)}).`;
}

/** Five-field expressions for a list of UTC models, splitting OR when needed. */
function cronExprsFor(models, { splitOr = false, dowNames = false } = {}) {
  const exprs = [];
  for (const m of models) {
    const ff = fiveField(m);
    if (!ff.ok) return null;
    if (ff.or && splitOr) {
      exprs.push(cronString({ ...ff.fields, dow: ALL_DOW }, { dowNames }));
      exprs.push(cronString({ ...ff.fields, dom: ALL_DOM }, { dowNames }));
    } else {
      exprs.push(cronString(ff.fields, { or: ff.or, dowNames }));
    }
  }
  return exprs;
}

// ------------------------------------------------------------- systemd

function sdField(values, min, max) {
  return formatField(values, { min, max, rangeSep: '..', step: 'systemd', fmt: pad2 });
}

function sdWeekdays(days) {
  if (days.length === 7) return '';
  const mon = days.map((d) => (d + 6) % 7).sort((a, b) => a - b);
  return formatField(mon, { min: 0, max: 6, rangeSep: '..', step: 'none', fmt: (i) => SD_DOW[i], full: '' });
}

/** OnCalendar values for a calendar model, or { ok:false, reason }. */
export function systemdCalendars(model, tz) {
  const time = `${sdField(model.hours, 0, 23)}:${sdField(model.minutes, 0, 59)}:${sdField(model.seconds, 0, 59)}`;
  const year = model.years ? formatField(model.years, { min: 1970, max: 2099, rangeSep: '..', step: 'systemd' }) : '*';
  const month = sdField(model.months, 1, 12);
  const suffix = tz ? ` ${tz}` : '';

  const domPart = (dom) => {
    const sp = dom.special;
    if (!sp) return { sep: '-', text: sdField(dom.days, 1, 31) };
    if (sp.type === 'last') return { sep: '~', text: pad2(sp.offset + 1) };
    if (sp.type === 'lastDays') return { sep: '~', text: `${pad2(sp.count)}/1` };
    return null;
  };
  const line = (weekdays, dom) => {
    const d = domPart(dom);
    if (!d) return null;
    return `${weekdays ? weekdays + ' ' : ''}${year}-${month}${d.sep}${d.text} ${time}${suffix}`;
  };

  const dr = domRestricted(model);
  const wr = dowRestricted(model);
  const fullDom = { days: ALL_DOM, special: null };
  let lines;
  if (model.dow.special) {
    const sp = model.dow.special;
    const wd = SD_DOW[(sp.day + 6) % 7];
    const dom = sp.type === 'nth'
      ? { days: range(7 * sp.n - 6, Math.min(31, 7 * sp.n)), special: null }
      : { days: [], special: { type: 'lastDays', count: 7 } };
    if (dr) return { ok: false, reason: 'systemd can\'t combine "n-th weekday" with another day-of-month rule.' };
    lines = [line(wd, dom)];
  } else if (dr && wr && model.dayMode === 'or') {
    lines = [line('', model.dom), line(sdWeekdays(model.dow.days), fullDom)];
  } else {
    lines = [line(wr ? sdWeekdays(model.dow.days) : '', model.dom)];
  }
  if (lines.includes(null)) {
    return { ok: false, reason: `systemd has no "${dayPhrase(model)}" rule (no W / LW equivalent).` };
  }
  return { ok: true, lines };
}

// --------------------------------------------------------- Quartz family

function qField(values, min, max) {
  return formatField(values, { min, max, step: 'quartz' });
}

function qDom(dom) {
  const sp = dom.special;
  if (!sp) return qField(dom.days, 1, 31);
  if (sp.type === 'last') return sp.offset ? `L-${sp.offset}` : 'L';
  if (sp.type === 'lastWeekday') return 'LW';
  if (sp.type === 'nearestWeekday') return `${sp.day}W`;
  return null; // lastDays
}

function qDow(dow) {
  const sp = dow.special;
  if (!sp) return formatField(dow.days, { min: 0, max: 6, step: 'none', fmt: (i) => DOW_NAMES[i] });
  if (sp.type === 'nth') return `${sp.day + 1}#${sp.n}`;
  if (sp.type === 'last') return `${sp.day + 1}L`;
  return null;
}

/** Day field pairs for Quartz/EventBridge. Returns { ok, pairs:[{dom,dow}], split } or { ok:false, reason }. */
function quartzDays(model) {
  const dr = domRestricted(model);
  const wr = dowRestricted(model);
  if (!dr && !wr) return { ok: true, pairs: [{ dom: '*', dow: '?' }] };
  if (dr && !wr) {
    const d = qDom(model.dom);
    return d ? { ok: true, pairs: [{ dom: d, dow: '?' }] } : { ok: false, reason: `Quartz has no "${dayPhrase(model)}" rule.` };
  }
  if (!dr && wr) return { ok: true, pairs: [{ dom: '?', dow: qDow(model.dow) }] };
  if (model.dayMode === 'or') {
    const d = qDom(model.dom);
    const w = qDow(model.dow);
    if (!d || !w) return { ok: false, reason: 'Can\'t express this day rule.' };
    return { ok: true, split: true, pairs: [{ dom: d, dow: '?' }, { dom: '?', dow: w }] };
  }
  // AND: only "n-th weekday" and "last weekday of month" shapes map to Quartz.
  if (!model.dow.special && model.dow.days.length === 1) {
    const day = model.dow.days[0];
    const D = model.dom.days;
    if (!model.dom.special && D.length === 7 && D[6] - D[0] === 6 && (D[0] - 1) % 7 === 0) {
      return { ok: true, pairs: [{ dom: '?', dow: `${day + 1}#${(D[0] - 1) / 7 + 1}` }] };
    }
    if (!model.dom.special && D.length === 3 && D[0] === 29 && D[2] === 31) {
      return { ok: true, pairs: [{ dom: '?', dow: `${day + 1}#5` }] };
    }
    if (model.dom.special?.type === 'lastDays' && model.dom.special.count === 7) {
      return { ok: true, pairs: [{ dom: '?', dow: `${day + 1}L` }] };
    }
  }
  return {
    ok: false,
    reason: 'Quartz and EventBridge can\'t require both day-of-month and day-of-week to match (one of them must be "?").',
  };
}

function quartzExprs(model, { seconds }) {
  const qd = quartzDays(model);
  if (!qd.ok) return qd;
  const sec = seconds ? `${qField(model.seconds, 0, 59)} ` : '';
  const time = `${sec}${qField(model.minutes, 0, 59)} ${qField(model.hours, 0, 23)}`;
  const month = qField(model.months, 1, 12);
  const year = model.years ? qField(model.years, 1970, 2099) : seconds ? '' : '*';
  const exprs = qd.pairs.map((p) => `${time} ${p.dom} ${month} ${p.dow}${year ? ' ' + year : ''}`);
  return { ok: true, exprs, split: !!qd.split };
}

const DUP_WARNING = (what) =>
  `${what} can't OR day-of-month with day-of-week, so this uses two schedules. On days matching both, the job runs twice; make it idempotent or skip one.`;

// ------------------------------------------------------------- targets

function result(t, props) {
  return { id: t.id, name: t.name, sub: t.sub, lang: t.lang, status: 'exact', exprs: [], code: '', notes: [], warnings: [], ...props };
}

const T = Object.fromEntries(TARGETS.map((t) => [t.id, t]));

function crontabTarget(model, tz) {
  const ff = fiveField(model);
  const head = [
    '# crontab -e',
    `CRON_TZ=${tz}`,
    '# m h dom mon dow  command',
  ];
  const notes = [
    'CRON_TZ is honoured by cronie (RHEL, Fedora, Arch) and similar; Debian/Ubuntu cron ignores it and uses the system time zone.',
    'In a crontab line, % must be escaped as \\%.',
  ];
  if (ff.ok) {
    const expr = cronString(ff.fields, { or: ff.or });
    return result(T.crontab, {
      status: ff.status, exprs: [expr], warnings: ff.warnings, notes,
      code: [...head, `${expr}  /path/to/command`].join('\n'),
    });
  }
  const expr = cronString(ff.superset);
  if (ff.guard) {
    return result(T.crontab, {
      status: worse('workaround', ff.status),
      exprs: [expr],
      warnings: [`${ff.reason} The line below runs on a superset of days and a shell test (GNU date) keeps only the right ones.`, ...ff.warnings],
      notes,
      code: [...head, `${expr}  ${ff.guard} && /path/to/command`].join('\n'),
    });
  }
  return result(T.crontab, {
    status: 'none', exprs: [], warnings: [ff.reason, supersetNote(ff, model, expr)], notes, code: '',
  });
}

function kubernetesTarget(model, tz) {
  const ff = fiveField(model);
  const notes = [
    '"timeZone" needs Kubernetes 1.27 or later; without it the schedule uses the controller manager\'s zone (usually UTC).',
    'Kubernetes may skip a run if the controller is down past startingDeadlineSeconds.',
  ];
  if (!ff.ok) {
    return result(T.kubernetes, {
      status: 'none', warnings: [ff.reason, supersetNote(ff, model, cronString(ff.superset))], notes,
    });
  }
  const expr = cronString(ff.fields, { or: ff.or });
  const code = [
    'apiVersion: batch/v1',
    'kind: CronJob',
    'metadata:',
    '  name: my-job',
    'spec:',
    `  schedule: "${expr}"`,
    `  timeZone: "${tz}"`,
    '  concurrencyPolicy: Forbid',
    '  jobTemplate:',
    '    spec:',
    '      template:',
    '        spec:',
    '          restartPolicy: OnFailure',
    '          containers:',
    '            - name: my-job',
    '              image: busybox:1.36',
    '              command: ["sh", "-c", "date; echo run"]',
  ].join('\n');
  return result(T.kubernetes, { status: ff.status, exprs: [expr], warnings: ff.warnings, notes, code });
}

function utcCronTarget(t, model, tz, from, opts) {
  const ff = fiveField(model);
  const warnings = [...ff.warnings];
  const notes = [...(opts.notes || [])];
  if (!ff.ok) {
    return result(t, { status: 'none', warnings: [ff.reason, supersetNote(ff, model, cronString(ff.superset))], notes });
  }
  const plan = utcPlan(model, tz, from);
  if (plan.kind === 'fail') {
    return result(t, {
      status: 'none',
      warnings: [`${t.name} only runs in UTC. ${plan.reason} Pick UTC as the time zone and adjust the times yourself, or use a scheduler with time zone support.`],
      notes,
    });
  }
  let status = ff.status;
  const exprs = cronExprsFor(plan.models, opts);
  if (!exprs) return result(t, { status: 'none', warnings: ['Shifted schedule isn\'t expressible.'], notes });
  if (plan.kind === 'dst') {
    status = worse(status, 'approx');
    warnings.push(plan.warning);
    const altExprs = plan.alt ? cronExprsFor(plan.alt, opts) : null;
    if (altExprs) notes.push(`${formatOffset(plan.other)} version: ${altExprs.map((e) => `"${e}"`).join(', ')}`);
  } else if (plan.kind === 'fixed') {
    notes.push(plan.note);
  }
  if (ff.or && opts.splitOr) {
    warnings.push(DUP_WARNING(t.name));
    status = worse(status, 'approx');
  }
  if (ff.or && opts.orNote) warnings.push(opts.orNote);
  if (exprs.length > 1 && !(ff.or && opts.splitOr)) notes.push(`Needs ${exprs.length} entries to express the same times in UTC.`);
  return result(t, { status, exprs, warnings, notes, code: opts.render(exprs, utcComment(plan, tz)) });
}

function githubTarget(model, tz, from) {
  const r = utcCronTarget(T.github, model, tz, from, {
    orNote: 'GitHub doesn\'t document how it combines day-of-month and day-of-week; standard cron runs when EITHER matches. For certainty use two "- cron:" entries.',
    notes: [
      'Scheduled runs can be delayed during busy periods and some may be dropped; don\'t rely on exact timing.',
      'Schedules run on the default branch only, and GitHub disables them in public repos after 60 days without activity.',
    ],
    render: (exprs, comment) => ['on:', '  schedule:', `    # ${comment}`, ...exprs.map((e) => `    - cron: '${e}'`)].join('\n'),
  });
  if (r.exprs.length && minIntervalMinutes(model) < 5) {
    r.warnings.push('GitHub Actions runs schedules at most every 5 minutes; anything more frequent is throttled.');
    r.status = worse(r.status, 'approx');
  }
  return r;
}

function vercelTarget(model, tz, from) {
  return utcCronTarget(T.vercel, model, tz, from, {
    splitOr: true,
    notes: [
      'Vercel doesn\'t accept day/month names, and a job can\'t restrict both day-of-month and day-of-week.',
      'Plan limits apply (the Hobby plan allows daily jobs only, with loose timing). Check current Vercel docs.',
    ],
    render: (exprs) => JSON.stringify({ crons: exprs.map((e) => ({ path: '/api/cron', schedule: e })) }, null, 2),
  });
}

function cloudflareTarget(model, tz, from) {
  return utcCronTarget(T.cloudflare, model, tz, from, {
    dowNames: true,
    orNote: 'Cloudflare doesn\'t document how it combines day-of-month and day-of-week. If it matters, split into two triggers.',
    notes: [
      'Weekdays are written as names (MON, FRI) so the expression doesn\'t depend on how the platform numbers days.',
      'Changes to cron triggers can take several minutes to propagate.',
    ],
    render: (exprs, comment) => [`# ${comment}`, '[triggers]', `crons = [${exprs.map((e) => `"${e}"`).join(', ')}]`].join('\n'),
  });
}

function systemdTarget(model, tz) {
  const sc = systemdCalendars(model, tz);
  if (!sc.ok) return result(T.systemd, { status: 'none', warnings: [sc.reason] });
  const subMinute = !(model.seconds.length === 1 && model.seconds[0] === 0);
  const code = [
    '# /etc/systemd/system/my-job.timer  (runs my-job.service)',
    '[Unit]',
    'Description=Run my-job on a schedule',
    '',
    '[Timer]',
    ...sc.lines.map((l) => `OnCalendar=${l}`),
    ...(subMinute ? ['AccuracySec=1s'] : []),
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
  ].join('\n');
  const notes = [
    `Check it: systemd-analyze calendar --iterations=5 '${sc.lines[0]}'`,
    'Enable it: systemctl enable --now my-job.timer. Persistent=true runs a missed job after downtime; drop it if you don\'t want that.',
    'A trailing time zone needs a reasonably recent systemd; systemd-analyze will reject it if yours is too old.',
  ];
  if (!subMinute) notes.push('systemd may delay a run by up to AccuracySec (default 1 min) to batch wake-ups; set AccuracySec=1s if that matters.');
  if (sc.lines.length > 1) notes.push('Two OnCalendar= lines: the timer fires when either matches (once if both match at the same time).');
  return result(T.systemd, { status: 'exact', exprs: sc.lines, code, notes });
}

function quartzTarget(model, tz) {
  const q = quartzExprs(model, { seconds: true });
  if (!q.ok) return result(T.quartz, { status: 'none', warnings: [q.reason] });
  const warnings = q.split ? [DUP_WARNING('Quartz')] : [];
  const code = q.exprs.map((e, i) => [
    `CronTrigger trigger${q.exprs.length > 1 ? i + 1 : ''} = TriggerBuilder.newTrigger()`,
    `    .withSchedule(CronScheduleBuilder.cronSchedule("${e}")`,
    `        .inTimeZone(TimeZone.getTimeZone("${tz}")))`,
    '    .build();',
  ].join('\n')).join('\n\n');
  return result(T.quartz, {
    status: q.split ? 'approx' : 'exact', exprs: q.exprs, warnings, code,
    notes: ['Quartz numbers weekdays 1–7 with 1 = Sunday; names (MON-FRI) avoid mistakes.'],
  });
}

function eventbridgeTarget(model, tz, from) {
  const sy = secondsYearsIssues(model, { hasYears: true });
  const q = quartzExprs(model, { seconds: false });
  if (!q.ok) return result(T.eventbridge, { status: 'none', warnings: [q.reason] });
  let status = worse(sy.status, q.split ? 'approx' : 'exact');
  const warnings = [...sy.warnings];
  if (q.split) warnings.push(DUP_WARNING('EventBridge'));
  const notes = ['EventBridge rules (put-rule) only use UTC; EventBridge Scheduler accepts a time zone.'];
  const lines = ['# EventBridge Scheduler (time zone aware)'];
  q.exprs.forEach((e, i) => {
    const name = q.exprs.length > 1 ? `my-job-${i + 1}` : 'my-job';
    lines.push(
      `aws scheduler create-schedule --name ${name} \\`,
      `  --schedule-expression "cron(${e})" \\`,
      `  --schedule-expression-timezone "${tz}" \\`,
      '  --flexible-time-window Mode=OFF \\',
      `  --target '{"Arn":"<target-arn>","RoleArn":"<role-arn>"}'`
    );
  });
  const exprs = q.exprs.map((e) => `cron(${e})`);
  // Rules: UTC only.
  const plan = utcPlan(model, tz, from);
  lines.push('', '# EventBridge rule (UTC only)');
  if (plan.kind === 'fail') {
    lines.push(`# Not expressible in UTC: ${plan.reason}`);
    warnings.push(`EventBridge rules: ${plan.reason} Use EventBridge Scheduler (above) instead.`);
  } else {
    const ruleExprs = [];
    for (const m of plan.models) {
      const r = quartzExprs(m, { seconds: false });
      if (r.ok) ruleExprs.push(...r.exprs);
    }
    if (plan.kind !== 'same') lines.push(`# ${utcComment(plan, tz)}`);
    ruleExprs.forEach((e, i) => {
      const name = ruleExprs.length > 1 ? `my-job-${i + 1}` : 'my-job';
      lines.push(`aws events put-rule --name ${name} --schedule-expression "cron(${e})"`);
    });
    if (plan.kind === 'dst') warnings.push(`EventBridge rules: ${plan.warning} EventBridge Scheduler avoids this.`);
  }
  return result(T.eventbridge, { status, exprs, warnings, notes, code: lines.join('\n') });
}

// -------------------------------------------------------- special kinds

function rateTargets(model, tz, from) {
  const unit = model.value === 1 ? model.unit : `${model.unit}s`;
  const rate = `rate(${model.value} ${unit})`;
  const aligned = alignedRate(model);
  const sdUnit = { minute: 'min', hour: 'h', day: 'd' }[model.unit];
  const phase = `rate() counts from when the rule is created; this version is aligned to the clock (e.g. :00, :05, …). Same frequency, different start.`;
  const out = [];
  for (const t of TARGETS) {
    if (t.id === 'eventbridge') {
      out.push(result(t, {
        exprs: [rate],
        code: [
          '# EventBridge Scheduler',
          `aws scheduler create-schedule --name my-job --schedule-expression "${rate}" \\`,
          '  --flexible-time-window Mode=OFF \\',
          `  --target '{"Arn":"<target-arn>","RoleArn":"<role-arn>"}'`,
          '',
          '# EventBridge rule',
          `aws events put-rule --name my-job --schedule-expression "${rate}"`,
        ].join('\n'),
      }));
      continue;
    }
    if (t.id === 'systemd') {
      out.push(result(t, {
        status: 'approx',
        exprs: [`OnUnitActiveSec=${model.value}${sdUnit}`],
        warnings: ['systemd counts the interval from boot and from the last activation, not from rule creation. Same interval, different start.'],
        code: [
          '# /etc/systemd/system/my-job.timer',
          '[Unit]', 'Description=Run my-job at a fixed interval', '',
          '[Timer]', `OnBootSec=${model.value}${sdUnit}`, `OnUnitActiveSec=${model.value}${sdUnit}`, '',
          '[Install]', 'WantedBy=timers.target',
        ].join('\n'),
      }));
      continue;
    }
    if (!aligned) {
      const why = model.unit === 'day'
        ? `cron can't count ${model.value}-day intervals: "*/${model.value}" in day-of-month restarts every month.`
        : `${model.value} ${unit} doesn't divide evenly into the ${model.unit === 'minute' ? 'hour/day' : 'day'}, so cron steps would reset and give uneven gaps.`;
      out.push(result(t, { status: 'none', warnings: [`${why} Not convertible exactly.`] }));
      continue;
    }
    const r = TARGET_FNS[t.id](aligned, 'UTC', from);
    r.status = worse(r.status, 'approx');
    r.warnings.unshift(phase);
    out.push(r);
  }
  return out;
}

function rebootTargets() {
  return TARGETS.map((t) => {
    if (t.id === 'crontab') {
      return result(t, { exprs: ['@reboot'], code: '# crontab -e\n@reboot  /path/to/command', notes: ['Runs once when the cron daemon starts.'] });
    }
    if (t.id === 'systemd') {
      return result(t, {
        status: 'approx',
        exprs: ['OnBootSec=1min'],
        warnings: ['Closest: a timer that fires once, 1 minute after boot. A plain service with WantedBy=multi-user.target is the usual systemd way.'],
        code: '[Timer]\nOnBootSec=1min\n\n[Install]\nWantedBy=timers.target',
      });
    }
    return result(t, { status: 'none', warnings: [`${t.name} has no "at startup" schedule; @reboot isn't a calendar time.`] });
  });
}

const TARGET_FNS = {
  crontab: crontabTarget,
  kubernetes: kubernetesTarget,
  github: githubTarget,
  systemd: systemdTarget,
  eventbridge: eventbridgeTarget,
  quartz: quartzTarget,
  vercel: vercelTarget,
  cloudflare: cloudflareTarget,
};

/** Convert a model to every target. */
export function convertAll(model, { tz = 'UTC', from = Date.now() } = {}) {
  if (model.kind === 'rate') return rateTargets(model, tz, from);
  if (model.kind === 'reboot') return rebootTargets();
  return TARGETS.map((t) => TARGET_FNS[t.id](model, tz, from));
}

