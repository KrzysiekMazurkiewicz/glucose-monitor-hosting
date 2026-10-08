import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { CONTACT_EMAILS } from '@/config';
import { LANGS, promisesMissingExport } from '@/test/exportPromise';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { makeApi, renderApp, setupI18n } from '@/test/render';

const LOCALES = { en, pl, de } as const;

/*
 * AUD-184: the same screens as in production (API mode http, `exportAvailable` = false) promise no export that does not exist, in every language.
 * The mock API only supplies the account; the texts are the real ones. Headings and button labels are not claims, running text is.
 */

/** blocks of running text: paragraphs, list items and divs without block children */
function textBlocks(root: HTMLElement): string[] {
  const out: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('p, li, dd, div')) {
    if (el.querySelector('p, li, dd, div, ul, table, section, button')) continue;
    const text = (el.textContent ?? '').trim();
    if (text) out.push(text);
  }
  return out;
}

describe.each(LANGS)('AUD-184 (%s): a real-backend build makes no export promise it cannot keep', (lang) => {
  beforeEach(async () => {
    await setupI18n(lang);
  });

  const noBareExportPromise = (root: HTMLElement) => {
    expect(screen.queryByTestId('export-data')).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-now')).not.toBeInTheDocument();
    const blocks = textBlocks(root);
    expect(blocks.length).toBeGreaterThan(5);
    expect(blocks.filter((b) => promisesMissingExport(b, lang))).toEqual([]);
  };

  it('suspended for non-payment: the banner, the backups note and the settings card name the CSV files and the e-mail request', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' })), false, 'http');
    await screen.findByTestId('suspended-banner');
    const main = screen.getByRole('main');
    noBareExportPromise(main);
    expect(within(screen.getByTestId('suspended-banner')).getByText(/CSV/)).toBeInTheDocument();
    expect(screen.getByTestId('backup-note')).toHaveTextContent('CSV');
    expect(screen.getByTestId('export-route')).toHaveTextContent(CONTACT_EMAILS.privacy);
  });

  it('suspended by an administrator, with the countdown: nothing promises an export button', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' })), false, 'http');
    await screen.findByTestId('suspended-banner');
    noBareExportPromise(screen.getByRole('main'));
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent('CSV');
  });

  it('deletion scheduled (after the retention period): the banner and the countdown say how to get the data', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', deletionScheduled: true })), false, 'http');
    await screen.findByTestId('deletion-scheduled');
    noBareExportPromise(screen.getByRole('main'));
    expect(screen.getByTestId('deletion-scheduled')).toHaveTextContent('CSV');
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent('CSV');
  });

  it('active account: the cancel dialog and the delete dialog name the CSV files and the e-mail request', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'active' })), false, 'http');
    await user.click(await screen.findByTestId('cancel-sub'));
    const cancel = await screen.findByRole('dialog');
    expect(promisesMissingExport(cancel.textContent ?? '', lang)).toBe(false);
    expect(cancel).toHaveTextContent('CSV');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByTestId('delete-account'));
    const del = await screen.findByRole('dialog');
    expect(promisesMissingExport(del.textContent ?? '', lang)).toBe(false);
    expect(del).toHaveTextContent('CSV');
    expect(del).toHaveTextContent(CONTACT_EMAILS.privacy);
  });

  it('terms: the section about cancellation and data names the CSV files and the e-mail request', async () => {
    renderApp('/terms', makeApi(), false, 'http');
    const section = (await screen.findByRole('heading', { level: 2, name: LOCALES[lang].terms_h4 })).closest('section')!;
    expect(textBlocks(section).filter((b) => promisesMissingExport(b, lang))).toEqual([]);
    expect(section).toHaveTextContent('CSV');
    expect(section).toHaveTextContent(CONTACT_EMAILS.privacy);
  });

  it('privacy policy: the section about the rights names the CSV files and the e-mail request', async () => {
    renderApp('/privacy', makeApi(), false, 'http');
    const section = (await screen.findByRole('heading', { level: 2, name: LOCALES[lang].privacy_h4 })).closest('section')!;
    expect(textBlocks(section).filter((b) => promisesMissingExport(b, lang))).toEqual([]);
    expect(section).toHaveTextContent('CSV');
  });
});
