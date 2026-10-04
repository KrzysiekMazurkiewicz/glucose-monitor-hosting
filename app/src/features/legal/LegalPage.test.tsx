import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CONTACT_DOMAIN, CONTACT_EMAILS } from '@/config';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { renderApp, setupI18n } from '@/test/render';

const LOCALES = { en, pl, de } as const;

const PAGE = {
  en: { privacy: 'Privacy policy', terms: 'Terms of service', contact: '6. Contact' },
  pl: { privacy: 'Polityka prywatności', terms: 'Regulamin', contact: '6. Kontakt' },
  de: { privacy: 'Datenschutzerklärung', terms: 'Nutzungsbedingungen', contact: '6. Kontakt' },
} as const;

/** The new sentences, with the mailbox filled from CONTACT_EMAILS (not from the JSON). */
const PRIVACY_SENTENCE = {
  en: `For GDPR matters and data-subject rights (access, export, rectification and deletion), write to ${CONTACT_EMAILS.privacy}.`,
  pl: `W sprawach RODO i praw osób, których dane dotyczą (dostęp, eksport, sprostowanie i usunięcie), napisz na adres ${CONTACT_EMAILS.privacy}.`,
  de: `Zu Fragen der DSGVO und der Rechte betroffener Personen (Auskunft, Export, Berichtigung und Löschung) schreiben Sie an ${CONTACT_EMAILS.privacy}.`,
} as const;

const TERMS_SENTENCE = {
  en: `For payments, invoices and subscriptions, write to ${CONTACT_EMAILS.billing}. For other matters, write to ${CONTACT_EMAILS.support}.`,
  pl: `W sprawach płatności, faktur i subskrypcji napisz na adres ${CONTACT_EMAILS.billing}. W pozostałych sprawach napisz na adres ${CONTACT_EMAILS.support}.`,
  de: `Zu Zahlungen, Rechnungen und Abonnements schreiben Sie an ${CONTACT_EMAILS.billing}. In sonstigen Angelegenheiten schreiben Sie an ${CONTACT_EMAILS.support}.`,
} as const;

function mailtoLinks(root: HTMLElement) {
  return within(root).getAllByRole('link').filter((a) => (a.getAttribute('href') ?? '').startsWith('mailto:'));
}

function expectAddressLink(link: HTMLElement, email: string) {
  expect(link).toHaveAttribute('href', `mailto:${email}`);
  expect(link).toHaveTextContent(email);
  expect(link.textContent).not.toMatch(/\u00AD/);
  expect(link).toHaveClass('hyphens-none');
  expect(link.querySelectorAll('wbr')).toHaveLength(1);
  expect(link.querySelectorAll('.whitespace-nowrap')).toHaveLength(2);
  const [local, domain] = [...link.querySelectorAll('.whitespace-nowrap')].map((s) => s.textContent);
  const at = email.lastIndexOf('@');
  expect(local).toBe(email.slice(0, at));
  expect(domain).toBe(`@${email.slice(at + 1)}`);
}

describe('legal page contact addresses', () => {
  it('the new copy names no mailbox; the address is inserted from CONTACT_EMAILS', () => {
    expect(CONTACT_EMAILS.privacy).toBe(`privacy@${CONTACT_DOMAIN}`);
    expect(CONTACT_EMAILS.billing).toBe(`billing@${CONTACT_DOMAIN}`);
    expect(CONTACT_EMAILS.support).toBe(`support@${CONTACT_DOMAIN}`);
    for (const [name, data] of Object.entries(LOCALES)) {
      for (const key of ['privacy_h6', 'privacy_p6', 'terms_h6', 'terms_p6'] as const) {
        expect(data[key], `${name}.${key}`).not.toMatch(/@|glucarehub|glucohost|example\.com/);
      }
      expect(data.privacy_p6).toContain('<privacyLink/>');
      expect(data.terms_p6).toContain('<billingLink/>');
      expect(data.terms_p6).toContain('<supportLink/>');
    }
  });

  for (const lang of ['en', 'pl', 'de'] as const) {
    it(`privacy policy shows a mailto privacy inbox in ${lang}`, async () => {
      await setupI18n(lang);
      renderApp('/privacy');
      const heading = await screen.findByRole('heading', { level: 1, name: PAGE[lang].privacy });
      const main = heading.closest('main');
      expect(main).not.toBeNull();
      const contact = within(main!).getByTestId('legal-contact');
      expect(within(contact).getByRole('heading', { level: 2, name: PAGE[lang].contact })).toBeVisible();
      const links = mailtoLinks(contact);
      expect(links).toHaveLength(1);
      expectAddressLink(links[0]!, CONTACT_EMAILS.privacy);
      expect(contact).toHaveTextContent(PRIVACY_SENTENCE[lang]);
      expect(contact.textContent).not.toMatch(/billing@|support@|help@|noreply@/);
    });

    it(`terms show mailto billing and support inboxes in ${lang}`, async () => {
      await setupI18n(lang);
      renderApp('/terms');
      const heading = await screen.findByRole('heading', { level: 1, name: PAGE[lang].terms });
      const main = heading.closest('main');
      expect(main).not.toBeNull();
      const contact = within(main!).getByTestId('legal-contact');
      expect(within(contact).getByRole('heading', { level: 2, name: PAGE[lang].contact })).toBeVisible();
      const links = mailtoLinks(contact);
      expect(links.map((a) => a.getAttribute('href'))).toEqual([
        `mailto:${CONTACT_EMAILS.billing}`,
        `mailto:${CONTACT_EMAILS.support}`,
      ]);
      expectAddressLink(links[0]!, CONTACT_EMAILS.billing);
      expectAddressLink(links[1]!, CONTACT_EMAILS.support);
      expect(contact).toHaveTextContent(TERMS_SENTENCE[lang]);
      expect(contact.textContent).not.toMatch(/privacy@|help@|noreply@/);
    });
  }
});
