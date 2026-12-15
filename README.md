# CronShift

A free, browser-only schedule translator for developers. Paste a schedule in one
format and get:

- a plain-English explanation,
- the next 10 run times in any IANA time zone (default: the browser's), plus a 7-day view,
- conversions to every other format with copy-paste snippets, each marked
  **Exact**, **Needs a guard**, **Approximate** or **Not possible**, with the reason.

Inputs: standard 5-field cron (incl. `@hourly`…`@annually`, `@reboot`, names,
`CRON_TZ=`), Quartz (6/7 fields, `?` `L` `W` `#`), AWS EventBridge (`cron(…)`,
`rate(…)`), systemd `OnCalendar=`. Outputs: crontab, Kubernetes CronJob, GitHub
Actions, systemd `.timer`, EventBridge (Scheduler and rules), Quartz, Vercel,
Cloudflare Workers.

Warnings cover lossy conversions (seconds, years, `L`/`W`/`#`, day-of-month OR
day-of-week), UTC-only targets (shifted expression plus the DST drift date and
the other-offset version), DST gaps/repeats in the next year, GitHub's 5-minute
minimum, and cron's `*/n` day-field portability trap. If a conversion can't be
exact, CronShift says so and shows the closest correct option or nothing.

## Who it's for

Developers and ops people moving jobs between crontab, systemd, Kubernetes,
GitHub Actions and cloud schedulers, or checking "when will this actually run?"
across time zones and DST.

## Run locally

```sh
cd products/cronshift
python3 -m http.server 8080   # then open http://localhost:8080/
```

ES modules need to be served over HTTP; opening `index.html` from disk won't run the app.
The URL is shareable: `/?expr=*/15%209-17%20*%20*%201-5&from=cron&tz=America/New_York`
(`from` is `auto|cron|quartz|eventbridge|systemd`).

## Test

```sh
node --test          # or: npm test
```

No dependencies. The tests cover the parsers (edge cases and error messages),
next runs across DST in America/New_York and Europe/Berlin, Quartz specials,
round trips (every exact conversion parsed back gives the same run times), UTC
shifting, and static-site checks (sitemap, meta tags, no network requests).

## Regenerate the guide pages

```sh
node scripts/build-pages.mjs
```

Writes `pages/*/index.html`, `pages/index.html`, `sitemap.xml` and `robots.txt`,
and stamps `SITE_URL` into `index.html` (elements with `data-site-url`) and the
guide list. Commit the output. Page content lives in the `PAGES` array in
the script; expressions and conversion tables come from `lib/`, so they match
the tool.

`og.png` is rendered from `scripts/og-card.html`:
`chromium --headless=new --hide-scrollbars --window-size=1200,630 --screenshot=og.png scripts/og-card.html`

## Layout

| Path | What |
|---|---|
| `index.html`, `styles.css`, `app.js` | The tool (no build step) |
| `config.js` | `SITE_URL`, `FEEDBACK_URL`, `SPONSOR` |
| `lib/` | Pure ES modules: `parse*.js`, `model.js`, `tz.js` (Intl-based zone math), `next.js`, `explain.js`, `convert.js`, `index.js` (`analyze()`) |
| `test/` | `node --test` suites |
| `scripts/` | Page generator and OG card source |
| `pages/`, `sitemap.xml`, `robots.txt`, `og.png` | Generated, committed |

## Semantics CronShift picks (documented so they can be challenged)

- Next runs are every real instant whose local wall time matches. A time skipped
  by DST produces no run; a repeated time produces two (flagged "twice").
  Schedulers differ, and the DST warnings say so.
- Cron day fields follow Vixie/cronie: a field starting with `*` (even `*/2`)
  is unrestricted, and day-of-month and day-of-week are ORed only when both are
  restricted. Generated cron never uses `*/n` in a day field when the other one is
  restricted, so the output means the same thing everywhere.
- Quartz `nW` doesn't cross month boundaries; `31W` skips months without a 31st.
- `rate()` runs are shown as if the rule were created now.
