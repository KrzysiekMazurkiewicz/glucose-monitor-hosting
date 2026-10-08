import { render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { describe, expect, it } from 'vitest';
import { LiveProvider } from '@/components/Live';
import { CONTACT_EMAILS, LEGAL_CONTROLLER, config, type LegalController } from '@/config';
import i18n from '@/i18n';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { renderApp, setupI18n } from '@/test/render';
import { BACKUP_TAIL_MONTHS, PROCESSORS, RETENTION } from './dataFlows';
import { LegalPage } from './LegalPage';

/*
 * AUD-185: the privacy policy names the controller (when the owner has entered it), every recipient/processor of the single list in dataFlows.ts,
 * the retention periods of the code and says who may process data outside the EEA. The "draft" banner and the version of the document stay.
 */
const LOCALES = { en, pl, de } as const;
const LANGS = ['en', 'pl', 'de'] as const;
/** a message by a key built at run time; the cast is safe because the three files have the same keys, all strings (locales.test.ts) */
const message = (lang: (typeof LANGS)[number], key: string): string => (LOCALES[lang] as Record<string, string>)[key]!;

/** invented company data (the real ones are the owner's to enter in config.ts) */
const FAKE_CONTROLLER: LegalController = {
  name: 'Przykładowa Spółka Testowa sp. z o.o.',
  address: 'ul. Wymyślona 1/2, 00-000 Miasto Testowe',
  registerIds: 'NIP 000-000-00-00, REGON 000000000',
  email: 'kontakt@przyklad.example',
};

function renderPolicy(controller?: LegalController) {
  const router = createMemoryRouter([{ path: '/', element: <LegalPage kind="privacy" controller={controller} /> }]);
  return render(
    <I18nextProvider i18n={i18n}>
      <LiveProvider>
        <RouterProvider router={router} />
      </LiveProvider>
    </I18nextProvider>,
  );
}

describe('the controller of the data (configuration of the front)', () => {
  it('is empty in the repository: the owner enters the company data, nobody guesses them', () => {
    expect(LEGAL_CONTROLLER).toEqual({ name: '', address: '', registerIds: '', email: '' });
  });

  for (const lang of LANGS) {
    it(`empty configuration (${lang}): the policy keeps the general sentence and shows no controller block`, async () => {
      await setupI18n(lang);
      renderApp('/privacy');
      await screen.findByRole('heading', { level: 1 });
      expect(screen.queryByTestId('privacy-controller')).not.toBeInTheDocument();
      expect(screen.getByText(LOCALES[lang].privacy_p1)).toBeInTheDocument();
    });

    it(`filled configuration (${lang}): the policy shows the controller (invented data), the e-mail as a link`, async () => {
      await setupI18n(lang);
      renderPolicy(FAKE_CONTROLLER);
      const block = await screen.findByTestId('privacy-controller');
      expect(block).toHaveTextContent(LOCALES[lang].privacy_ctrl_intro);
      expect(screen.getByTestId('privacy-controller-name')).toHaveTextContent(FAKE_CONTROLLER.name);
      expect(screen.getByTestId('privacy-controller-address')).toHaveTextContent(FAKE_CONTROLLER.address);
      expect(screen.getByTestId('privacy-controller-ids')).toHaveTextContent(FAKE_CONTROLLER.registerIds);
      expect(within(screen.getByTestId('privacy-controller-email')).getByRole('link')).toHaveAttribute('href', `mailto:${FAKE_CONTROLLER.email}`);
      // the general sentence about the roles stays above the block
      expect(screen.getByText(LOCALES[lang].privacy_p1)).toBeInTheDocument();
    });
  }

  it('shows only the fields that are filled', async () => {
    await setupI18n('pl');
    renderPolicy({ ...LEGAL_CONTROLLER, name: FAKE_CONTROLLER.name });
    await screen.findByTestId('privacy-controller');
    expect(screen.getByTestId('privacy-controller-name')).toHaveTextContent(FAKE_CONTROLLER.name);
    expect(screen.queryByTestId('privacy-controller-address')).not.toBeInTheDocument();
    expect(screen.queryByTestId('privacy-controller-ids')).not.toBeInTheDocument();
    expect(screen.queryByTestId('privacy-controller-email')).not.toBeInTheDocument();
  });

  it('white space alone counts as empty', async () => {
    await setupI18n('en');
    renderPolicy({ name: '  ', address: '', registerIds: ' ', email: '' });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('privacy-controller')).not.toBeInTheDocument();
  });
});

describe('recipients and processors, retention, transfers (the same page in pl, en and de)', () => {
  for (const lang of LANGS) {
    it(`${lang}: every party of the list is named with what it receives, and the transfer sentence is there`, async () => {
      await setupI18n(lang);
      renderApp('/privacy');
      const box = await screen.findByTestId('privacy-processors');
      expect(within(box).getByRole('heading', { level: 3 })).toHaveTextContent(LOCALES[lang].privacy_proc_h);
      for (const p of PROCESSORS) {
        const item = within(box).getByTestId(`privacy-processor-${p.id}`);
        expect(item, p.id).toHaveTextContent(p.name);
        expect(item.textContent, p.id).toContain(message(lang, `privacy_proc_${p.id}`));
      }
      expect(within(box).getAllByRole('listitem')).toHaveLength(PROCESSORS.length);
      expect(screen.getByTestId('privacy-transfers')).toHaveTextContent(LOCALES[lang].privacy_proc_eea);
    });

    it(`${lang}: the retention periods of the code are printed, backups included`, async () => {
      await setupI18n(lang);
      renderApp('/privacy');
      const box = await screen.findByTestId('privacy-retention');
      const r = RETENTION;
      const has = (id: string, ...nums: number[]) => {
        const text = within(box).getByTestId(`privacy-retention-${id}`).textContent ?? '';
        for (const n of nums) expect(text, `${id}: ${n}`).toMatch(new RegExp(`(^|\\D)${n}(\\D|$)`));
      };
      has('suspend', r.suspendDays, r.suspendMinDays, r.suspendMaxDays, r.warnDays);
      has('gdpr', r.gdprHours);
      has('unverified', r.unverifiedDays);
      has('logs', r.alertLogDays, r.auditLogDays, r.outboxDays, r.webhookEventsDays, r.smsInboundDays);
      has('archive', r.archiveDays);
      has('links', r.schoolLinkDays, r.shareLinkKeepDays);
      has('backup', r.backupLocal.daily, r.backupLocal.weekly, r.backupLocal.monthly, r.backupOffsite.daily, r.backupOffsite.monthly, r.driveTrashDays, BACKUP_TAIL_MONTHS);
      expect(within(box).getAllByRole('listitem')).toHaveLength(7);
    });
  }

  it('the transfer sentence names no legal mechanism (that is the lawyer\'s decision)', () => {
    for (const lang of LANGS) expect(LOCALES[lang].privacy_proc_eea, lang).not.toMatch(/SCC|DPF|Data Privacy Framework|standard contractual|Standardvertragsklauseln|standardowe klauzule|decyzj\w+ Komisji|Angemessenheitsbeschluss/i);
  });
});

describe('what stays as it was', () => {
  it('the "draft" banner and the version of the document are untouched (the lawyer\'s approval removes them, not this change)', async () => {
    await setupI18n('en');
    renderApp('/privacy');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByText(en.legal_draft)).toBeInTheDocument();
    expect(en.legal_draft).toBe('Draft – to be reviewed by a lawyer before launch.');
    expect(pl.legal_draft).toBe('Szkic – do weryfikacji przez prawnika przed startem.');
    expect(config.termsVersion).toBe('2026-09-draft-1');
  });

  it('the terms point to the privacy mailbox for a full copy of the data (a link, the address comes from CONTACT_EMAILS)', async () => {
    await setupI18n('pl');
    renderApp('/terms');
    const heading = await screen.findByRole('heading', { level: 2, name: pl.terms_h4 });
    const section = heading.closest('section')!;
    const link = within(section).getByRole('link');
    expect(link).toHaveAttribute('href', `mailto:${CONTACT_EMAILS.privacy}`);
    expect(section).toHaveTextContent('CSV');
  });
});
