import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedCustomer } from '@/api/mock/seed';
import { config } from '@/config';
import { formatDate } from '@/lib/format';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';

describe('dashboard – suspended for non-payment (suspensionReason = payment)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('says the data was NOT deleted, shows dataRetainedUntil from the API (no hard-coded number of days) and both actions', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard', api);

    const banner = await screen.findByTestId('suspended-banner');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveAttribute('data-suspension-reason', 'payment');
    expect(within(banner).getByText(/data has NOT been deleted/i)).toBeInTheDocument();
    expect(screen.getByTestId('suspended-keep')).toHaveTextContent(/nothing was deleted/i);

    const until = (await api.getSubscription()).dataRetainedUntil;
    expect(until).toBeTruthy();
    const deadline = formatDate(until ?? '', 'en');
    expect(banner).toHaveTextContent(deadline);
    expect(screen.getByTestId('retention-note')).toHaveTextContent(deadline);
    // retention is whatever the API says – the UI never counts or prints a number of days
    expect(banner.textContent).not.toMatch(/\b\d+\s*days?\b/i);
    expect(screen.getByTestId('retention-note').textContent).not.toMatch(/\b\d+\s*days?\b/i);

    expect(within(banner).getByRole('button', { name: 'Pay and resume' })).toBeEnabled();
    expect(within(banner).getByRole('button', { name: 'Export my data' })).toBeEnabled();
    expect(within(banner).queryByTestId('contact-support')).not.toBeInTheDocument();
    expect(screen.getByTestId('restart')).toBeDisabled();
    expect(screen.getByTestId('instance-badge')).toHaveTextContent(/suspended/i);
  });

  it('"Pay and resume" (manual_renewal) → POST /me/renew with an Idempotency-Key → ONE redirect to the payment page', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    // no card / BLIK code input in the app
    expect(within(dialog).queryByLabelText(/BLIK code/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(go.mock.calls[0]?.[0]).toMatch(/^\/mock\/checkout\/cs_/);
    expect(api.getDb().counters.renewals).toBe(1);
  });

  it('the pay dialog closes with Escape and returns focus to the opener', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' })));
    const btn = await screen.findByTestId('pay-resume');
    await user.click(btn);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(btn).toHaveFocus());
  });

  it('409 suspended_by_admin on /me/renew (admin suspended the account meanwhile) is shown as a clear, translated message', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    const sub = api.getDb().subscription;
    if (sub) sub.suspensionReason = 'admin';
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    const alert = await within(dialog).findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'suspended_by_admin');
    expect(alert).toHaveTextContent(/suspended by an administrator/i);
    expect(alert).not.toHaveTextContent(/unexpected error/i);
    expect(go).not.toHaveBeenCalled();
  });
});

describe('dashboard – suspended by an administrator (suspensionReason = admin)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('NO "Pay and resume"; neutral message with dataRetainedUntil, data export button and a mailto support link from config', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' }));
    renderApp('/dashboard', api);

    const banner = await screen.findByTestId('suspended-banner');
    expect(banner).toHaveAttribute('data-suspension-reason', 'admin');
    expect(screen.queryByTestId('pay-resume')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pay and resume/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('pay-now')).not.toBeInTheDocument();

    const until = (await api.getSubscription()).dataRetainedUntil;
    expect(screen.getByTestId('suspended-keep')).toHaveTextContent(`The account was suspended by an administrator. Your data is kept until ${formatDate(until ?? '', 'en')}.`);

    const contact = within(banner).getByTestId('contact-support');
    expect(contact).toHaveAttribute('href', `mailto:${config.supportEmail}`);
    expect(within(banner).getByRole('button', { name: 'Export my data' })).toBeEnabled();
    expect(screen.getByTestId('sub-badge')).toHaveTextContent(/suspended by admin/i);
  });

  it('the export button asks GET /me/backups-backed export exactly once', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' }));
    renderApp('/dashboard', api);
    const banner = await screen.findByTestId('suspended-banner');
    await user.click(within(banner).getByTestId('export-data'));
    await waitFor(() => expect(api.getDb().counters.exports).toBe(1));
  });

  it.each(['pl', 'de'] as const)('%s: admin suspension text is translated (no English, no pay button)', async (lang) => {
    await setupI18n(lang);
    renderApp('/dashboard', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' })));
    const banner = await screen.findByTestId('suspended-banner');
    expect(banner.textContent).not.toMatch(/suspended by an administrator/i);
    expect(banner.textContent).toMatch(lang === 'pl' ? /administratora/ : /Administrator/);
    expect(screen.queryByTestId('pay-resume')).not.toBeInTheDocument();
    expect(screen.getByTestId('contact-support')).toHaveAttribute('href', `mailto:${config.supportEmail}`);
  });
});

describe('dashboard – other states', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('past_due shows the dunning banner (not the suspension one)', async () => {
    renderApp('/dashboard', makeApi((db) => seedCustomer(db, { status: 'past_due' })));
    expect(await screen.findByTestId('pastdue-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('suspended-banner')).not.toBeInTheDocument();
  });

  it('a deleted account offers no actions', async () => {
    renderApp('/dashboard', makeApi((db) => seedCustomer(db, { status: 'deleted' })));
    expect(await screen.findByTestId('deleted-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('cancel-sub')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pay-resume')).not.toBeInTheDocument();
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
  });

  it('empty account shows the empty state with a call to action', async () => {
    const api = makeApi((db) => {
      seedCustomer(db);
      db.instance = null;
      db.subscription = null;
    });
    renderApp('/dashboard', api);
    expect(await screen.findByTestId('dash-empty')).toBeInTheDocument();
  });

  it('network error shows a retry alert and recovers when the network is back', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    api.getDb().flags.offline = true;
    renderApp('/dashboard', api);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/can't reach the server/i);
    api.getDb().flags.offline = false;
    await user.click(within(alert).getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByTestId('instance-badge')).toBeInTheDocument();
  });
});

describe('manual renewal – PayPal and method_not_available', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('the dialog offers PayPal only when the API lists it and sends the chosen method to /me/renew', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => {
      db.flags.paypal = true;
      seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' });
    });
    const sent: (string | undefined)[] = [];
    const orig = api.renew.bind(api);
    api.renew = (req, key) => (sent.push(req.method), orig(req, key));
    renderApp('/dashboard', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(within(dialog).getByTestId('dlg-methods')).getByRole('radio', { name: /paypal/i }));
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['paypal']);
  });

  it('PayPal is absent from the dialog when the API does not report it; a 422 method_not_available is translated', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('radio', { name: /paypal/i })).not.toBeInTheDocument();
    api.renew = () => Promise.reject(new ApiError(makeProblem('method_not_available', 422, 'x')));
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    const alert = await within(dialog).findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'method_not_available');
    expect(alert).toHaveTextContent(/not available right now/i);
  });
});

describe.each(['en', 'pl', 'de'] as const)('dashboard – one account = one instance note, backups retention [%s]', (lang) => {
  beforeEach(async () => {
    await setupI18n(lang);
  });

  it('shows the one-instance sentence on the instance card and no "add another" action', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'active' }));
    renderApp('/dashboard', api);
    const note = await screen.findByTestId('one-instance-note');
    expect(note).toHaveTextContent({ en: 'One account covers one Nightscout instance.', pl: 'Jedno konto obejmuje jedną instancję Nightscout.', de: 'Ein Konto umfasst eine Nightscout-Instanz.' }[lang]);
    expect(screen.queryByRole('button', { name: /add (another|a second)|dodaj (kolejną|drugą)|weitere.* hinzufügen/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /add (another|a second)|dodaj (kolejną|drugą)|weitere.* hinzufügen/i })).not.toBeInTheDocument();
  });

  it('the retention row of the backups card never hyphenates ("ser-wis"): hyphens none + break-word', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'active' }));
    renderApp('/dashboard', api);
    const facts = await screen.findByTestId('backup-facts');
    expect(facts.className).toContain('[hyphens:none]');
    expect(facts.className).toContain('[overflow-wrap:break-word]');
    expect(facts.className).not.toMatch(/hyphens-auto|\[hyphens:auto\]/);
  });
});
