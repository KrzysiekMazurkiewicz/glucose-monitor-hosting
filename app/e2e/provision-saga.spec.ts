import { expect, test } from '@playwright/test';
import { confirmEmailDemo, fillWizardToPayment } from './helpers';

test.describe('provisioning saga (backend: capacity → mongo → container → probe → done | rolling_back → rolled_back)', () => {
  test('failed run ends in the rolled-back banner (via rolling_back); the step list never resets to all-waiting', async ({ page }) => {
    await page.goto('/?mock=provision-fail');
    await fillWizardToPayment(page, { plan: 'trial' });
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page).toHaveURL(/\/provision\/ins_/);
    // record every state of the list from now on
    await page.evaluate(() => {
      const w = window as unknown as { __seen: string[] };
      w.__seen = [];
      const read = () => [...document.querySelectorAll('[data-testid="prov-steps"] li')].map((li) => li.getAttribute('data-status')).join(',');
      new MutationObserver(() => w.__seen.push(read())).observe(document.body, { subtree: true, attributes: true, childList: true });
    });
    await expect(page.getByTestId('prov-failed')).toBeVisible();
    await expect(page.getByTestId('prov-failed')).toContainText(/cleaned up/i);
    await expect(page.getByTestId('prov-rolling-back')).toHaveCount(0);
    const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
    expect(seen.filter((s) => s === 'waiting,waiting,waiting,waiting,waiting')).toHaveLength(0);
    const states = await page.getByTestId('prov-steps').locator('li').evaluateAll((els) => els.map((e) => e.getAttribute('data-status')));
    expect(states.filter((s) => s === 'failed')).toHaveLength(1);
  });
});
