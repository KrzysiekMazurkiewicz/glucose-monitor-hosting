import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/*
 * AAPS: "each person sees only their own keys and builds" (routes by id carry ?subscriptionId=) and the way back from a dead one-time
 * download link (backend 303 → /aaps?download=expired → /dashboard/aaps?download=expired).
 */

const MSG = {
  en: 'The download link has expired or was already used — generate a new one',
  pl: 'Link do pobrania wygasł lub został już użyty — wygeneruj nowy',
  de: 'Der Download-Link ist abgelaufen oder wurde schon benutzt — erzeuge einen neuen',
} as const;

const serious = async (page: Page) => {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
};

test.describe('AAPS – a second person of the same account', () => {
  test('sees an empty state of their own, never the first person\'s build or key', async ({ page }) => {
    await page.goto('/dashboard/aaps?mock=active,second-person');
    await expect(page.getByTestId('aaps-person')).toHaveCount(2);
    await page.getByTestId('aaps-demo').getByRole('button', { name: 'Ready', exact: true }).click();
    await expect(page.getByTestId('aaps-done')).toBeVisible();
    await expect(page.getByTestId('aaps-done')).toContainText('Kasia-cgm');

    await page.getByTestId('aaps-person').filter({ hasText: 'Second-kid' }).click();
    await expect(page.getByTestId('aaps-start')).toBeVisible();
    await expect(page.getByTestId('aaps-done')).toHaveCount(0);
    await expect(page.getByTestId('aaps-overview')).toHaveCount(0);
    await expect(page.getByTestId('aaps')).not.toContainText('Klucz – kasia-cgm');
    await expect(page.getByTestId('aaps-person').filter({ hasText: 'Second-kid' })).toHaveAttribute('aria-pressed', 'true');

    // keys of the second person: none of the first person's
    await page.getByTestId('aaps-demo').getByRole('button', { name: 'Keys & files', exact: true }).click();
    await expect(page.getByTestId('aaps-key-row')).toHaveCount(0);
  });
});

test.describe('AAPS – /aaps?download=expired', () => {
  test('the short address is forwarded to the screen and shows a role="alert" with a button for a new link', async ({ page }) => {
    await page.goto('/aaps?download=expired&mock=active');
    await expect(page).toHaveURL(/\/dashboard\/aaps\?download=expired$/);
    const box = page.getByTestId('aaps-expired-notice');
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute('role', 'alert');
    await expect(box).toContainText(MSG.en);
    await expect(box.getByRole('button', { name: 'Generate a new link' })).toBeVisible();
  });

  for (const lang of ['pl', 'de'] as const) {
    test(`${lang}: message and buttons are translated`, async ({ page }) => {
      await page.addInitScript((l) => window.localStorage.setItem('gh-lang', l), lang);
      await page.goto('/aaps?download=expired&mock=active');
      await expect(page.getByTestId('aaps-expired-notice')).toContainText(MSG[lang]);
      await expect(page.getByTestId('aaps-expired-new')).toBeVisible();
    });
  }

  test('"Generate a new link" shows a fresh link (qrPng null → plain link) and removes the parameter', async ({ page }) => {
    await page.goto('/aaps?download=expired&mock=active');
    await page.getByTestId('aaps-expired-new').click();
    await expect(page.getByTestId('aaps-link-url')).toHaveText(/\/v1\/aaps\/downloads\/[0-9a-f]{64}$/);
    await expect(page.getByTestId('aaps-expired-notice')).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard\/aaps$/);
  });

  test('closing removes the parameter and keeps the notice away after a reload', async ({ page }) => {
    await page.goto('/aaps?download=expired&mock=active');
    await page.getByTestId('aaps-expired-close').click();
    await expect(page.getByTestId('aaps-expired-notice')).toHaveCount(0);
    await expect(page).not.toHaveURL(/download=/);
    await page.reload();
    await expect(page.getByTestId('aaps-overview')).toBeVisible();
    await expect(page.getByTestId('aaps-expired-notice')).toHaveCount(0);
  });

  test('signed out: sign-in first, then straight back to the AAPS screen with the notice', async ({ page }) => {
    await page.goto('/aaps?download=expired&mock=active,session-expired');
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel('E-mail').fill('krzysztof@example.com');
    await page.getByLabel('Password').fill('long-enough-pw');
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page).toHaveURL(/\/dashboard\/aaps\?download=expired$/);
    await expect(page.getByTestId('aaps-expired-notice')).toBeVisible();
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: the notice has no serious/critical axe violations at 390 px and does not overflow`, async ({ page }) => {
      await page.addInitScript((th) => {
        window.localStorage.setItem('gh-theme', th);
        document.documentElement.dataset['theme'] = th;
      }, theme);
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto('/aaps?download=expired&mock=active');
      await expect(page.getByTestId('aaps-expired-new')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await noHorizontalOverflow(page);
    });
  }
});
