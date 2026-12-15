// Site configuration. Owner decisions live here; see STATUS.md "Launch checklist".
// Used by the browser app (app.js) and by scripts/build-pages.mjs.

// Public origin, no trailing slash. Used for canonical URLs, Open Graph, sitemap.xml, robots.txt.
// After changing it, run: node scripts/build-pages.mjs
export const SITE_URL = 'https://boxed-dev.github.io/cronshift';

// Where feedback, sponsor enquiries and "notify me" interest go
// (a mailto: link or a form URL). null = show "contact coming soon".
export const FEEDBACK_URL = 'https://github.com/boxed-dev/cronshift/issues/new';

// Paid sponsor slot. null = show the "Sponsor this tool" box instead.
// Example: { name: 'Acme', url: 'https://acme.example/?ref=cronshift', text: 'Acme runs your jobs on time.' }
export const SPONSOR = null;
