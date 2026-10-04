import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CONTACT_DOMAIN, CONTACT_EMAILS, config } from '@/config';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { renderApp, setupI18n } from '@/test/render';

const EMAILS = [
  'support@glucarehub.com',
  'hello@glucarehub.com',
  'billing@glucarehub.com',
  'privacy@glucarehub.com',
  'security@glucarehub.com',
] as const;

const LABELS = {
  en: ['Help', 'General contact', 'Billing', 'Privacy', 'Security'],
  pl: ['Pomoc', 'Kontakt ogólny', 'Płatności', 'Prywatność', 'Bezpieczeństwo'],
  de: ['Hilfe', 'Allgemeiner Kontakt', 'Zahlungen', 'Datenschutz', 'Sicherheit'],
} as const;

/** Old contact addresses and the technical sender, which must not appear in this UI. */
const FORBIDDEN = ['noreply@', 'help@', '@glucohost', 'example.com', 'glucohost.eu', 'glucohost.xyz', 'glucohost.example'];

function mailtoLinks(root: HTMLElement) {
  return within(root).getAllByRole('link').filter((a) => (a.getAttribute('href') ?? '').startsWith('mailto:'));
}

function expectClean(text: string) {
  const lower = text.toLowerCase();
  for (const bad of FORBIDDEN) expect(lower, bad).not.toContain(bad);
}

describe('public contact addresses', () => {
  it('every inbox is on CONTACT_DOMAIN and supportEmail is the support inbox', () => {
    expect(CONTACT_DOMAIN).toBe('glucarehub.com');
    expect(Object.values(CONTACT_EMAILS)).toEqual([...EMAILS]);
    expect(config.supportEmail).toBe(CONTACT_EMAILS.support);
    expect(config.contactEmails).toBe(CONTACT_EMAILS);
    expect(JSON.stringify(CONTACT_EMAILS)).not.toContain('noreply');
  });

  it('translations do not hard-code a mailbox (the domain lives in config.ts)', () => {
    for (const [name, data] of [['en', en], ['pl', pl], ['de', de]] as const) {
      const blob = JSON.stringify(data).toLowerCase();
      for (const bad of [...FORBIDDEN, 'glucarehub.com']) expect(blob, name).not.toContain(bad);
    }
  });

  for (const lang of ['en', 'pl', 'de'] as const) {
    it(`footer shows five mailto links in ${lang}`, async () => {
      await setupI18n(lang);
      renderApp('/');
      const footer = document.querySelector('footer');
      expect(footer).not.toBeNull();
      const links = mailtoLinks(footer!);
      expect(links.map((a) => a.getAttribute('href'))).toEqual(EMAILS.map((email) => `mailto:${email}`));
      links.forEach((link, i) => {
        expect(link).toHaveAccessibleName(`${LABELS[lang][i]}: ${EMAILS[i]}`);
        expect(link).toHaveTextContent(LABELS[lang][i]!);
        expect(link).toHaveTextContent(EMAILS[i]!);
        expect(link.textContent).not.toMatch(/\u00AD/);
        expect(link.querySelectorAll('wbr')).toHaveLength(1);
        expect(link.querySelectorAll('.whitespace-nowrap')).toHaveLength(2);
        expect(link.className).toContain('hyphens-none');
      });
      const pageLink = lang === 'en' ? 'Contact' : 'Kontakt';
      expect(within(footer!).getByRole('link', { name: (name) => name === pageLink })).toHaveAttribute('href', '/contact');
      expectClean(footer!.textContent ?? '');
      expect(footer!.textContent ?? '').not.toMatch(/noreply@/i);
    });

    it(`contact page shows five mailto links in ${lang}`, async () => {
      await setupI18n(lang);
      renderApp('/contact');
      const heading = await screen.findByRole('heading', { level: 1, name: lang === 'en' ? 'Contact' : 'Kontakt' });
      const main = heading.closest('main');
      expect(main).not.toBeNull();
      const links = mailtoLinks(main!);
      expect(links.map((a) => a.getAttribute('href'))).toEqual(EMAILS.map((email) => `mailto:${email}`));
      links.forEach((link, i) => {
        expect(link).toHaveAccessibleName(`${LABELS[lang][i]}: ${EMAILS[i]}`);
        expect(link).toHaveTextContent(EMAILS[i]!);
        expect(link.textContent).not.toMatch(/\u00AD/);
        expect(link.querySelectorAll('wbr')).toHaveLength(1);
        expect(link.className).toContain('hyphens-none');
      });
      expect(main).toHaveTextContent(lang === 'pl' ? 'RODO' : lang === 'de' ? 'DSGVO' : 'GDPR');
      expectClean(`${main!.textContent ?? ''}${document.querySelector('footer')?.textContent ?? ''}`);
      expect(document.body.textContent ?? '').not.toMatch(/noreply@/i);
    });
  }
});
