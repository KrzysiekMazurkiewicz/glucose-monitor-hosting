import { expect, test } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A build exactly like backend/deploy/staging/build-front.sh (VITE_API_MODE=http, same origin, CSRF names) – built here with its own output dir and served on its
 * own port, the API answered by page.route. Neither the "working name" bar nor the "mock API" bar may exist, and no bundled mock may run.
 */
const PORT = Number(process.env.E2E_PORT ?? 4173) + 11;
test.describe.configure({ mode: 'serial' }); // one build + one preview for the whole file
let server: ChildProcess;
let outDir: string;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  outDir = mkdtempSync(join(tmpdir(), 'gh-http-build-'));
  const env = { ...process.env, VITE_API_MODE: 'http', VITE_API_BASE_URL: '', VITE_CSRF_COOKIE: 'gh_csrf', VITE_CSRF_HEADER: 'X-CSRF-Token' };
  const build = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], { env, encoding: 'utf8' });
  expect(build.status, build.stderr + build.stdout).toBe(0);
  server = spawn('npx', ['vite', 'preview', '--outDir', outDir, '--port', String(PORT), '--strictPort'], { env, stdio: 'ignore' });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`http://localhost:${PORT}/`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('preview of the http build did not start');
    await new Promise((r) => setTimeout(r, 300));
  }
});

test.afterAll(() => {
  server?.kill();
  if (outDir) rmSync(outDir, { recursive: true, force: true }); // the build went to a mkdtemp directory of the OS: nothing else removes it
});

const problem = (status: number, code: string) => ({ status, contentType: 'application/problem+json', body: JSON.stringify({ type: `https://glucohost.example/problems/${code}`, title: code, status, code }) });

for (const lang of ['en', 'pl', 'de'] as const) {
  test(`${lang}: build against the real API (/v1, cookie + CSRF) shows no "working name" bar and no "mock API" bar`, async ({ page }) => {
    const calls: string[] = [];
    await page.route('**/v1/**', (route) => {
      const url = new URL(route.request().url());
      calls.push(`${route.request().method()} ${url.pathname}`);
      if (url.pathname === '/v1/auth/csrf') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ csrfToken: 'tok' }) });
      if (url.pathname === '/v1/me') return route.fulfill(problem(401, 'invalid_token'));
      if (url.pathname === '/v1/status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'operational', beta: true, capacity: { total: 10, taken: 1, free: 9 }, instances: { online: 1, offline: 0 } }) });
      return route.fulfill(problem(404, 'not_found'));
    });
    await page.addInitScript((l) => window.localStorage.setItem('gh-lang', l), lang);
    await page.goto(`http://localhost:${PORT}/`);
    await expect(page.getByTestId('site-header')).toBeVisible();
    await expect(page.getByTestId('draft-bar')).toHaveCount(0);
    await expect(page.getByText(/working name|nazwa robocza|Arbeitsname/i)).toHaveCount(0);
    await expect(page.getByText(/mock API|atrapa API|Mock-API/i)).toHaveCount(0);
    await expect(page.getByTestId('mock-menu')).toHaveCount(0); // no demo scenario switcher either
    // the page talks to the real API paths, not to an in-memory mock
    expect(calls.some((c) => c.endsWith('/v1/status') || c.endsWith('/v1/me') || c.endsWith('/v1/auth/csrf'))).toBe(true);
    // header is the first thing at the top of the page
    expect((await page.getByTestId('site-header').boundingBox())!.y).toBe(0);
  });
}

test('the http bundle does not contain the mock API code', () => {
  const assets = readdirSync(join(outDir, 'assets')).filter((f) => f.endsWith('.js'));
  const all = assets.map((f) => readFileSync(join(outDir, 'assets', f), 'utf8')).join('\n');
  expect(all).not.toContain('gh-mock-db-v3');
  expect(readFileSync(join(outDir, 'index.html'), 'utf8')).not.toMatch(/nazwa robocza|working name|Arbeitsname/i);
});
