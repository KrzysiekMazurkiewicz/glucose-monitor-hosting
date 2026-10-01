import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

const LANGS = ['en', 'pl', 'de'] as const;
const WIDTHS = [390, 768, 1280] as const;
const PAGES = ['/', '/pricing', '/status', '/order/1', '/login'] as const;

async function open(page: Page, lang: string, width: number, path: string, theme = 'light') {
  await page.addInitScript(([l, t]) => {
    window.localStorage.setItem('gh-lang', l!);
    window.localStorage.setItem('gh-theme', t!);
    document.documentElement.dataset['theme'] = t!;
  }, [lang, theme]);
  await page.setViewportSize({ width, height: 800 });
  await page.goto(path);
  await expect(page.getByTestId('site-header')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test.describe('header layout: one line, no overflow, in every language', () => {
  for (const width of WIDTHS) {
    test(`header height is identical for en/pl/de at ${width}px and nothing leaves the viewport`, async ({ browser }) => {
      const heights: Record<string, number> = {};
      const controls: Record<string, { x: number; w: number }[]> = {};
      for (const lang of LANGS) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await open(page, lang, width, '/');
        const header = page.getByTestId('site-header');
        heights[lang] = (await header.boundingBox())!.height;
        await noHorizontalOverflow(page);

        // every visible element of the bar sits inside the viewport and on ONE line (same vertical band as the bar content row)
        const report = await header.evaluate((el) => {
          const row = el.firstElementChild as HTMLElement;
          const r = row.getBoundingClientRect();
          const bad: string[] = [];
          for (const n of row.querySelectorAll<HTMLElement>('a, button, span, nav')) {
            const b = n.getBoundingClientRect();
            if (b.width === 0 || b.height === 0) continue;
            const cs = getComputedStyle(n);
            if (cs.position === 'fixed' || n.closest('.sr-only')) continue;
            if (b.right > window.innerWidth + 0.5 || b.left < -0.5) bad.push(`outside: ${n.tagName} ${n.textContent?.slice(0, 20)}`);
            if (b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5) bad.push(`wraps: ${n.tagName} ${n.textContent?.slice(0, 20)} ${Math.round(b.top)}-${Math.round(b.bottom)}`);
          }
          return { bad, scroll: row.scrollWidth - row.clientWidth };
        });
        expect(report.bad, `${lang}@${width}`).toEqual([]);
        expect(report.scroll).toBeLessThanOrEqual(0);

        // touch targets ≥ 44 px for everything interactive in the bar
        const small = await header.evaluate((el) =>
          [...el.querySelectorAll<HTMLElement>('a[href], button')]
            .filter((n) => n.getBoundingClientRect().width > 0 && !n.closest('.sr-only') && n.getAttribute('aria-label')?.includes('–') !== true)
            .map((n) => ({ t: n.textContent?.trim() || n.getAttribute('aria-label'), w: n.getBoundingClientRect().width, h: n.getBoundingClientRect().height }))
            .filter((n) => n.h < 43.5 || n.w < 43.5),
        );
        expect(small, `${lang}@${width} touch targets`).toEqual([]);

        controls[lang] = await page.getByTestId('lang-switch').evaluateAll((els) => els.map((e) => ({ x: e.getBoundingClientRect().x, w: e.getBoundingClientRect().width })));
        await ctx.close();
      }
      expect(new Set(Object.values(heights)).size, JSON.stringify(heights)).toBe(1);
      // the language control does not move or resize when the language changes
      expect(controls['pl']).toEqual(controls['en']);
      expect(controls['de']).toEqual(controls['en']);
    });
  }

  for (const lang of LANGS) {
    test(`${lang}: header stays one line (fixed height) and the page does not scroll sideways on key pages, light + dark`, async ({ browser }) => {
      for (const width of [360, 390, 768, 1024, 1280, 1536]) {
        for (const theme of ['light', 'dark']) {
          const ctx = await browser.newContext();
          const page = await ctx.newPage();
          await open(page, lang, width, '/', theme);
          expect((await page.getByTestId('site-header').boundingBox())!.height, `${lang}@${width}`).toBe(65);
          await noHorizontalOverflow(page);
          await ctx.close();
        }
      }
    });
  }

  test('other pages (pricing, status, wizard, login) do not scroll sideways in any language at 390 and 1280', async ({ browser }) => {
    for (const lang of LANGS) {
      for (const width of [390, 1280]) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        for (const path of PAGES) {
          await open(page, lang, width, path);
          await noHorizontalOverflow(page);
        }
        await ctx.close();
      }
    }
  });

  test('language dropdown: compact code in the bar, full names in the list, switching translates the page', async ({ page }) => {
    await open(page, 'en', 1280, '/');
    const sw = page.getByTestId('lang-switch');
    await expect(sw).toContainText('en');
    await expect(sw).toHaveAttribute('aria-label', /Language: English/);
    await sw.click();
    await expect(page.getByRole('menuitemradio', { name: /Polski/ })).toBeVisible();
    await expect(page.getByRole('menuitemradio', { name: /Deutsch/ })).toBeVisible();
    await page.getByTestId('lang-option-de').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(sw).toContainText('de');
    await expect(sw).toHaveAttribute('aria-label', /Sprache: Deutsch/);
    await expect(page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('link', { name: 'Preise' })).toBeVisible();
  });

  test('mobile sheet: hamburger opens a dialog with the navigation, Esc closes it and returns focus, aria-label is translated', async ({ page }) => {
    await open(page, 'pl', 390, '/');
    const btn = page.getByTestId('menu-toggle');
    await expect(btn).toHaveAttribute('aria-label', 'Menu');
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('link', { name: 'Cennik' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Zamknij' })).toBeVisible();
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab');
      await expect(sheet.locator(':focus')).toHaveCount(1); // focus trap
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(btn).toBeFocused();
    await noHorizontalOverflow(page);
  });
});


test.describe('narrow phones (300–360 px): no sideways scroll, menu button always reachable', () => {
  for (const lang of LANGS) {
    test(`${lang}: 300/320/340/360 px – no horizontal scroll, header controls inside the viewport, menu button focusable with a visible ring`, async ({ browser }) => {
      for (const width of [300, 320, 340, 360]) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await open(page, lang, width, '/');
        await noHorizontalOverflow(page);
        const header = page.getByTestId('site-header');
        expect((await header.boundingBox())!.height, `${lang}@${width} one-line bar`).toBe(65);
        const menu = (await page.getByTestId('menu-toggle').boundingBox())!;
        const sw = (await page.getByTestId('lang-switch').boundingBox())!;
        const logo = (await header.locator('a[href="/"]').first().boundingBox())!;
        for (const [name, b] of [['menu', menu], ['lang', sw], ['logo', logo]] as const) {
          expect(b.x, `${lang}@${width} ${name} left`).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, `${lang}@${width} ${name} right`).toBeLessThanOrEqual(width);
        }
        expect(menu.width).toBeGreaterThanOrEqual(44);
        expect(menu.height).toBeGreaterThanOrEqual(44);
        // the groups do not touch each other
        expect(sw.x - (logo.x + logo.width), `${lang}@${width} logo→lang gap`).toBeGreaterThanOrEqual(4);
        expect(menu.x - (sw.x + sw.width), `${lang}@${width} lang→menu gap`).toBeGreaterThanOrEqual(2);
        // keyboard focus: the ring (outline) of the menu button is fully visible
        await page.getByTestId('menu-toggle').focus();
        await page.keyboard.press('Shift+Tab'); // away and back to get :focus-visible from the keyboard
        await page.keyboard.press('Tab');
        await expect(page.getByTestId('menu-toggle')).toBeFocused();
        const outline = await page.getByTestId('menu-toggle').evaluate((el) => {
          const cs = getComputedStyle(el);
          return { style: cs.outlineStyle, w: parseFloat(cs.outlineWidth), off: parseFloat(cs.outlineOffset) };
        });
        expect(outline.style).not.toBe('none');
        expect(outline.w).toBeGreaterThanOrEqual(3);
        expect(menu.x + menu.width + outline.w + outline.off, `${lang}@${width} focus ring inside the viewport`).toBeLessThanOrEqual(width);
        await noHorizontalOverflow(page);
        // the sheet itself fits too
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog')).toBeVisible();
        const dlg = (await page.getByRole('dialog').boundingBox())!;
        expect(dlg.x).toBeGreaterThanOrEqual(0);
        expect(dlg.x + dlg.width).toBeLessThanOrEqual(width + 0.5);
        await noHorizontalOverflow(page);
        await ctx.close();
      }
    });
  }
});

test.describe('desktop 1024–1536 px: header groups never touch, nav stays inside its container', () => {
  for (const lang of LANGS) {
    test(`${lang}: 1024/1100/1200/1280/1366/1440/1536 px – no bounding-box intersections, ≥16 px between logo | nav | controls`, async ({ browser }) => {
      for (const width of [1024, 1100, 1200, 1280, 1366, 1440, 1536]) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await open(page, lang, width, '/');
        await noHorizontalOverflow(page);
        const m = await page.getByTestId('site-header').evaluate((header) => {
          const rect = (e: Element) => {
            const b = e.getBoundingClientRect();
            return { l: b.left, r: b.right, t: b.top, b: b.bottom };
          };
          const row = header.firstElementChild as HTMLElement;
          const cs = getComputedStyle(row);
          const inner = { l: row.getBoundingClientRect().left + parseFloat(cs.paddingLeft), r: row.getBoundingClientRect().right - parseFloat(cs.paddingRight) };
          const [logoEl, navEl, rightEl] = [...row.children] as HTMLElement[];
          const visible = (e: Element) => e.getBoundingClientRect().width > 0 && !e.closest('.sr-only');
          const items = [...row.querySelectorAll('a[href], button')].filter(visible).map((e) => ({ name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 24), ...rect(e) }));
          const navLinks = [...navEl!.querySelectorAll('a')].filter(visible).map(rect);
          const navLastRight = Math.max(...navLinks.map((n) => n.r));
          return { inner, items, logo: rect(logoEl!), nav: rect(navEl!), navLastRight, navFirstLeft: Math.min(...navLinks.map((n) => n.l)), right: rect(rightEl!), rightFirstLeft: Math.min(...[...rightEl!.children].filter(visible).map((e) => rect(e).l)), rightLastRight: Math.max(...[...rightEl!.children].filter(visible).map((e) => rect(e).r)) };
        });
        const tag = `${lang}@${width}`;
        // no two interactive header items intersect
        for (let i = 0; i < m.items.length; i += 1) {
          for (let j = i + 1; j < m.items.length; j += 1) {
            const a = m.items[i]!;
            const b = m.items[j]!;
            const overlap = a.l < b.r - 0.01 && b.l < a.r - 0.01 && a.t < b.b && b.t < a.b;
            expect(overlap, `${tag}: "${a.name}" overlaps "${b.name}"`).toBe(false);
          }
        }
        // everything is inside the container
        expect(m.navFirstLeft, `${tag} nav left`).toBeGreaterThanOrEqual(m.inner.l - 0.5);
        expect(m.navLastRight, `${tag} nav links stay inside the nav container`).toBeLessThanOrEqual(m.nav.r + 0.5);
        expect(m.rightLastRight, `${tag} controls right edge`).toBeLessThanOrEqual(m.inner.r + 0.5);
        // ≥16 px of air between the groups
        expect(m.navFirstLeft - m.logo.r, `${tag} logo → nav`).toBeGreaterThanOrEqual(16);
        expect(m.rightFirstLeft - m.navLastRight, `${tag} nav → controls`).toBeGreaterThanOrEqual(16);
        await ctx.close();
      }
    });
  }
});

test.describe('landing "three steps": number badge never overlaps the card heading', () => {
  for (const lang of LANGS) {
    for (const width of [390, 1280]) {
      test(`${lang} @${width}`, async ({ page }) => {
        await open(page, lang, width, '/');
        const cards = page.locator('#how-h').locator('xpath=ancestor::section').locator('ol > li');
        await expect(cards).toHaveCount(3);
        for (let i = 0; i < 3; i += 1) {
          const card = cards.nth(i);
          await card.scrollIntoViewIfNeeded();
          const badge = (await card.locator('span[aria-hidden="true"]').first().boundingBox())!;
          const h = (await card.locator('h3').boundingBox())!;
          const c = (await card.boundingBox())!;
          const intersects = badge.x < h.x + h.width && h.x < badge.x + badge.width && badge.y < h.y + h.height && h.y < badge.y + badge.height;
          expect(intersects, `badge ${i + 1} overlaps heading`).toBe(false);
          expect(badge.x).toBeGreaterThanOrEqual(c.x);
          expect(h.x + h.width).toBeLessThanOrEqual(c.x + c.width + 0.5);
        }
        await noHorizontalOverflow(page);
      });
    }
  }

  test('pricing "most popular" tag does not overlap the plan heading (en/pl/de, 390 and 1280)', async ({ browser }) => {
    for (const lang of LANGS) {
      for (const width of [390, 1280]) {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await open(page, lang, width, '/pricing');
        const tag = page.locator('article').locator('xpath=..').locator('span.absolute').first();
        await tag.scrollIntoViewIfNeeded();
        const b = (await tag.boundingBox())!;
        const h = (await tag.locator('xpath=following-sibling::h3').boundingBox())!;
        expect(b.y + b.height, `${lang}@${width}`).toBeLessThanOrEqual(h.y + 0.5);
        await ctx.close();
      }
    }
  });
});
