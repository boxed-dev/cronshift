// Browser glue: read the form and URL, call lib/, render. No network requests.

import { analyze } from './lib/index.js';
import { browserTimeZone, isValidTimeZone, zoneAbbrev, formatOffset, wallClock } from './lib/tz.js';
import { dayMatches } from './lib/model.js';
import { pad2 } from './lib/fields.js';
import { FEEDBACK_URL, SPONSOR } from './config.js';

const $ = (sel) => document.querySelector(sel);
const exprEl = $('#schedule');
const formatEl = $('#format');
const tzEl = $('#tz');
const resultsEl = $('#results');

const STATUS = {
  exact: { label: 'Exact', hint: 'Same run times.' },
  workaround: { label: 'Needs a guard', hint: 'Exact with the included shell check.' },
  approx: { label: 'Approximate', hint: 'Runs differ; see the warning.' },
  none: { label: 'Not possible', hint: 'Can\'t be expressed exactly.' },
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ---------------------------------------------------------------- copy

const live = h('div', { class: 'sr-only', 'aria-live': 'assertive' });
document.body.append(live);

async function copyText(text, button) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = h('textarea', { class: 'sr-only', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  const msg = ok ? 'Copied' : 'Copy failed: select the text and copy it manually';
  live.textContent = msg;
  if (button) {
    const old = button.dataset.label || button.textContent;
    button.dataset.label = old;
    button.textContent = ok ? 'Copied' : 'Select & copy';
    setTimeout(() => { button.textContent = old; }, 1400);
  }
}

function copyButton(text, label = 'Copy') {
  return h('button', { type: 'button', class: 'copy', onclick: (e) => copyText(text, e.currentTarget), 'aria-label': `${label}: ${text.split('\n')[0].slice(0, 60)}` }, label);
}

// ------------------------------------------------------------ render

function fmtWall(w) {
  return `${w.year}-${pad2(w.month)}-${pad2(w.day)} ${pad2(w.hour)}:${pad2(w.minute)}${w.second ? ':' + pad2(w.second) : ''}`;
}

function weekdayOf(w) {
  return DAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()];
}

function relative(ms, now) {
  const s = Math.round((ms - now) / 1000);
  if (s < 60) return `in ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `in ${m} min`;
  const hr = Math.round(m / 60);
  if (hr < 48) return `in ${hr} h`;
  const d = Math.round(hr / 24);
  if (d < 60) return `in ${d} days`;
  const mo = Math.round(d / 30.4);
  if (mo < 24) return `in ${mo} months`;
  return `in ${Math.round(d / 365)} years`;
}

function utcText(ms) {
  return new Date(ms).toISOString().replace('T', ' ').replace(/(:00)?\.000Z$/, '').replace(/:(\d\d)$/, ':$1');
}

/** Week strip: next 7 local days × 24 hours, ticks at each run minute. */
function weekStrip(model, tz, now) {
  if (model.kind !== 'calendar') return null;
  const W = 720;
  const rowH = 22;
  const left = 46;
  const top = 18;
  const today = wallClock(now, tz);
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${left + W + 4} ${top + rowH * 7 + 4}`);
  svg.setAttribute('class', 'strip');
  svg.setAttribute('role', 'img');
  const add = (tag, attrs, text) => {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text) el.textContent = text;
    svg.append(el);
    return el;
  };
  for (const hr of [0, 6, 12, 18, 24]) {
    add('text', { x: left + (hr / 24) * W, y: 11, class: 'strip-label', 'text-anchor': hr === 24 ? 'end' : hr === 0 ? 'start' : 'middle' }, `${pad2(hr % 24)}:00`);
  }
  let total = 0;
  const perMinute = model.seconds.length;
  for (let i = 0; i < 7; i++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const rowY = top + i * rowH;
    add('rect', { x: left, y: rowY + 3, width: W, height: rowH - 6, class: 'strip-row' });
    add('text', { x: 0, y: rowY + rowH / 2 + 4, class: 'strip-day' }, `${DAYS[day.getUTCDay()]} ${d}`);
    if (!dayMatches(model, y, m, d)) continue;
    for (const hr of model.hours) {
      if (model.minutes.length > 20) {
        // Dense hour: draw a solid band instead of 60 hairlines.
        const runs = model.minutes.length * perMinute;
        total += runs;
        add('rect', { x: left + (hr / 24) * W, y: rowY + 3, width: W / 24, height: rowH - 6, class: 'strip-band' });
        continue;
      }
      for (const mi of model.minutes) {
        total += perMinute;
        const x = left + ((hr * 60 + mi) / 1440) * W;
        add('rect', { x: x - 0.75, y: rowY + 3, width: 1.5, height: rowH - 6, class: 'strip-tick' });
      }
    }
  }
  // Dim the part of today that has already passed and mark "now".
  const nowX = left + ((today.hour * 60 + today.minute) / 1440) * W;
  add('rect', { x: left, y: top + 3, width: nowX - left, height: rowH - 6, class: 'strip-past' });
  add('rect', { x: nowX - 1, y: top, width: 2, height: rowH, class: 'strip-now' });
  svg.setAttribute('aria-label', `Run times over the next 7 days in ${tz}: about ${total.toLocaleString('en-US')} runs.`);
  return svg;
}

function renderError(message) {
  resultsEl.replaceChildren(
    h('div', { class: 'error', role: 'alert' },
      h('p', { class: 'error-title' }, 'This schedule can\'t be read'),
      h('p', {}, message),
      h('p', { class: 'small' }, 'Pick a format under "Read as" if auto-detect guessed wrong.'))
  );
}

function renderRuns(r, now) {
  if (!r.runs.length) return h('p', { class: 'muted' }, r.model.kind === 'reboot' ? 'No calendar runs: @reboot fires when cron starts.' : 'No runs found in the next 10 years.');
  const rows = r.runs.map((run, i) => h('tr', { class: run.repeated ? 'repeated' : null },
    h('td', { class: 'num' }, String(i + 1)),
    h('td', {}, h('span', { class: 'dow' }, weekdayOf(run.wall)), ' ', h('time', { datetime: new Date(run.ms).toISOString() }, fmtWall(run.wall))),
    h('td', { class: 'zone' }, zoneAbbrev(run.ms, r.tz), run.repeated ? h('span', { class: 'flag', title: 'This local time happens twice because of a DST change.' }, ' twice') : null),
    h('td', { class: 'utc' }, utcText(run.ms)),
    h('td', { class: 'rel' }, relative(run.ms, now)),
  ));
  return h('table', { class: 'runs' },
    h('caption', { class: 'sr-only' }, `Next ${r.runs.length} runs`),
    h('thead', {}, h('tr', {},
      h('th', { scope: 'col', class: 'num' }, '#'),
      h('th', { scope: 'col' }, 'Local time'),
      h('th', { scope: 'col' }, 'Zone'),
      h('th', { scope: 'col' }, 'UTC'),
      h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'From now')))),
    h('tbody', {}, rows));
}

function renderTarget(c) {
  const st = STATUS[c.status];
  const head = h('div', { class: 'target-head' },
    h('h3', {}, c.name, h('span', { class: 'target-sub' }, c.sub)),
    h('span', { class: `status status-${c.status}`, title: st.hint }, st.label));
  const body = [];
  if (c.exprs.length) {
    body.push(h('div', { class: 'exprs' }, c.exprs.map((e) =>
      h('div', { class: 'expr-row' }, h('code', { class: 'expr' }, e), copyButton(e)))));
  }
  if (c.warnings.length) {
    body.push(h('ul', { class: 'warnings' }, c.warnings.map((w) => h('li', {}, w))));
  }
  if (c.code || c.notes.length) {
    const details = h('details', { class: 'snippet' },
      h('summary', {}, c.code ? 'Snippet and notes' : 'Notes'),
      c.code ? h('div', { class: 'code-wrap' }, h('pre', {}, h('code', { class: `lang-${c.lang}` }, c.code)), copyButton(c.code, 'Copy snippet')) : null,
      c.notes.length ? h('ul', { class: 'notes' }, c.notes.map((n) => h('li', {}, n))) : null);
    body.push(details);
  }
  return h('li', { class: `target target-${c.status}`, id: `to-${c.id}` }, head, ...body);
}

function render(r, now) {
  if (!r.ok) {
    renderError(r.error);
    return;
  }
  const summary = h('div', { class: 'reading' },
    h('p', { class: 'reading-meta' }, `Read as ${r.formatName}, in ${r.tz} (${formatOffset(r.runs[0]?.offset ?? 0)} for the next run)`),
    h('p', { class: 'reading-text' }, r.description));
  const parts = [summary];
  const strip = weekStrip(r.model, r.tz, now);
  if (strip) {
    parts.push(h('figure', { class: 'strip-figure' }, h('div', { class: 'strip-scroll', tabindex: '0', role: 'group', 'aria-label': 'Week view of run times' }, strip),
      h('figcaption', {}, `This week in ${r.tz}, starting today. Each mark is a run, solid blocks are hours with more than 20 runs, and the orange line is now.`)));
  }
  if (r.warnings.length) {
    parts.push(h('div', { class: 'alerts', role: 'note' },
      h('h2', { class: 'section-title' }, 'Watch out'),
      h('ul', {}, r.warnings.map((w) => h('li', {}, w)))));
  }
  parts.push(h('div', { class: 'split' },
    h('section', { class: 'runs-col', 'aria-labelledby': 'runs-title' },
      h('h2', { class: 'section-title', id: 'runs-title' }, `Next ${r.runs.length || ''} runs`.replace('  ', ' ')),
      renderRuns(r, now)),
    h('section', { class: 'targets-col', 'aria-labelledby': 'targets-title' },
      h('h2', { class: 'section-title', id: 'targets-title' }, 'In every format'),
      h('ol', { class: 'targets' }, r.conversions.map(renderTarget)))));
  resultsEl.replaceChildren(...parts);
}

// ---------------------------------------------------------------- state

function readParams() {
  const p = new URLSearchParams(location.search);
  const expr = p.get('expr');
  const from = p.get('from');
  const tz = p.get('tz');
  if (expr !== null) exprEl.value = expr;
  if (from && [...formatEl.options].some((o) => o.value === from)) formatEl.value = from;
  tzEl.value = tz && isValidTimeZone(tz) ? tz : browserTimeZone();
}

function writeParams() {
  const p = new URLSearchParams();
  p.set('expr', exprEl.value.trim());
  if (formatEl.value !== 'auto') p.set('from', formatEl.value);
  p.set('tz', tzEl.value.trim());
  history.replaceState(null, '', `${location.pathname}?${p.toString().replace(/%2F/g, '/').replace(/%2A/g, '*')}`);
}

let timer;
function update({ immediate = false } = {}) {
  clearTimeout(timer);
  const run = () => {
    const tz = tzEl.value.trim();
    const tzOk = isValidTimeZone(tz);
    tzEl.setAttribute('aria-invalid', tzOk ? 'false' : 'true');
    const now = Date.now();
    const r = analyze(exprEl.value, { format: formatEl.value, tz: tzOk ? tz : 'UTC', now });
    if (!tzOk && r.ok) r.warnings.unshift(`"${tz}" isn't a known IANA time zone (like Europe/Berlin); showing UTC.`);
    render(r, now);
    resultsEl.setAttribute('aria-busy', 'false');
    writeParams();
  };
  if (immediate) run();
  else timer = setTimeout(run, 160);
}

function fillZones() {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
  if (!zones.includes('UTC')) zones = ['UTC', ...zones];
  const list = $('#tz-list');
  list.replaceChildren(...zones.map((z) => h('option', { value: z })));
}

function renderMoney() {
  const target = FEEDBACK_URL || '#feedback';
  const ext = FEEDBACK_URL && /^https?:/.test(FEEDBACK_URL);
  const linkAttrs = (extra) => ({ href: target, ...(ext ? { rel: 'noopener' } : {}), ...extra });
  const sponsorEl = $('#sponsor');
  if (SPONSOR) {
    sponsorEl.replaceChildren(
      h('p', { class: 'support-title' }, 'Sponsored by ', h('a', { href: SPONSOR.url, rel: 'sponsored noopener' }, SPONSOR.name)),
      SPONSOR.text ? h('p', {}, SPONSOR.text) : null);
  } else {
    sponsorEl.replaceChildren(
      h('p', { class: 'support-title' }, 'Sponsor this tool'),
      h('p', {}, 'One clearly labelled sponsor slot, shown to developers converting schedules. No tracking, no pop-ups.'),
      h('a', linkAttrs({ class: 'support-link' }), 'Ask about sponsoring'));
  }
  $('#monitor').replaceChildren(
    h('p', { class: 'support-title' }, 'Cron jobs fail quietly'),
    h('p', {}, 'We\'re considering CronShift Monitor: heartbeat alerts when a scheduled job doesn\'t check in on time.'),
    h('a', linkAttrs({ class: 'support-link' }), 'Get notified about CronShift Monitor (cron job heartbeat alerts)'));
  const fb = $('#feedback');
  if (FEEDBACK_URL) {
    fb.replaceChildren('Found a wrong conversion or want a format added? ', h('a', { href: FEEDBACK_URL, ...(ext ? { rel: 'noopener' } : {}) }, 'Send feedback'), '.');
  } else {
    fb.replaceChildren('Feedback, sponsorship and Monitor sign-ups: a contact address is coming soon.');
  }
}

// ---------------------------------------------------------------- wire up

fillZones();
readParams();
renderMoney();
exprEl.addEventListener('input', () => update());
formatEl.addEventListener('change', () => update({ immediate: true }));
tzEl.addEventListener('change', () => update({ immediate: true }));
tzEl.addEventListener('input', () => { if (isValidTimeZone(tzEl.value.trim())) update(); });
for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    exprEl.value = chip.dataset.expr;
    formatEl.value = 'auto';
    update({ immediate: true });
    exprEl.focus();
  });
}
$('#share').addEventListener('click', (e) => { writeParams(); copyText(location.href, e.currentTarget); });
update({ immediate: true });
