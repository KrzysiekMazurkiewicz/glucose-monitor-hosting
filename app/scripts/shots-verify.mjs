/**
 * Screenshots of the magic-link verification screen → screens/verify-<state>-<lang>-<theme>.png
 * Runs against `vite preview --mode e2e` (mock API). Usage: node scripts/shots-verify.mjs [--port 4182]
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4182;
const OUT = resolve('screens');
mkdirSync(OUT, { recursive: true });
const server = await new Promise((res, rej) => {
  const p = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--mode', 'e2e', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = setTimeout(() => rej(new Error('preview did not start')), 30000);
  p.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); res(p); } });
  p.on('exit', (c) => rej(new Error(`preview exited ${c}`)));
});
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined });
const STATES = [
  ['expired', '/#/auth/verify?token=expired', '[data-testid=verify-error]'],
  ['used', '/#/auth/verify?token=used', '[data-testid=verify-error]'],
  ['invalid', '/#/auth/verify?token=invalid', '[data-testid=verify-error]'],
  ['missing', '/#/auth/verify', '[data-testid=verify-error]'],
  ['network', '/#/auth/verify?token=demo-token-1234&mock=offline', '[data-testid=verify-error]'],
  ['loading', '/#/auth/verify?token=demo-token-1234&mock=slow', '[data-testid=verify-loading]'],
];
try {
  for (const lang of ['pl', 'en', 'de']) {
    for (const theme of ['light', 'dark']) {
      for (const [name, url, wait] of STATES) {
        const ctx = await browser.newContext({ baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 720 }, locale: lang });
        await ctx.addInitScript(([l, t]) => { window.localStorage.setItem('gh-lang', l); window.localStorage.setItem('gh-theme', t); }, [lang, theme]);
        const page = await ctx.newPage();
        await page.goto(url);
        await page.locator(wait).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: resolve(OUT, `verify-${name}-${lang}-${theme}.png`) });
        console.log('shot', `verify-${name}-${lang}-${theme}.png`);
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
  server.kill();
}
