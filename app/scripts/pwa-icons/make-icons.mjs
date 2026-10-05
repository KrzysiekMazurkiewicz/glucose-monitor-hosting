// Jednorazowo: renderuje ikony aplikacji (PWA) do app/public z plików SVG obok tego skryptu, przeglądarką z Playwrighta
// (jest już w devDependencies, więc nic nie dochodzi do package.json). PNG-i są w repo; ten skrypt pokazuje, skąd się wzięły.
//   icon.svg             ikona z zaokrąglonymi rogami (purpose "any"): icon-192.png, icon-512.png (przezroczyste rogi)
//   icon-full-bleed.svg  to samo bez zaokrągleń (system sam tnie kształt): icon-maskable-512.png (purpose "maskable"), apple-touch-icon.png
// Kropla mieści się w bezpiecznej strefie ikon maskable (okrąg o średnicy 80% boku), więc osobny wariant z marginesem nie jest potrzebny.
// Użycie (z katalogu app): node scripts/pwa-icons/make-icons.mjs   (opcjonalnie PW_CHROME_PATH=/ścieżka/do/chrome)
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'public');
const JOBS = [
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  ['icon-full-bleed.svg', 'icon-maskable-512.png', 512],
  ['icon-full-bleed.svg', 'apple-touch-icon.png', 180],
];

// jak w playwright.config.ts: PW_CHROME_PATH wskazuje przeglądarkę, gdy pobrana wersja nie pasuje do wersji Playwrighta
const browser = await chromium.launch(process.env.PW_CHROME_PATH ? { executablePath: process.env.PW_CHROME_PATH } : {});
try {
  for (const [src, dst, size] of JOBS) {
    const svg = readFileSync(join(here, src), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent"><style>svg{display:block}</style>${svg}</body></html>`);
    await page.screenshot({ path: join(out, dst), omitBackground: true, type: 'png' });
    await page.close();
    console.log('zapisano', dst, `${size}x${size}`);
  }
} finally {
  await browser.close();
}
