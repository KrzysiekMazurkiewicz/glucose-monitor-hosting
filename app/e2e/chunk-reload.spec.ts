import { expect, test } from '@playwright/test';

const STATUS_CHUNK = /\/assets\/StatusPage-[^/]+\.js$/;

/** A tab opened before a deploy asks for a hashed chunk that no longer exists on the server. */
test('missing lazy chunk after a deploy: one automatic reload, then the "new version" screen; its button reloads', async ({ page }) => {
  let documents = 0;
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.resourceType() === 'document') documents += 1;
  });
  await page.goto('/');
  await expect(page.getByRole('contentinfo')).toBeVisible();
  expect(documents).toBe(1);

  await page.route(STATUS_CHUNK, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
  await page.getByRole('contentinfo').getByRole('link', { name: 'Status' }).click();

  const screen = page.getByTestId('error-screen');
  await expect(screen).toBeVisible();
  await expect(screen).toContainText('A new version of this site has been released');
  await expect(page).toHaveURL(/\/status$/);
  expect(documents).toBe(2); // the automatic reload
  expect(await page.evaluate(() => window.sessionStorage.getItem('gh-chunk-reload-at'))).toMatch(/^\d+$/);
  await page.waitForTimeout(1_000);
  expect(documents).toBe(2); // no reload loop while the file is still missing

  await page.unroute(STATUS_CHUNK);
  await page.getByRole('button', { name: 'Reload page' }).click();
  await expect(page.getByTestId('error-screen')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(documents).toBe(3);
});
