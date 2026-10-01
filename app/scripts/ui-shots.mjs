/**
 * Header / "three steps" screenshots. Usage: node scripts/ui-shots.mjs <header|steps> <outDir> [--full] [--port 4190]
 * Runs against `vite preview --mode e2e` (build first). header: lang x width x theme; steps: same for the landing "how" section.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const [kind, out] = process.argv.slice(2);
const full = process.argv.includes('--full');
const PORT = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4190;
const BASE = `http://localhost:${PORT}`;
mkdirSync(out, { recursive: true });
const server = await new Promise((res, rej) => {
  const p = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--mode', 'e2e', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = setTimeout(() => rej(new Error('preview did not start')), 30000);
  p.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); res(p); } });
});
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined });
const widths = kind === 'steps' ? (full ? [360, 390, 768, 1024, 1280, 1536] : [390, 1280]) : full ? [360, 390, 768, 1024, 1280, 1536] : [390, 1280];
for (const lang of ['pl', 'en', 'de']) for (const theme of ['light', 'dark']) for (const w of widths) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: w, height: 800 }, locale: lang });
  await ctx.addInitScript(([l, t]) => { localStorage.setItem('gh-lang', l); localStorage.setItem('gh-theme', t); document.documentElement.dataset['theme'] = t; }, [lang, theme]);
  const page = await ctx.newPage();
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const file = resolve(out, `${kind}-${lang}-${w}-${theme}.png`);
  if (kind === 'steps') {
    await page.locator('#how-h').locator('xpath=ancestor::section').screenshot({ path: file });
  } else {
    await page.screenshot({ path: file, clip: { x: 0, y: 0, width: w, height: 260 } });
    if (w <= 1024) { // open menu variant
      const b = page.getByRole('button', { name: /^(menu|menü)$/i });
      if (await b.count()) { await b.click(); await page.waitForTimeout(250); await page.screenshot({ path: resolve(out, `${kind}-${lang}-${w}-${theme}-open.png`), clip: { x: 0, y: 0, width: w, height: 700 } }); }
    }
  }
  await ctx.close();
}
await browser.close();
server.kill();
console.log('done', out);
