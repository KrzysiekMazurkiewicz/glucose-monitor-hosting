import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedConsole } from '@/api/mock/adminConsole';
import { seedAdmin } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import type { AdminCustomerDto, AdminWebhookDto } from '@/api/types';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { consoleText } from './consoleText';

/*
 * PR-19 (AUD-020, AUD-061, AUD-175): "Needs attention" does not lose a case that waits for a human. Events in manual_review and failed are read by
 * status (not cut out of the latest 50), a client whose set-up failed has a status, a row and a "Retry setup" button, a failed event has "Retry",
 * and what only the server counts (failed provider orders) is a row of its own. All data below is made up.
 */
beforeEach(async () => {
  await setupI18n('en');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const MIN = 60_000;
const ev = (id: number, status: string, o: Partial<AdminWebhookDto> = {}): AdminWebhookDto => ({
  id, provider: 'stripe', eventId: `evt_t${id}`, type: 'invoice.paid', status, receivedAt: new Date(Date.UTC(2026, 9, 1) + id * MIN).toISOString(), processedAt: null, attempts: status === 'failed' ? 3 : 1, lastError: null, resolution: null, ...o,
});
/** 60 events, the newest has the highest id; id 5 is the only one in manual_review and the 56th from the top (outside the latest 50) */
const sixty = (): AdminWebhookDto[] => Array.from({ length: 60 }, (_, i) => ev(i + 1, i + 1 === 5 ? 'manual_review' : 'processed', i + 1 === 5 ? { lastError: 'amount mismatch' } : {}));
const failedClient = (): AdminCustomerDto => ({
  id: 'sub_zofia', email: 'zofia@example.test', subdomain: 'zofia', plan: 'standard', accountStatus: 'pending', suspendedByAdmin: false, billingMode: 'recurring',
  unrefundedPayments: [], paidWhileAdminSuspended: false, provisioningFailed: true, country: 'PL', region: 'eu-central', mrrMinorEur: null, instanceState: 'failed', peopleInAccount: 1,
});
const withConsole = (webhooks: AdminWebhookDto[] | undefined, more: { failedCancellations?: number; clients?: AdminCustomerDto[] } = {}) => makeApi((db) => {
  seedAdmin(db);
  db.adminCustomers.push(...(more.clients ?? []));
  db.adminConsole = { ...seedConsole(db.adminCustomers, Date.now()), ...(webhooks ? { webhooks } : {}), ...(more.failedCancellations ? { failedCancellations: more.failedCancellations } : {}) };
});

const list = () => within(screen.getByTestId('admin-attention'));
const keys = () => list().queryAllByTestId('admin-attention-item').map((li) => li.getAttribute('data-key') ?? '');
const row = (key: string) => list().getAllByTestId('admin-attention-item').find((li) => li.getAttribute('data-key') === key)!;
const topbarCount = () => Number(/(\d+) to check/.exec(screen.getByTestId('admin-health').textContent ?? '')?.[1] ?? 0);
/** the demo data alone: one unpaid client and three payments to refund */
const DEMO_ROWS = 4;

describe('needs attention – events that wait for a human (AUD-020)', () => {
  it('a manual_review event older than the 50 newest is in the list and in the top bar count', async () => {
    const api = withConsole(sixty());
    // the premise: the window of the 50 latest does not hold it any more
    const preview = await api.listAdminWebhooks();
    expect(preview).toHaveLength(50);
    expect(preview.some((w) => w.status === 'manual_review')).toBe(false);

    renderApp('/admin', api);
    await waitFor(() => expect(keys()).toContain('w5'));
    const li = row('w5');
    expect(li).toHaveTextContent('Webhook to review');
    expect(li).toHaveTextContent('invoice.paid · amount mismatch');
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS + 1));
    expect(screen.getByTestId('admin-kpis')).toHaveTextContent(String(DEMO_ROWS + 1));
  });

  it('a failed event is its own row ("Webhook failed"); a repeated event in the preview is not a case', async () => {
    renderApp('/admin', withConsole([ev(31, 'failed', { lastError: 'db hiccup' }), ev(30, 'processed'), ev(29, 'ignored')]));
    await waitFor(() => expect(keys()).toContain('w31'));
    expect(row('w31')).toHaveTextContent('Webhook failed');
    expect(row('w31')).toHaveTextContent('invoice.paid · db hiccup');
    expect(keys()).not.toContain('w30');
    expect(keys()).not.toContain('w29');
  });

  it('more cases than a page holds: the page is listed, one summary row counts the rest, the counter counts every case, and "Show the other" opens the list beyond 8 rows', async () => {
    const user = userEvent.setup();
    const sixtyFailed = Array.from({ length: 60 }, (_, i) => ev(i + 1, 'failed', { lastError: 'boom' }));
    renderApp('/admin', withConsole(sixtyFailed));
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS + 60));
    expect(keys()).toHaveLength(8); // the cut of the list, as before
    const more = screen.getByTestId('admin-attention-more');
    expect(more).toHaveTextContent(`Show the other ${DEMO_ROWS + 50 + 1 - 8}`); // the demo rows + the 50 of the page + the summary row, minus the 8 shown
    await user.click(more);
    expect(keys()).toHaveLength(DEMO_ROWS + 50 + 1);
    const summary = row('s:failedWebhooks');
    expect(summary).toHaveTextContent('10 more events that ended with an error');
    expect(keys().filter((k) => /^w\d+$/.test(k))).toHaveLength(50);
    expect(screen.getByTestId('admin-attention-more')).toHaveTextContent('Show fewer');
    await user.click(screen.getByTestId('admin-attention-more'));
    expect(keys()).toHaveLength(8);
  });

  it('what only the server counts (failed orders at the payment provider) is a row of its own with its count', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/admin', withConsole(undefined, { failedCancellations: 2 }));
    await waitFor(() => expect(keys()).toContain('s:failedCancellations'));
    const li = row('s:failedCancellations');
    expect(li).toHaveTextContent('Cancellation at the payment provider failed: 2');
    expect(li).toHaveTextContent('The customer may still be charged');
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS + 1 + 2)); // the demo has one event in manual_review
    await user.click(within(li).getByRole('button', { name: 'Activity & logs' })); // the name of the screen the row leads to
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/logs'));
  });

  it('a key the console does not know yet is still a row (a new source of the server is never hidden)', async () => {
    const api = withConsole(undefined);
    vi.spyOn(api, 'getAdminAttention').mockResolvedValue({ total: 3, sources: [{ key: 'futureSource', count: 3 }] });
    renderApp('/admin', api);
    await waitFor(() => expect(keys()).toContain('s:futureSource'));
    expect(row('s:futureSource')).toHaveTextContent('Cases to check: 3');
    expect(row('s:futureSource')).toHaveTextContent('futureSource');
  });

  it('when the cases cannot be read the list says so (and can read again) instead of passing for a complete one', async () => {
    const user = userEvent.setup();
    const api = withConsole(undefined);
    const spy = vi.spyOn(api, 'listAdminWebhooksByStatus').mockRejectedValue(new ApiError(makeProblem('internal_error', 500, 'boom')));
    renderApp('/admin', api);
    const alert = await screen.findByTestId('admin-attention-error');
    expect(alert).toHaveTextContent('The cases that wait for you could not be read in full. The list may be incomplete.');
    spy.mockRestore();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('admin-attention-error')).not.toBeInTheDocument());
    await waitFor(() => expect(keys()).toContain('w115')); // the demo event in manual_review
  });
});

describe('the top bar and a failed read of the cases', () => {
  it('with nothing counted but the read failed, the top bar does not claim that all is normal; after a successful read it does', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.adminCustomers = []; // nothing else that needs attention
      db.adminConsole = { ...seedConsole(db.adminCustomers, Date.now()), webhooks: [] };
    });
    const spy = vi.spyOn(api, 'getAdminAttention').mockRejectedValue(new ApiError(makeProblem('internal_error', 500, 'boom')));
    renderApp('/admin', api);
    await screen.findByTestId('admin-attention-error');
    const pill = screen.getByTestId('admin-health');
    expect(pill).toHaveTextContent('Cases not checked');
    expect(pill).not.toHaveTextContent('All systems normal');
    spy.mockRestore();
    await user.click(within(screen.getByTestId('admin-attention-error')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('admin-health')).toHaveTextContent('All systems normal'));
    expect(screen.queryByTestId('admin-attention-error')).not.toBeInTheDocument();
  });
});

describe('payments – the queues of events (AUD-020, AUD-061)', () => {
  it('"To review" and "Ended with an error" list their events with the totals; the preview of the latest events has no actions', async () => {
    const user = userEvent.setup();
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' }), ev(39, 'manual_review', { lastError: 'amount mismatch' }), ev(38, 'processed')]);
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    const review = await within(box).findByTestId('admin-webhooks-review');
    const failed = within(box).getByTestId('admin-webhooks-failed');
    expect(review).toHaveTextContent('To review');
    expect(review).toHaveTextContent('amount mismatch');
    expect(failed).toHaveTextContent('Ended with an error');
    expect(failed).toHaveTextContent('db hiccup');
    // one Approve, one Reject, one Retry in the whole section: the preview of the latest events shows the status only
    expect(within(box).getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(within(box).getAllByRole('button', { name: 'Reject' })).toHaveLength(1);
    expect(within(box).getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(within(within(box).getByTestId('admin-webhooks-latest')).queryAllByRole('button')).toHaveLength(0);
    expect(within(box).getByTestId('admin-webhooks-latest')).toHaveTextContent('Latest events');
    // since PR-21 (AUD-179) Approve opens a dialog with the amounts and the admin's own reason; the queue empties once the approval took effect
    await user.click(within(review).getByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Checked at the provider');
    await user.click(within(dlg).getByTestId('adm-wh-confirm'));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(39, 'approve', 'Checked at the provider'));
    await waitFor(() => expect(within(box).queryByTestId('admin-webhooks-review')).not.toBeInTheDocument());
  });

  it('Retry processes a failed event once: two quick clicks are one request, and the row is gone at once even while the queue is still being read again', async () => {
    const user = userEvent.setup();
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' }), ev(38, 'processed')]);
    const retry = vi.spyOn(api, 'retryAdminWebhook');
    renderApp('/admin/payments', api);
    const failed = await screen.findByTestId('admin-webhooks-failed');
    const btn = within(failed).getByRole('button', { name: 'Retry' });
    // the read of the queues after the action never lands here: the stale row must not be there to click a second time
    vi.spyOn(api, 'listAdminWebhooksByStatus').mockImplementation(() => new Promise(() => {}));
    await user.dblClick(btn);
    await waitFor(() => expect(screen.queryByTestId('admin-webhooks-failed')).not.toBeInTheDocument());
    expect(btn).not.toBeInTheDocument();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith(40);
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Event processed again'));
  });

  it('after Retry the case is gone from the list of needs attention and from the top bar too; the event shows as processed in the preview', async () => {
    const user = userEvent.setup();
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' }), ev(38, 'processed')]);
    renderApp('/admin/payments', api);
    const failed = await screen.findByTestId('admin-webhooks-failed');
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS + 1));
    await user.click(within(failed).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS));
    expect(within(screen.getByTestId('admin-webhooks-latest')).getAllByText('OK')).toHaveLength(2); // both events are processed now
    await user.click(within(screen.getByTestId('admin-sidebar')).getByTestId('admin-nav-overview'));
    await waitFor(() => expect(keys()).not.toContain('w40'));
    expect(keys()).toHaveLength(DEMO_ROWS);
  });

  it('an event that is still not right after Retry (the amount does not match) moves to "To review" instead of disappearing', async () => {
    const user = userEvent.setup();
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' })]);
    // the server answers manual_review; the mock's own event list follows it
    vi.spyOn(api, 'retryAdminWebhook').mockImplementation(async (id) => {
      const c = api.getDb().adminConsole!;
      c.webhooks = c.webhooks!.map((w) => (w.id === id ? { ...w, status: 'manual_review', lastError: 'amount mismatch' } : w));
      return { id, status: 'manual_review' };
    });
    renderApp('/admin/payments', api);
    await user.click(within(await screen.findByTestId('admin-webhooks-failed')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('The amount still does not match'));
    const review = await screen.findByTestId('admin-webhooks-review');
    expect(review).toHaveTextContent('amount mismatch');
    expect(within(review).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByTestId('admin-webhooks-failed')).not.toBeInTheDocument();
  });

  it('a refusal (403 for a role that is not the owner, 409 for an event somebody else already processed) stays at the event, translated', async () => {
    const user = userEvent.setup();
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' })]);
    vi.spyOn(api, 'retryAdminWebhook').mockRejectedValue(new ApiError(makeProblem('not_failed', 409, 'x')));
    renderApp('/admin/payments', api);
    const failed = await screen.findByTestId('admin-webhooks-failed');
    await user.click(within(failed).getByRole('button', { name: 'Retry' }));
    expect(await within(screen.getByTestId('admin-webhooks')).findByRole('alert')).toHaveTextContent('That event is not in the error state any more');
  });

  it('a queue longer than a page shows the total and loads the next page on demand', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 70 }, (_, i) => ev(i + 1, 'failed', { lastError: `e${i + 1}` }));
    renderApp('/admin/payments', withConsole(many));
    const failed = await screen.findByTestId('admin-webhooks-failed');
    expect(failed).toHaveTextContent('Ended with an error · 70');
    expect(within(failed).getAllByRole('button', { name: 'Retry' })).toHaveLength(50);
    await user.click(within(failed).getByTestId('admin-webhooks-failed-more'));
    await waitFor(() => expect(within(failed).getAllByRole('button', { name: 'Retry' })).toHaveLength(70));
    expect(within(failed).queryByTestId('admin-webhooks-failed-more')).not.toBeInTheDocument();
  });
});

describe('clients – a failed set-up (AUD-175)', () => {
  it('has its own status, a filter, a row in needs attention and "Retry setup" in the drawer that starts it again', async () => {
    const user = userEvent.setup();
    const api = withConsole(undefined, { clients: [failedClient()] });
    const retry = vi.spyOn(api, 'retryAdminProvisioning');
    const { router } = renderApp('/admin', api);
    await waitFor(() => expect(keys()).toContain('pfsub_zofia'));
    expect(row('pfsub_zofia')).toHaveTextContent('Service was not created');
    expect(row('pfsub_zofia')).toHaveTextContent('zofia@example.test · set-up failed, the customer is waiting');
    await waitFor(() => expect(topbarCount()).toBe(DEMO_ROWS + 1 + 1)); // + the demo event in manual_review

    await user.click(within(screen.getByTestId('admin-sidebar')).getByTestId('admin-nav-clients'));
    const table = await screen.findByTestId('customers');
    const zofia = within(table).getByTestId('client-zofia').closest('tr')!;
    expect(zofia).toHaveTextContent('Setup failed');
    expect(within(zofia).queryByText('Active')).not.toBeInTheDocument();
    const chip = within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: /^Setup failed/ });
    await user.click(chip);
    expect(table.querySelectorAll('tr[data-customer]')).toHaveLength(1);

    await user.click(within(table).getByTestId('client-zofia'));
    const drawer = await screen.findByTestId('admin-client');
    expect(drawer).toHaveTextContent('The set-up of this service failed');
    await user.click(within(drawer).getByTestId('adm-retry-provisioning'));
    await waitFor(() => expect(retry).toHaveBeenCalledWith('sub_zofia'));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Setup restarted'));
    await waitFor(() => expect(screen.queryByTestId('adm-retry-provisioning')).not.toBeInTheDocument());
    expect(api.getDb().adminCustomers.find((c) => c.id === 'sub_zofia')?.provisioningFailed).toBe(false);
    expect(router.state.location.search).toMatch(/client=sub_zofia/);
  });

  it('the button is only there for a failed set-up, and a refusal of the server (already started) is shown in the drawer', async () => {
    const user = userEvent.setup();
    const api = withConsole(undefined, { clients: [failedClient()] });
    vi.spyOn(api, 'retryAdminProvisioning').mockRejectedValue(new ApiError(makeProblem('transition_not_allowed', 409, 'x')));
    renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-anna'));
    expect(within(await screen.findByTestId('admin-client')).queryByTestId('adm-retry-provisioning')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByTestId('client-zofia'));
    const drawer = await screen.findByTestId('admin-client');
    await user.click(within(drawer).getByTestId('adm-retry-provisioning'));
    expect(await within(drawer).findByRole('alert')).toBeInTheDocument();
  });

  it('an instance in the state failed without a failed subscription is a row too (the client status is still pending)', async () => {
    const odd: AdminCustomerDto = { ...failedClient(), id: 'sub_ola2', email: 'ola2@example.test', subdomain: 'ola2', provisioningFailed: false };
    renderApp('/admin', withConsole(undefined, { clients: [odd] }));
    await waitFor(() => expect(keys().some((k) => k.startsWith('if'))).toBe(true));
    const li = list().getAllByTestId('admin-attention-item').find((x) => x.getAttribute('data-key')?.startsWith('if'))!;
    expect(li).toHaveTextContent('Instance was not created');
  });
});

describe('texts in PL, EN and DE', () => {
  const NEW_PATHS = [
    'att.webhookFailed', 'att.provisionFailed', 'att.provisionFailedD', 'att.instanceFailed', 'att.more', 'att.less', 'att.error', 'att.unread',
    'att.source.manualReview.t', 'att.source.manualReview.d', 'att.source.failedWebhooks.t', 'att.source.failedWebhooks.d', 'att.source.failedProvisioning.t', 'att.source.failedProvisioning.d',
    'att.source.failedCancellations.t', 'att.source.failedCancellations.d', 'att.source.other.t',
    'whReviewH', 'whReviewP', 'whFailedH', 'whFailedP', 'whLatestH', 'whRetry', 'whRetried', 'whRetriedReview', 'whMore',
    'retryProv', 'retryProvDone', 'provFailedP', 'status.provisionFailed', 'filters.provisionFailed',
  ];
  const at = (lang: string, path: string) => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], consoleText(lang));

  it('every new text exists in all three languages, and German and Polish are not copies of English', () => {
    for (const p of NEW_PATHS) {
      const [plT, enT, deT] = [at('pl', p), at('en', p), at('de', p)];
      for (const [lang, v] of [['pl', plT], ['en', enT], ['de', deT]] as const) expect(typeof v === 'string' && v.trim().length > 0, `${lang}.${p}`).toBe(true);
      expect(deT, `de.${p}`).not.toBe(enT);
      expect(plT, `pl.${p}`).not.toBe(enT);
    }
  });

  it('the problem texts of the two new codes exist in every language', () => {
    for (const [lang, m] of [['en', en], ['pl', pl], ['de', de]] as const) {
      for (const k of ['problem_not_failed', 'problem_webhook_retry_failed']) expect((m as Record<string, string>)[k], `${lang}.${k}`).toBeTruthy();
    }
  });

  it('the failed set-up reads in Polish and German on the screens', async () => {
    const user = userEvent.setup();
    await act(() => i18n.changeLanguage('de'));
    const api = withConsole([ev(40, 'failed', { lastError: 'db hiccup' })], { clients: [failedClient()] });
    const { unmount } = renderApp('/admin/payments', api);
    const failed = await screen.findByTestId('admin-webhooks-failed');
    expect(failed).toHaveTextContent('Mit Fehler beendet');
    expect(within(failed).getByRole('button', { name: 'Erneut verarbeiten' })).toBeInTheDocument();
    unmount();
    await act(() => i18n.changeLanguage('pl'));
    renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-zofia'));
    const drawer = await screen.findByTestId('admin-client');
    expect(within(drawer).getByTestId('adm-retry-provisioning')).toHaveTextContent('Ponów tworzenie');
    expect(drawer).toHaveTextContent('Błąd tworzenia');
    await act(() => i18n.changeLanguage('en'));
  });
});
