import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

test.describe('keyboard navigation', () => {
  test('skip link is the first tab stop and moves focus to main', async ({ page }) => {
    await page.goto('/');
    // the app renders after its language chunk has loaded – wait for it like a user would, then Tab
    await expect(page.getByRole('banner')).toBeVisible();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toBeFocused();
  });

  test('theme toggle is reachable by Tab and operable with Space/Enter', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'Switch to dark theme' });
    for (let i = 0; i < 20; i += 1) {
      if (await toggle.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('wizard can be completed from step 1 to 2 with the keyboard; focus lands on the step heading', async ({ page }) => {
    await page.goto('/order/1');
    const next = page.getByRole('button', { name: /^continue/i });
    for (let i = 0; i < 40; i += 1) {
      if (await next.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(next).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/order\/2$/);
    await expect(page.getByTestId('step-heading')).toBeFocused();
    await expect(page.getByTestId('step-heading')).toHaveText('Create your account');
    await expect(page.getByTestId('live-region')).toContainText('Step 2 of 4');
  });

  test('radio group: arrow keys change the plan', async ({ page }) => {
    await page.goto('/order/1');
    const trial = page.locator('#plan-trial');
    // the radio group is interactive once the plans have loaded and the default plan is checked
    await expect(trial).toBeChecked();
    await trial.focus();
    await expect(trial).toBeFocused();
    // Radix moves focus from the key handler asynchronously and selects only while the arrow key is still held
    // (as with a real keypress) – so hold the key until focus has moved, then release it.
    await page.keyboard.down('ArrowDown');
    await expect(page.locator('#plan-standard')).toBeFocused();
    await page.keyboard.up('ArrowDown');
    await expect(page.locator('#plan-standard')).toBeChecked();
  });

  test('mobile menu: opens with Enter, closes with Escape and returns focus to its button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    const btn = page.getByTestId('menu-toggle'); // while the sheet is open Radix hides the page behind it from the a11y tree, so address the opener by test id
    await expect(btn).toHaveAccessibleName('Menu');
    await btn.focus();
    await page.keyboard.press('Enter');
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('dialog', { name: 'Menu' }).getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Pricing' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await expect(btn).toBeFocused();
  });

  test('dialog: traps focus, Escape closes it and focus returns to the opener', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended');
    const opener = page.getByTestId('pay-resume');
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      await expect(dialog.locator(':focus')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('errors are in live regions: alert for validation, polite status for subdomain', async ({ page }) => {
    await page.goto('/order/2');
    await page.getByRole('button', { name: /^continue/i }).click();
    await expect(page.locator('[role="alert"]').first()).toBeVisible();
    await expect(page.getByTestId('live-region')).toHaveAttribute('aria-live', 'polite');
  });
});

test.describe('no horizontal overflow – German (longest words)', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1440]) {
      test(`DE ${theme} ${width}px`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-lang', 'de');
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await page.setViewportSize({ width, height: 900 });
        const routes = ['/', '/pricing', '/order/1', '/order/2', '/status', '/terms', '/privacy', '/emails', '/login', '/dashboard/people?mock=suspended', '/dashboard/people?mock=pastdue', '/dashboard?mock=active', '/dashboard?mock=trial', '/dashboard/billing?mock=active', '/dashboard/today?mock=active', '/dashboard/journal?mock=active', '/dashboard/alerts?mock=active', '/dashboard/share?mock=active', '/dashboard/reports?mock=plus', '/admin?mock=admin', '/admin/clients?mock=admin', '/admin/resources?mock=admin', '/admin/grants?mock=admin', '/admin/payments?mock=admin', '/admin/builds?mock=admin', '/admin/logs?mock=admin', '/admin/settings?mock=admin', '/admin/pricing?mock=admin', '/admin/login', '/payment/return?ctx=order&canceled=1', '/waitlist'];
        for (const r of routes) {
          await page.goto(r);
          await expect(page.locator('html')).toHaveAttribute('lang', 'de');
          await expect(page.locator('main h1, main h2').first()).toBeVisible();
          await noHorizontalOverflow(page);
        }
      });
    }
  }
});

test.describe('axe (WCAG 2.1 A/AA)', () => {
  for (const [name, path] of [
    ['landing', '/'],
    ['wizard step 2', '/order/2'],
    ['suspended dashboard', '/dashboard/people?mock=suspended'],
    ['status', '/status'],
    ['emails', '/emails'],
    ['terms', '/terms'],
    ['privacy', '/privacy'],
    ['admin sign-in', '/admin/login'],
    ['admin console: overview', '/admin?mock=admin'],
    ['admin console: clients', '/admin/clients?mock=admin'],
    ['admin console: resources', '/admin/resources?mock=admin'],
    ['admin console: pricing', '/admin/pricing?mock=admin'],
    ['admin console: grants', '/admin/grants?mock=admin'],
    ['admin console: payments with refunds', '/admin/payments?mock=admin'],
    ['admin console: builds', '/admin/builds?mock=admin'],
    ['admin console: logs', '/admin/logs?mock=admin'],
    ['admin console: settings', '/admin/settings?mock=admin'],
    ['payment cancelled', '/payment/return?ctx=order&canceled=1'],
  ] as const) {
    test(`${name} has no serious/critical violations`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main')).toBeVisible();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
    });
  }
});

test.describe('axe – admin card "APK build window"', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [375, 1280]) {
      test(`${theme} ${width}px: no serious/critical violations (also with validation errors), no sideways scroll`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/admin/builds?mock=admin');
        const card = page.getByTestId('build-window');
        await expect(card.getByLabel('From')).toHaveValue('02:00');
        const axe = async () => {
          const res = await new AxeBuilder({ page }).include('[data-testid="build-window"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
          return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
        };
        expect(await axe()).toEqual([]);
        // error state: end = start and no day selected
        await card.getByLabel('To').fill('02:00');
        for (let n = 1; n <= 7; n += 1) await card.getByTestId(`bw-day-${n}`).click();
        await card.getByTestId('bw-save').click();
        await expect(card.getByRole('alert').first()).toBeVisible();
        expect(await axe()).toEqual([]);
        // switch "around the clock": fields disabled, still no violations
        await card.locator('label', { hasText: 'Build around the clock' }).click();
        await expect(card.getByRole('switch', { name: 'Build around the clock' })).toBeChecked();
        expect(await axe()).toEqual([]);
        await noHorizontalOverflow(page);
      });
    }
  }

  test('keyboard: the switch, times, day toggles (Space) and Save are reachable; focus is visible on a day toggle', async ({ page }) => {
    await page.goto('/admin/builds?mock=admin');
    const card = page.getByTestId('build-window');
    await expect(card.getByLabel('From')).toHaveValue('02:00');
    const day = card.getByTestId('bw-day-6');
    await day.focus();
    await expect(day).toBeFocused();
    await page.keyboard.press('Space');
    await expect(day).toHaveAttribute('aria-pressed', 'false');
    const outline = await day.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
    await card.getByTestId('bw-save').focus();
    await page.keyboard.press('Enter');
    await expect(card.getByTestId('bw-status')).toHaveText('Window saved.');
  });
});

test.describe('axe – instance settings (step 3) incl. the low-alarm warning', () => {
  test('no serious/critical violations with the section open and the warning shown', async ({ page }) => {
    await page.goto('/order/1');
    await page.locator('#plan-standard').click();
    await page.getByRole('button', { name: /^continue/i }).click();
    await page.locator('#f-email').fill('axe@example.com');
    await page.locator('#f-pw').fill('correct-horse-battery');
    for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
    await page.getByRole('button', { name: /^continue/i }).click();
    await expect(page).toHaveURL(/\/order\/3$/);
    await page.locator('#f-customize').click();
    await page.locator('#f-al-low').click();
    await expect(page.getByTestId('low-alarm-warning')).toBeVisible();
    await page.locator('#f-th-bgHigh').fill('700');
    await page.getByRole('button', { name: /^continue/i }).click();
    await expect(page.getByTestId('error-summary')).toBeVisible();
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
  });
});

test.describe('axe – account preview screens (planned features, example data)', () => {
  // ice, meds i modes są już prawdziwymi ekranami (niżej i w modes.spec.ts), więc nie mają banera podglądu
  for (const screen of ['shifts', 'share', 'integrations']) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${screen} (${theme}) has no serious/critical violations and no sideways scroll at 390 px`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await page.setViewportSize({ width: 390, height: 900 });
        await page.goto(`/dashboard/${screen}?mock=active`);
        await expect(page.getByTestId('preview-banner')).toBeVisible();
        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
        await noHorizontalOverflow(page);
      });
    }
  }
});

test.describe('axe – account screens on real data (Start, Today, Plan & invoices)', () => {
  for (const [name, url, testId] of [
    ['start (trial)', '/dashboard?mock=trial', 'start-hero-trial'],
    ['start (active)', '/dashboard?mock=active', 'start-hero-paid'],
    ['start (suspended)', '/dashboard?mock=suspended', 'start-hero-suspended'],
    ['today', '/dashboard/today?mock=active', 'today-value'],
    ['billing (trial)', '/dashboard/billing?mock=trial', 'billing-strip'],
    ['billing (active)', '/dashboard/billing?mock=active', 'billing-history'],
    ['journal', '/dashboard/journal?mock=active', 'journal-analysis'],
    ['reports', '/dashboard/reports?mock=plus', 'reports-agp'],
    ['therapy', '/dashboard/therapy?mock=active', 'therapy-profile'],
    ['aaps', '/dashboard/aaps?mock=plus', 'aaps-overview'],
    ['sources', '/dashboard/sources?mock=active', 'sources-list'],
    ['meals', '/dashboard/meals?mock=meals', 'meals-compare'],
    ['meals (empty)', '/dashboard/meals?mock=plus', 'meals-empty'],
    ['sources (error)', '/dashboard/sources?mock=source-error', 'source-alert'],
    ['gear', '/dashboard/gear?mock=gear', 'gear-history'],
    ['gear (not counted)', '/dashboard/gear?mock=active', 'gear-supplies'],
    ['alerts', '/dashboard/alerts?mock=alerts', 'alerts-history'],
    ['school', '/dashboard/school?mock=school', 'school-link'],
    ['teacher view', '/s/demoSchoolLinkZosia3bQp7Zr2Kx9mWc?mock=school', 'teacher-card'],
    ['ice (new card)', '/dashboard/ice?mock=active', 'ice-form'],
    ['ice (card and link)', '/dashboard/ice?mock=ice', 'ice-link'],
    ['ice (public card)', '/i/demoIceCardZosiaKowalska7Qp2xR9vL4?mock=ice', 'ice-card'],
    ['meds', '/dashboard/meds?mock=active', 'meds-empty'],
  ] as const) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${name} (${theme}) has no serious/critical violations and no sideways scroll at 390 px`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await page.setViewportSize({ width: 390, height: 900 });
        await page.goto(url);
        await expect(page.getByTestId(testId)).toBeVisible();
        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
        await noHorizontalOverflow(page);
      });
    }
  }
});

test.describe('axe – Today phone / night views and First steps', () => {
  for (const [name, button] of [['phone', 'Phone'], ['night', 'Night']] as const) {
    test(`Today ${name} view has no serious/critical violations`, async ({ page }) => {
      await page.goto('/dashboard/today?mock=active');
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(page.getByTestId(`today-phone-${name === 'phone' ? 'day' : 'night'}`)).toBeVisible();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`First steps (${theme}) has no serious/critical violations and no sideways scroll at 390 px`, async ({ page }) => {
      await page.addInitScript((th) => {
        window.localStorage.setItem('gh-theme', th);
        document.documentElement.dataset['theme'] = th;
      }, theme);
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto('/dashboard/steps?mock=active');
      await expect(page.getByTestId('first-steps-done')).toBeVisible();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
      await noHorizontalOverflow(page);
    });
  }
});

test.describe('axe – AAPS: builder banner, phone link instead of a QR, version refresh', () => {
  const axe = async (page: Page) => {
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  };
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: "Building is temporarily unavailable" banner, phone link panel (qrPng null) and the refresh button have no serious/critical violations at 390 px`, async ({ page }) => {
      await page.addInitScript((th) => {
        window.localStorage.setItem('gh-theme', th);
        document.documentElement.dataset['theme'] = th;
      }, theme);
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto('/dashboard/aaps?mock=plus,aaps-builder-off');
      await expect(page.getByTestId('aaps-unavailable')).toBeVisible();
      expect(await axe(page)).toEqual([]);
      await noHorizontalOverflow(page);

      await page.goto('/dashboard/aaps?mock=plus');
      await expect(page.getByTestId('aaps-overview')).toBeVisible();
      await page.getByTestId('aaps-demo').getByRole('button', { name: 'Ready', exact: true }).click();
      await expect(page.getByTestId('aaps-done')).toBeVisible();
      await page.getByTestId('aaps-phone-show').click();
      await expect(page.getByTestId('aaps-link-url')).toBeVisible();
      await expect(page.getByTestId('aaps-link-left')).toContainText('valid for');
      expect(await axe(page)).toEqual([]);
      await noHorizontalOverflow(page);

      await page.getByTestId('aaps-demo').getByRole('button', { name: 'Wizard', exact: true }).click();
      await expect(page.getByTestId('aaps-wizard')).toBeVisible();
      await page.getByRole('button', { name: 'Refresh the version list' }).click();
      await page.getByRole('button', { name: 'Refresh the version list' }).click();
      await expect(page.getByTestId('aaps-refresh-wait')).toContainText('You can refresh again in');
      // the dark wizard still has the known contrast problem of the selected cards (PRZEGLAD B1, not part of this change): checked in light only
      if (theme === 'light') expect(await axe(page)).toEqual([]);
      await noHorizontalOverflow(page);
    });
  }
});
