/**
 * Layout + contrast audit against the production build served by `vite preview` (mock API).
 *  - horizontal overflow: documentElement.scrollWidth <= clientWidth (and reports the widest offenders)
 *  - WCAG 2.1 AA text contrast (4.5:1, 3:1 for large text) computed from rendered colours
 *  - axe-core (wcag2a/aa, 21a/aa) serious+critical
 * Matrix: routes × lang (pl,en,de) × theme (light,dark) × width (390,1440).
 * Usage: node scripts/audit.mjs [--quick] [--port 4180]
 */
import { chromium } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const PORT = Number(args[args.indexOf('--port') + 1]) || 4180;
const BASE = `http://localhost:${PORT}`;

const ROUTES = [
  '/', '/pricing', '/migrate', '/pl', '/de/migrate', '/order/1', '/order/2', '/order/3', '/order/4', '/status', '/terms', '/privacy', '/emails', '/login',
  '/dashboard?mock=active', '/dashboard?mock=pastdue', '/dashboard?mock=suspended', '/dashboard?mock=suspended-admin', '/dashboard?mock=empty',
  '/dashboard?mock=trial', '/dashboard?mock=canceled', '/admin?mock=admin', '/waitlist', '/provision/ins_missing',
  // back from Stripe: "Confirming your payment" (held, so the state is stable) and the timeout message with the refresh button
  '/payment/return?ctx=renewal&mock=confirming,confirm-hold',
  '/payment/return?ctx=renewal&mock=confirming,confirm-hold&t=timeout',
];
/** routes that need a specific element before measuring (the timeout state appears after VITE_CONFIRM_TIMEOUT_MS) */
const WAIT_FOR = { '/payment/return?ctx=renewal&mock=confirming,confirm-hold&t=timeout': '[data-testid="confirm-timeout"]', '/payment/return?ctx=renewal&mock=confirming,confirm-hold': '[data-testid="confirming"]' };
const LANGS = QUICK ? ['de'] : ['pl', 'en', 'de'];
const THEMES = ['light', 'dark'];
const WIDTHS = [390, 1440];

function startServer() {
  return new Promise((resolve, reject) => {
    // vite directly (not via npx): server.kill() must reach the server itself, or a failed run leaves the port taken
    const p = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--mode', 'e2e', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => reject(new Error('preview server did not start')), 30000);
    p.stdout.on('data', (d) => {
      if (String(d).includes(String(PORT))) {
        clearTimeout(t);
        resolve(p);
      }
    });
    p.on('exit', (c) => reject(new Error(`preview exited ${c}`)));
  });
}

/** executed in the page: returns low-contrast text nodes */
function contrastInPage() {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  cv.canvas.width = cv.canvas.height = 1;
  const parse = (c) => {
    cv.clearRect(0, 0, 1, 1);
    cv.fillStyle = '#000';
    cv.fillStyle = c;
    cv.fillRect(0, 0, 1, 1);
    const d = cv.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const over = (top, bottom) => {
    const a = top[3];
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  };
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      const c = parse(cs.backgroundColor);
      if (c[3] > 0) stack.push(c);
      if (c[3] >= 1) break;
    }
    let base = parse(getComputedStyle(document.body).backgroundColor);
    if (base[3] < 1) base = [255, 255, 255, 1];
    for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
    return base;
  };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const txt = n.nodeValue.trim();
    if (!txt) continue;
    const el = n.parentElement;
    if (!el || seen.has(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    if (el.closest('[aria-hidden="true"], .sr-only, script, style, noscript')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (el.closest('[disabled], [aria-disabled="true"]')) continue; // WCAG exempts inactive components
    seen.add(el);
    const bg = bgOf(el);
    let fg = parse(cs.color);
    fg = over(fg, bg);
    const L1 = lum(fg), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const need = large ? 3 : 4.5;
    if (ratio < need) out.push({ text: txt.slice(0, 40), ratio: Math.round(ratio * 100) / 100, need, fg: cs.color, bg: cs.backgroundColor, tag: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') });
  }
  window.__textChecked = (window.__textChecked || 0) + seen.size;
  return out;
}

function overflowInPage() {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const offenders = [];
  if (de.scrollWidth > vw) {
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed') continue;
        // content inside a scroll container that clips it is not page overflow
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') {
            const ar = a.getBoundingClientRect();
            if (ar.right <= vw + 1 && ar.left >= -1) { clipped = true; break; }
          }
        }
        if (clipped) continue;
        offenders.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).split(' ').slice(0, 2).join('.')} right=${Math.round(r.right)} w=${Math.round(r.width)} "${(el.textContent || '').trim().slice(0, 30)}"`);
      }
    }
  }
  return { scrollWidth: de.scrollWidth, clientWidth: vw, offenders: offenders.slice(0, 6) };
}

const server = await startServer();
for (const sig of ['exit', 'SIGINT', 'SIGTERM', 'SIGPIPE']) process.on(sig, () => server.kill());
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined });
const results = [];
let pages = 0;
// self-test: the detector must flag known-bad colours and pass known-good ones, otherwise "0 issues" means nothing
{
  const page = await browser.newPage();
  await page.setContent('<body style="background:#fff"><main><p id="bad" style="color:#999">low</p><p id="good" style="color:#111">fine</p><p id="big" style="color:#888;font-size:30px">large 3:1</p></main></body>');
  const found = await page.evaluate(contrastInPage);
  await page.close();
  const texts = found.map((f) => f.text);
  if (!texts.includes('low') || texts.includes('fine') || texts.includes('large 3:1')) {
    console.error('contrast self-test FAILED', found);
    await browser.close();
    server.kill();
    process.exit(2);
  }
  console.log('contrast detector self-test ok');
}
let textNodesChecked = 0;
try {
  for (const lang of LANGS) for (const theme of THEMES) for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: lang });
    await ctx.addInitScript(([l, t]) => {
      window.localStorage.setItem('gh-lang', l);
      window.localStorage.setItem('gh-theme', t);
      document.documentElement.dataset['theme'] = t;
    }, [lang, theme]);
    const page = await ctx.newPage();
    for (const route of ROUTES) {
      await page.goto(BASE + route);
      await page.locator('main').waitFor();
      // pages are lazy chunks: measure the page, not the loading skeleton shown while its chunk downloads
      await page.locator('[data-testid="page-loading"]').waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
      if (WAIT_FOR[route]) await page.locator(WAIT_FOR[route]).waitFor({ timeout: 10000 });
      // settle: network idle + no skeletons/spinners that change layout
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && !document.querySelector('[data-testid="dash-loading"]'), null, { timeout: 8000 }).catch(() => undefined);
      await page.evaluate(() => document.fonts.ready);
      pages += 1;
      const ov = await page.evaluate(overflowInPage);
      const ct = await page.evaluate(contrastInPage);
      textNodesChecked += await page.evaluate(() => { const n = window.__textChecked || 0; window.__textChecked = 0; return n; });
      const row = { route, lang, theme, width, overflow: ov.scrollWidth > ov.clientWidth ? ov : null, contrast: ct };
      if (!QUICK && lang === 'en' && theme === 'light' && width === 1440 || (!QUICK && route.startsWith('/dashboard?mock=suspended') && theme === 'dark') || (!QUICK && route.startsWith('/payment/return') && theme === 'dark')) {
        const ax = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        row.axe = ax.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
      }
      results.push(row);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}

const bad = results.filter((r) => r.overflow || r.contrast.length || (r.axe && r.axe.length));
mkdirSync('screens', { recursive: true });
writeFileSync('audit-report.json', JSON.stringify({ pages, issues: bad.length, results: bad }, null, 2));
for (const r of bad) {
  const tag = `${r.lang}/${r.theme}/${r.width} ${r.route}`;
  if (r.overflow) console.log(`OVERFLOW ${tag}: scrollWidth ${r.overflow.scrollWidth} > ${r.overflow.clientWidth}\n   ${r.overflow.offenders.join('\n   ')}`);
  for (const c of r.contrast.slice(0, 4)) console.log(`CONTRAST ${tag}: ${c.ratio} < ${c.need} "${c.text}" ${c.tag} fg=${c.fg} bg=${c.bg}`);
  for (const a of r.axe ?? []) console.log(`AXE ${tag}: ${a.id} (${a.impact}) ${a.nodes.join(' | ')}`);
}
console.log(`\nText elements measured for contrast: ${textNodesChecked}`);
console.log(`Audited ${pages} page renders (${ROUTES.length} routes × ${LANGS.length} langs × ${THEMES.length} themes × ${WIDTHS.length} widths). Pages with issues: ${bad.length}`);
process.exit(bad.length ? 1 : 0);
