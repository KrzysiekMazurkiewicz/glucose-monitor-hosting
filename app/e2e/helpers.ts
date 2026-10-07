import { expect, type Page } from '@playwright/test';

export const SECRET = 'correct-horse-battery';

let counter = 0;
/** unique, valid, non-reserved subdomain per call (tests run in parallel and each has a fresh browser context anyway) */
export function uniqueSub(prefix = 'e2e'): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`.slice(0, 30);
}

export async function noHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
      message: 'document must not scroll horizontally',
    })
    .toBeLessThanOrEqual(0);
}

export async function mockDb(page: Page): Promise<{ counters: Record<string, number>; subscription?: { status: string; suspensionReason: string | null } | null; flags?: Record<string, unknown> }> {
  return page.evaluate(() => JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{"counters":{}}'));
}

export interface WizardOptions {
  plan?: 'trial' | 'standard';
  currency?: 'PLN' | 'EUR';
  sub?: string;
  /** host shown in the availability message (default: the e2e build's example.test) */
  host?: (sub: string) => string;
}

export async function stepHeadingIs(page: Page, name: string | RegExp): Promise<void> {
  const h = page.getByTestId('step-heading');
  await expect(h).toHaveText(name);
  await expect(h).toBeFocused();
}

/** Drives steps 1–3 and lands on the payment step (4). Uses ids so it is language independent. */
export async function fillWizardToPayment(page: Page, o: WizardOptions = {}): Promise<string> {
  const sub = o.sub ?? uniqueSub();
  // a preceding goto('/?mock=…') stores the scenario during app start and then drops `mock` from the URL;
  // navigating away before that would lose the scenario
  if (page.url().includes('mock=')) await page.waitForURL((u) => !u.searchParams.has('mock'));
  await page.goto('/order/1');
  await expect(page.getByTestId('step-heading')).toBeFocused();
  if (o.currency) await page.getByRole('group', { name: /currency/i }).getByRole('button', { name: o.currency, exact: true }).click();
  if (o.plan && o.plan !== 'trial') await page.locator(`#plan-${o.plan}`).click();
  await page.getByRole('button', { name: /^continue/i }).click();
  await expect(page).toHaveURL(/\/order\/2$/);
  await expect(page.getByTestId('step-heading')).toBeFocused();

  await page.locator('#f-email').fill(`${sub}@example.com`);
  await page.locator('#f-pw').fill(SECRET);
  for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
  await page.getByRole('button', { name: /^continue/i }).click();
  await expect(page).toHaveURL(/\/order\/3$/);
  await expect(page.getByTestId('step-heading')).toBeFocused();

  await page.locator('#f-sub').fill(sub);
  await expect(page.getByTestId('sub-status')).toContainText((o.host ?? ((x: string) => `${x}.example.test`))(sub));
  await page.locator('#f-sec').fill(SECRET);
  await page.getByRole('button', { name: /^continue/i }).click();
  await expect(page).toHaveURL(/\/order\/4$/);
  await expect(page.getByTestId('step-heading')).toBeFocused();
  return sub;
}

/** a new account waits in the payment step for the e-mail confirmation (AUD-001): the demo build "clicks" the link from the e-mail and the step continues to payment */
export async function confirmEmailDemo(page: Page): Promise<void> {
  await page.getByTestId('email-check-demo').click();
}
