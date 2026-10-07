import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirmEmailDemo, fillWizardToPayment } from './helpers';

/**
 * Builds with VITE_INSTANCE_HOST_SUFFIX / VITE_INSTANCE_BASE_DOMAIN (as the staging build does: `-gh` + xyz-365.com) in the fast e2e mock mode and serves each build on
 * its own port: the wizard preview, the "instance ready" address, the dashboard and the name-length limit (name + suffix ≤ 63) must all follow the variables.
 */
const BASE = Number(process.env.E2E_PORT ?? 4173);
test.describe.configure({ mode: 'serial' });

interface Built { port: number; outDir: string; server?: ChildProcess }
const builds: Record<string, Built> = {
  gh: { port: BASE + 21, outDir: '' },
  long: { port: BASE + 22, outDir: '' },
};
const ENVS: Record<string, Record<string, string>> = {
  gh: { VITE_INSTANCE_HOST_SUFFIX: '-gh', VITE_INSTANCE_BASE_DOMAIN: 'xyz-365.com' },
  long: { VITE_INSTANCE_HOST_SUFFIX: `-${'x'.repeat(29)}`, VITE_INSTANCE_BASE_DOMAIN: 'xyz-365.com' },
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  for (const [name, b] of Object.entries(builds)) {
    b.outDir = mkdtempSync(join(tmpdir(), `gh-suffix-${name}-`));
    const env = { ...process.env, ...ENVS[name] };
    const r = spawnSync('npx', ['vite', 'build', '--mode', 'e2e', '--outDir', b.outDir, '--emptyOutDir'], { env, encoding: 'utf8' });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    b.server = spawn('npx', ['vite', 'preview', '--mode', 'e2e', '--outDir', b.outDir, '--port', String(b.port), '--strictPort'], { env, stdio: 'ignore' });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(`http://localhost:${b.port}/`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`preview ${name} did not start`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});
test.afterAll(() => {
  for (const b of Object.values(builds)) b.server?.kill();
});

async function toStep3(page: Page) {
  await page.goto('/order/1');
  await page.getByRole('button', { name: /^continue/i }).click();
  await page.locator('#f-email').fill('suffix@example.com');
  await page.locator('#f-pw').fill('correct-horse-battery');
  for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
  await page.getByRole('button', { name: /^continue/i }).click();
  await expect(page).toHaveURL(/\/order\/3$/);
}

test.describe('suffix -gh, base domain xyz-365.com', () => {
  test.use({ baseURL: `http://localhost:${BASE + 21}` });
  const host = (s: string) => `${s}-gh.xyz-365.com`;

  test('wizard preview abc-gh.xyz-365.com, summary, ready screen (address from the API) and dashboard show the flat name', async ({ page }) => {
    const sub = await fillWizardToPayment(page, { plan: 'trial', sub: 'abc', host }); // asserts "…abc-gh.xyz-365.com" on step 3
    expect(sub).toBe('abc');
    await expect(page.getByTestId('summary')).toContainText('abc-gh.xyz-365.com');
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page.getByTestId('prov-ready')).toBeVisible();
    await expect(page.getByTestId('instance-url')).toHaveText('https://abc-gh.xyz-365.com');
    await page.getByRole('link', { name: /go to my account|my account/i }).first().click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/dashboard/billing');
    await expect(page.getByText('abc-gh.xyz-365.com').first()).toBeVisible();
  });

  test('step 3: the addon next to the field is "-gh.xyz-365.com" and the live preview reads abc-gh.xyz-365.com', async ({ page }) => {
    await toStep3(page);
    await expect(page.locator('#f-sub').locator('xpath=..')).toContainText('-gh.xyz-365.com');
    await page.locator('#f-sub').fill('abc');
    await expect(page.getByTestId('sub-status')).toContainText('Available: abc-gh.xyz-365.com');
    await expect(page.getByTestId('sub-live')).toContainText('abc-gh.xyz-365.com');
  });

  test('a 40-character name is accepted (40 + 3 ≤ 63): the field limit stays 40', async ({ page }) => {
    const long = 'a'.repeat(40);
    await fillWizardToPayment(page, { plan: 'trial', sub: long, host });
    await expect(page.getByTestId('summary')).toContainText(`${long}-gh.xyz-365.com`);
  });
});

test.describe('very long suffix (30 characters): the name limit shrinks to 33 so that name + suffix ≤ 63', () => {
  test.use({ baseURL: `http://localhost:${BASE + 22}` });

  test('input maxlength 33, hint says 3–33, a 33-character name gives a 63-character label', async ({ page }) => {
    const suffix = ENVS.long!.VITE_INSTANCE_HOST_SUFFIX!;
    await toStep3(page);
    const field = page.locator('#f-sub');
    await expect(field).toHaveAttribute('maxlength', '33');
    await expect(page.locator('#sub-hint')).toHaveText(/3–33/);
    await field.fill('b'.repeat(33));
    await expect(page.getByTestId('sub-status')).toContainText(`${'b'.repeat(33)}${suffix}.xyz-365.com`);
    expect(`${'b'.repeat(33)}${suffix}`.length).toBe(63);
  });
});
