import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/**
 * Stale wizard draft: sessionStorage says "signed up" but there is no session (mock backend: fresh in-memory DB = no cookie).
 * The wizard must go back to step 2 (signup) with a session-expired alert – never to a failing checkout with the magic-link text.
 */
const EMAIL = 'stale.e2e@example.com';
const BANNER: Record<string, { h: string; p: RegExp }> = {
  en: { h: 'Your session has expired', p: /Start the sign-up again/ },
  pl: { h: 'Sesja wygasła', p: /Zacznij rejestrację od nowa/ },
  de: { h: 'Ihre Sitzung ist abgelaufen', p: /Starten Sie die Registrierung erneut/ },
};
const LINK_TEXT = /sign-in link|link do logowania|Anmelde-Link/i;

for (const lang of ['en', 'pl', 'de'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`[${lang}/${theme}] draft with signedUp but no session → step 2 (signup), session-expired alert, no link error`, async ({ page }) => {
      await page.addInitScript(
        ([l, th, email]) => {
          window.localStorage.setItem('gh-lang', l!);
          window.localStorage.setItem('gh-theme', th!);
          if (!window.sessionStorage.getItem('gh-wizard-v2')) {
            window.sessionStorage.setItem(
              'gh-wizard-v2',
              JSON.stringify({ plan: 'trial', email, consents: { terms: true, health: true, adult: true, marketing: false }, subdomain: 'stale-e2e', accountCreated: email }),
            );
          }
        },
        [lang, theme, EMAIL],
      );
      await page.goto('/order/4');
      await expect(page).toHaveURL(/\/order\/2$/);
      const banner = page.getByTestId('wizard-session-lost');
      await expect(banner).toHaveAttribute('role', 'alert');
      await expect(banner).toContainText(BANNER[lang]!.h);
      await expect(banner).toContainText(BANNER[lang]!.p);
      await expect(banner).not.toContainText(LINK_TEXT);
      await expect(banner).toBeFocused();
      await expect(page.getByTestId('problem-alert')).toHaveCount(0);
      // the draft forgot the sign-up
      const draft = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem('gh-wizard-v2') ?? '{}') as { accountCreated: string | null });
      expect(draft.accountCreated).toBeNull();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    });
  }
}
