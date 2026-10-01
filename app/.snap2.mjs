import { chromium } from '@playwright/test';
const [,, out, path, w, theme, y, h] = process.argv;
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const p = await b.newPage({ viewport: { width: Number(w), height: 900 }, colorScheme: theme || 'light' });
await p.goto('http://localhost:4200' + path); await p.waitForTimeout(900);
await p.screenshot({ path: out, fullPage: true, clip: { x: 0, y: Number(y), width: Number(w), height: Number(h) } });
await b.close();
