import { expect, test, type Page } from '@playwright/test';
import { confirmEmailDemo, SECRET, uniqueSub } from './helpers';

/** to step 3 (Standard plan, EUR); `lang` is applied through ?lang= on the first URL */
async function toStep3(page: Page, lang = 'en'): Promise<string> {
  const sub = uniqueSub('is');
  await page.goto(`/order/1?lang=${lang}`);
  await page.locator('#plan-standard').click();
  await page.getByTestId('step-heading').waitFor();
  await page.getByRole('button', { name: /^(continue|dalej|weiter)/i }).click();
  await page.locator('#f-email').fill(`${sub}@example.com`);
  await page.locator('#f-pw').fill(SECRET);
  for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
  await page.getByRole('button', { name: /^(continue|dalej|weiter)/i }).click();
  await expect(page).toHaveURL(/\/order\/3$/);
  await page.locator('#f-sub').fill(sub);
  await expect(page.getByTestId('sub-status')).toContainText(`${sub}.`);
  await page.locator('#f-sec').fill(SECRET);
  return sub;
}
const next = (page: Page) => page.getByRole('button', { name: /^(continue|dalej|weiter)/i });

test.describe('instance settings (step 3)', () => {
  test('optional section, thresholds convert with the unit and are sent in ONE unit', async ({ page }) => {
    await toStep3(page);
    await expect(page.getByTestId('is-panel')).toHaveCount(0);
    await page.locator('#f-customize').click();
    await expect(page.getByTestId('is-panel')).toBeVisible();
    const vals = async () => [await page.locator('#f-th-bgLow').inputValue(), await page.locator('#f-th-bgTargetBottom').inputValue(), await page.locator('#f-th-bgTargetTop').inputValue(), await page.locator('#f-th-bgHigh').inputValue()];
    expect(await vals()).toEqual(['55', '80', '180', '260']);
    await page.locator('#units-mmol').click();
    expect(await vals()).toEqual(['3.1', '4.4', '10.0', '14.4']);
    await expect(page.getByTestId('th-units-note')).toContainText('mmol/L');
    await page.locator('#units-mgdl').click();
    expect(await vals()).toEqual(['55', '80', '180', '260']);
    await page.locator('#units-mmol').click();
    // 40 mmol/L is neither in the range (≤ 33.3) nor a mg/dL value → out_of_range message at THAT field
    await page.locator('#f-th-bgHigh').fill('40');
    await next(page).click();
    await expect(page.locator('#f-th-bgHigh')).toBeFocused();
    await expect(page.locator('#f-th-bgHigh')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#f-th-bgHigh-err')).toContainText(/between 6\.7 and 33\.3 mmol\/L/);
    // 180 mmol/L = a mg/dL value → wrong_units
    await page.locator('#f-th-bgHigh').fill('14.4');
    await page.locator('#f-th-bgTargetTop').fill('180');
    await next(page).click();
    await expect(page.locator('#f-th-bgTargetTop-err')).toContainText(/looks like mg\/dL, but mmol\/L is selected/);
    // wrong order → threshold_order at the first threshold
    await page.locator('#f-th-bgTargetTop').fill('10');
    await page.locator('#f-th-bgLow').fill('5');
    await next(page).click();
    await expect(page.locator('#f-th-bgLow-err')).toContainText(/Thresholds must increase/);
    await page.locator('#f-th-bgLow').fill('3.1');
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/4$/);
  });

  test('bgTargetTop 16.6 mmol/L without bgHigh: threshold_order at the EMPTY bgHigh (Nightscout default 14.4 mmol/L) before any request; the default is shown as placeholder/hint', async ({ page }) => {
    await toStep3(page);
    await page.locator('#f-customize').click();
    await page.locator('#units-mmol').click();
    await page.locator('#f-th-bgHigh').fill('');
    await expect(page.locator('#f-th-bgHigh')).toHaveAttribute('placeholder', '14.4');
    await expect(page.getByTestId('th-default-bgHigh')).toHaveText('Empty = Nightscout default: 14.4 mmol/L.');
    let checkouts = 0;
    page.on('request', (r) => { if (/checkout/.test(r.url()) && r.method() === 'POST') checkouts += 1; });
    await page.locator('#f-th-bgTargetTop').fill('16.6');
    await expect(page.locator('#f-th-bgHigh-err')).toContainText(/“Urgent high” is empty, so Nightscout would use its default 14\.4 mmol\/L/);
    await expect(page.locator('#f-th-bgHigh')).toHaveAttribute('aria-invalid', 'true');
    await page.screenshot({ path: 'screens/e2e-threshold-default.png', fullPage: true });
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/3$/);
    await expect(page.locator('#f-th-bgHigh')).toBeFocused();
    expect(checkouts).toBe(0);
    await page.locator('#f-th-bgHigh').fill('20');
    await expect(page.locator('#f-th-bgHigh')).not.toHaveAttribute('aria-invalid', 'true');
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/4$/);
  });

  test('turning the low-glucose alarm off: warning (role=alert) + explicit confirmation, keyboard operable; no confirmation → no step 4', async ({ page }) => {
    await toStep3(page);
    await page.locator('#f-customize').click();
    await page.locator('#f-al-low').click();
    const warning = page.getByTestId('low-alarm-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute('role', 'alert');
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/3$/);
    await expect(page.locator('#c-lowalarm')).toBeFocused();
    await expect(page.locator('#c-lowalarm')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('error-summary')).toContainText(/Confirm that you want to turn the low-glucose alarm off/);
    await page.keyboard.press('Space');
    await expect(page.locator('#c-lowalarm')).toBeChecked();
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/4$/);
  });

  test('timeago: warn must be lower than urgent (defaults 15 / 30 for an empty field)', async ({ page }) => {
    await toStep3(page);
    await page.locator('#f-customize').click();
    await page.locator('#f-ta-warn-mins').fill('60');
    await next(page).click();
    await expect(page.locator('#f-ta-warn-mins')).toBeFocused();
    await expect(page.locator('#f-ta-warn-mins-err')).toContainText(/\(60 min\).*\(30 min\)/);
    await page.locator('#f-ta-urgent-mins').fill('90');
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/4$/);
  });

  test('the request carries instanceSettings in the unit of `units` (mmol) – checked in the mock database', async ({ page }) => {
    await toStep3(page);
    await page.locator('#f-customize').click();
    await page.locator('#units-mmol').click();
    await page.locator('#f-th-bgHigh').fill('13.5');
    await page.locator('#f-al-high').click(); // a HIGH alarm off needs no confirmation
    await next(page).click();
    await expect(page).toHaveURL(/\/order\/4$/);
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    // the mock adapter lives in the page, so the accepted request is visible in its (sessionStorage) database
    const db = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}'));
    const sent = db.instance.settings.instanceSettings;
    expect(sent).toMatchObject({ units: 'mmol', bgLow: 3.1, bgTargetBottom: 4.4, bgTargetTop: 10, bgHigh: 13.5, alarmHigh: false, alarmLow: true });
    expect(db.instance.settings.units).toBe('mmol');
    expect(db.counters.alarmAudits).toBe(0);
  });

  for (const [lang, headline] of [['pl', 'Ustawienia instancji'], ['de', 'Instanz-Einstellungen'], ['en', 'Instance settings']] as const) {
    test(`${lang}: section, alarm warning and field errors are translated`, async ({ page }) => {
      await toStep3(page, lang);
      await expect(page.getByTestId('instance-settings')).toContainText(headline);
      await page.locator('#f-customize').click();
      await page.locator('#f-al-low').click();
      await expect(page.getByTestId('low-alarm-warning')).toBeVisible();
      await page.locator('#c-lowalarm').click();
      await page.locator('#f-th-bgHigh').fill('700');
      await page.locator('#f-ta-warn-mins').fill('60');
      await next(page).click();
      const msgs = await page.getByTestId('error-summary').innerText();
      expect(msgs).not.toMatch(/is_err_|problem_/);
      await expect(page.locator('#f-th-bgHigh-err')).toContainText(lang === 'pl' ? /musi mieścić się w przedziale 120–600 mg\/dL/ : lang === 'de' ? /muss zwischen 120 und 600 mg\/dL liegen/ : /must be between 120 and 600 mg\/dL/);
      await expect(page.locator('#f-ta-warn-mins-err')).toContainText(lang === 'pl' ? /musi być wcześniej niż alarm pilny/ : lang === 'de' ? /muss vor dem dringenden Alarm \(30 Min\.\) kommen/ : /must come before the urgent alarm/);
    });
  }
});
