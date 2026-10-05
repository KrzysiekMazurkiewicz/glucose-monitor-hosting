// SPIKE: the PRODUCTION bundle (vite build, rolldown) with i18next-icu + legacy adapter, driven by headless Chrome.
// Checks: no raw ICU/legacy syntax leaks into the page text, defaultVariables are filled, <Trans> still renders its link, ICU plural is used.
import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:4199';
const exe = process.env.PW_CHROME_PATH;
const browser = await chromium.launch({ executablePath: exe, headless: true });
const results = [];
const blocked = new Set(); // hermetic: every request that is not 127.0.0.1/localhost is aborted in the browser, so nothing leaves the machine
const bad = /\{\{|\{[a-zA-Z_]+\}|<privacyLink|<billingLink|<supportLink|, plural,|days_count/;
for (const lang of ['en', 'pl', 'de']) {
  const ctx = await browser.newContext({ locale: lang === 'en' ? 'en-GB' : lang });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return route.continue();
    blocked.add(u.host);
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|404|ECONNREFUSED|ERR_FAILED/.test(m.text())) errors.push(`console: ${m.text().slice(0, 160)}`); });
  for (const path of ['/', '/faq', '/order', '/privacy', '/terms', '/waitlist']) {
    await page.goto(`${base}${path}?lang=${lang}`, { waitUntil: 'load' });
    await page.waitForSelector('h1, h2', { timeout: 15000 });
    await page.waitForTimeout(400);
    const text = await page.evaluate(() => document.body.innerText);
    const html = await page.evaluate(() => document.documentElement.lang);
    const mailto = await page.locator('a[href^="mailto:"]').count();
    const leak = text.match(bad);
    results.push({ lang, path, htmlLang: html, chars: text.length, hasBrand: /GlucareHub/.test(text), mailtoLinks: mailto, leak: leak ? leak[0] : null });
  }
  results.push({ lang, errors });
  await ctx.close();
}
await browser.close();
for (const r of results) console.log(JSON.stringify(r));
console.log('external hosts the page tried to reach (all aborted):', [...blocked].join(', ') || '(none)');
const failures = results.filter((r) => r.leak || (r.errors && r.errors.length));
console.log(failures.length ? `SMOKE FAILED: ${failures.length}` : 'SMOKE OK: no leaked ICU/legacy syntax, no page errors');
process.exit(failures.length ? 1 : 0);
