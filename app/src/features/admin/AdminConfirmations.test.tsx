import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedConsole } from '@/api/mock/adminConsole';
import type { Db } from '@/api/mock/db';
import { seedAdmin } from '@/api/mock/seed';
import type { AdminClientImpactDto, AdminCustomerDto, AdminWebhookDto, AdminWebhookReviewDto } from '@/api/types';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { consoleText } from './consoleText';

/*
 * PR-21 (AUD-023, AUD-174, AUD-179): the dangerous actions of the client drawer and of the webhook list ask first, and say what they will do as the SERVER counts it.
 * Made-up data only: `rodzina@example.test` with three people, `kontoNNN@example.test` for the rest.
 */

afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  await setupI18n('en');
});

const nr = (n: number) => String(n).padStart(3, '0');
const client = (n: number, over: Partial<AdminCustomerDto> = {}): AdminCustomerDto => ({
  id: `sub_${nr(n)}`,
  email: `konto${nr(n)}@example.test`,
  subdomain: `konto${nr(n)}`,
  plan: 'standard',
  accountStatus: 'active',
  suspendedByAdmin: false,
  billingMode: 'recurring',
  unrefundedPayments: [],
  paidWhileAdminSuspended: false,
  country: 'PL',
  region: 'eu-central',
  peopleInAccount: 1,
  mrrMinorEur: null,
  instanceState: 'online',
  ...over,
});
/** one account (`rodzina@example.test`) with three people next to a stranger */
const FAMILY = () => [
  client(1),
  client(2, { email: 'rodzina@example.test', subdomain: 'kasia-1', plan: 'trial', billingMode: 'manual_renewal', peopleInAccount: 3 }),
  client(3, { email: 'rodzina@example.test', subdomain: 'ola-2', peopleInAccount: 3 }),
  client(4, { email: 'rodzina@example.test', subdomain: 'jan-3', accountStatus: 'suspended', suspendedByAdmin: true, peopleInAccount: 3 }),
];
const apiOf = (rows: AdminCustomerDto[], setup?: (db: Db) => void) => makeApi((db) => {
  seedAdmin(db);
  db.adminCustomers = rows;
  setup?.(db);
});

const live = () => screen.getByTestId('live-region');
/** the text of an element is read with its white space collapsed (a no-break space in a price included), so the expected price is too */
const money = (minor: number, currency: 'PLN' | 'EUR') => formatMoney(minor, currency, 'en').replace(/\s+/g, ' ');
const openDrawer = async (id: string) => within(await screen.findByTestId('admin-client')).getByTestId(id);

/** the impact of the drawer actions as the server would answer it (fixed dates: nothing depends on today) */
const impact = (over: Partial<AdminClientImpactDto> = {}): AdminClientImpactDto => ({
  subscriptionId: 'sub_003',
  people: [{ subscriptionId: 'sub_003', subdomain: 'ola-2', planId: 'standard-month-eur', tier: 'standard', status: 'active', current: true }],
  suspend: { dataAfterSuspendDays: 60, warningDays: 14, deleteAfter: '2027-01-20T10:00:00.000Z', billingPaused: true },
  resume: { periodEnded: false, currentPeriodEnd: null, billingResumes: false },
  removePerson: { windowHours: 72, deleteAfter: '2026-10-12T10:00:00.000Z' },
  ...over,
});

describe('AUD-023: "Delete account" lists the people of the whole account, as the server has them', () => {
  it('the search narrows the list to ONE person, the account has THREE: the dialog names all three subdomains with their plan and state', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', apiOf(FAMILY()));
    await screen.findByTestId('client-konto001');
    await user.type(screen.getByRole('searchbox', { name: /search a client/i }), 'ola-2');
    await waitFor(() => expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(1)); // the list shows one person
    await user.click(screen.getByTestId('client-ola-2'));
    await user.click(await openDrawer('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    const list = await within(dlg).findByTestId('adm-delete-people');
    const rows = [...list.querySelectorAll('li')];
    expect(rows).toHaveLength(3);
    expect(rows.map((li) => li.textContent)).toEqual([
      expect.stringMatching(/kasia-1.*Trial.*Trial/),
      expect.stringMatching(/ola-2.*Hosting.*Active.*this person/),
      expect.stringMatching(/jan-3.*Hosting.*Suspended/),
    ]);
    expect(rows[1]).toHaveAttribute('data-current', 'true');
    expect(dlg).toHaveTextContent('every person (3)');
    expect(dlg).toHaveTextContent('Or delete only ola-2');
    expect(dlg).toHaveTextContent('The other people of the account (2)');
  });

  it('nothing can be deleted before the list has been read, and not before the e-mail of the account is typed', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const real = api.getAdminClientImpact.bind(api);
    vi.spyOn(api, 'getAdminClientImpact').mockImplementation(async (id, o) => { await gate; return real(id, o); });
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    expect(within(dlg).getByTestId('adm-delete-loading')).toBeInTheDocument();
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'rodzina@example.test');
    expect(within(dlg).getByTestId('adm-delete-confirm')).toBeDisabled(); // the e-mail is typed, the list is not here
    expect(within(dlg).getByTestId('adm-delete-person')).toBeDisabled();
    release();
    await within(dlg).findByTestId('adm-delete-people');
    expect(within(dlg).getByTestId('adm-delete-confirm')).toBeEnabled();
    expect(within(dlg).getByTestId('adm-delete-person')).toBeEnabled();
    await user.clear(within(dlg).getByTestId('adm-delete-email'));
    expect(within(dlg).getByTestId('adm-delete-confirm')).toBeDisabled();
    expect(within(dlg).getByTestId('adm-delete-person')).toBeDisabled();
  });

  it('a list that cannot be read says so, offers a retry and keeps both deletions off', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const real = api.getAdminClientImpact.bind(api);
    vi.spyOn(api, 'getAdminClientImpact').mockRejectedValueOnce(new ApiError(makeProblem('internal_error', 500, 'boom'))).mockImplementation((id, o) => real(id, o));
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    expect(await within(dlg).findByTestId('problem-alert')).toBeInTheDocument();
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'rodzina@example.test');
    expect(within(dlg).getByTestId('adm-delete-confirm')).toBeDisabled();
    expect(within(dlg).getByTestId('adm-delete-person')).toBeDisabled();
    await user.click(within(dlg).getByRole('button', { name: 'Try again' }));
    await within(dlg).findByTestId('adm-delete-people');
    expect(within(dlg).getByTestId('adm-delete-person')).toBeEnabled();
  });

  it('"Delete only this person": only that person goes (the customer\'s own removal path), the other two stay, the whole-account delete is not called', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const person = vi.spyOn(api, 'deleteCustomerPerson');
    const account = vi.spyOn(api, 'deleteCustomerAccount');
    const { router } = renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    await within(dlg).findByTestId('adm-delete-people');
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'Rodzina@Example.test');
    await user.click(within(dlg).getByTestId('adm-delete-person'));
    await waitFor(() => expect(person).toHaveBeenCalledWith('sub_003', 'Rodzina@Example.test'));
    expect(account).not.toHaveBeenCalled();
    await waitFor(() => expect(live()).toHaveTextContent('Person ola-2 scheduled for deletion. The other people of the account stay.'));
    await waitFor(() => expect(router.state.location.search).not.toMatch(/client=/));
    expect(api.getDb().adminCustomers.map((c) => c.subdomain)).toEqual(['konto001', 'kasia-1', 'jan-3']);
  });

  it('a wrong e-mail keeps both buttons off; the refusal of the server (e.g. support role: 403) stays in the dialog', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    vi.spyOn(api, 'deleteCustomerPerson').mockRejectedValue(new ApiError(makeProblem('forbidden', 403, 'Only the owner of the panel can delete accounts')));
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    await within(dlg).findByTestId('adm-delete-people');
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'ktos-inny@example.test');
    expect(within(dlg).getByTestId('adm-delete-person')).toBeDisabled();
    await user.clear(within(dlg).getByTestId('adm-delete-email'));
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'rodzina@example.test');
    await user.click(within(dlg).getByTestId('adm-delete-person'));
    expect(await within(dlg).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('adm-delete-dialog')).toBeInTheDocument();
    expect(api.getDb().adminCustomers).toHaveLength(4);
  });
});

describe('AUD-174: "Suspend" and "Resume" ask first, say what happens and want a reason', () => {
  it('suspend without a reason – the button is off (also for spaces only and for 2 characters); the click on "Suspend" only opens the dialog', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const suspend = vi.spyOn(api, 'suspendCustomer');
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-ola-2'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    expect(suspend).not.toHaveBeenCalled(); // one click no longer suspends
    await within(dlg).findByTestId('adm-suspend-effects');
    const confirm = within(dlg).getByTestId('adm-suspend-confirm');
    expect(confirm).toBeDisabled();
    const reason = within(dlg).getByTestId('adm-suspend-reason');
    await user.type(reason, '     ');
    expect(confirm).toBeDisabled();
    await user.clear(reason);
    await user.type(reason, ' ab ');
    expect(confirm).toBeDisabled();
    await user.type(reason, 'c');
    expect(confirm).toBeEnabled();
    expect(suspend).not.toHaveBeenCalled();
  });

  it('the dialog names the effects with the dates from the server; the pause of charging at the payment provider is named only when the server pauses it', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const ask = vi.spyOn(api, 'getAdminClientImpact').mockResolvedValue(impact());
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-ola-2'));
    let dlg = await screen.findByTestId('adm-suspend-dialog');
    const effects = await within(dlg).findByTestId('adm-suspend-effects');
    const lines = [...effects.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/Nightscout of this person is stopped.*alarms of this person, low glucose and no data included, stop going out/);
    expect(lines[1]).toMatch(/e-mail about the suspension/);
    expect(lines[2]).toBe(`The data is deleted ${formatDate('2027-01-20T10:00:00.000Z', 'en')} at the earliest: after 60 days of suspension the customer gets a warning, then has 14 more days. Resuming resets this date.`);
    expect(lines[3]).toMatch(/will not restore the account.*To refund/);
    expect(lines[4]).toBe('Charging at the payment provider is paused: the invoices of the recurring subscription during the suspension are voided, so the customer pays nothing for that time. Resuming starts charging again.');
    expect(ask).toHaveBeenCalledWith('sub_003', expect.anything());

    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('adm-ola-2')).toHaveFocus()); // a dialog opened from code gives the focus back to the button
    ask.mockResolvedValue(impact({ suspend: { dataAfterSuspendDays: 60, warningDays: 14, deleteAfter: '2027-01-20T10:00:00.000Z', billingPaused: false } }));
    await user.click(await openDrawer('adm-ola-2'));
    dlg = await screen.findByTestId('adm-suspend-dialog');
    await waitFor(() => expect([...within(dlg).getByTestId('adm-suspend-effects').querySelectorAll('li')]).toHaveLength(4)); // no line about the provider
    expect(dlg).not.toHaveTextContent('payment provider');
  });

  it('"Suspend" with a reason: the server gets the trimmed reason, the toast carries the date from the answer, the client shows as suspended', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const suspend = vi.spyOn(api, 'suspendCustomer');
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-ola-2'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    expect(dlg).toHaveAccessibleName('Suspend rodzina@example.test (ola-2)?');
    await within(dlg).findByTestId('adm-suspend-effects');
    await user.type(within(dlg).getByTestId('adm-suspend-reason'), '  The family asked for it while they travel  ');
    await user.click(within(dlg).getByTestId('adm-suspend-confirm'));
    await waitFor(() => expect(suspend).toHaveBeenCalledWith('sub_003', 'The family asked for it while they travel'));
    await waitFor(() => expect(live()).toHaveTextContent(/Suspended: rodzina@example\.test \(ola-2\)\. The data is deleted .* at the earliest\./));
    await waitFor(() => expect(screen.queryByTestId('adm-suspend-dialog')).not.toBeInTheDocument());
    expect(api.getDb().adminCustomers.find((c) => c.id === 'sub_003')).toMatchObject({ accountStatus: 'suspended', suspendedByAdmin: true });
  });

  it('"Resume" of a suspension by the admin asks for a reason too (the unsuspend route); the effects are the restart, the reset of the date, the e-mail and charging again', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    const resume = vi.spyOn(api, 'resumeCustomer');
    renderApp('/admin/clients?client=sub_004', api);
    await user.click(await openDrawer('adm-jan-3'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    const lines = [...(await within(dlg).findByTestId('adm-suspend-effects')).querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(lines).toEqual([
      'The Nightscout of this person is started again and their alarms go out again.',
      'The date the data is deleted is reset.',
      'The customer gets an e-mail that the service is restored.',
      'Charging at the payment provider, paused by the suspension, starts again. Invoices voided during the suspension are not charged later; the next one comes on the usual date.',
    ]);
    const confirm = within(dlg).getByTestId('adm-suspend-confirm');
    expect(confirm).toBeDisabled();
    await user.type(within(dlg).getByTestId('adm-suspend-reason'), 'The trip is over');
    await user.click(confirm);
    await waitFor(() => expect(resume).toHaveBeenCalledWith('sub_004', true, 'The trip is over'));
    await waitFor(() => expect(live()).toHaveTextContent('Resumed: rodzina@example.test (jan-3)'));
    expect(api.getDb().adminCustomers.find((c) => c.id === 'sub_004')?.accountStatus).toBe('active');
  });

  it('"Resume" names charging again only when the server resumes it: charging paused for another reason stays paused and the dialog does not promise it', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    vi.spyOn(api, 'getAdminClientImpact').mockResolvedValue(impact({ resume: { periodEnded: false, currentPeriodEnd: null, billingResumes: false } }));
    renderApp('/admin/clients?client=sub_004', api);
    await user.click(await openDrawer('adm-jan-3'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    const lines = [...(await within(dlg).findByTestId('adm-suspend-effects')).querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(lines).toHaveLength(3);
    expect(dlg).not.toHaveTextContent('payment provider');
  });

  it('"Resume" of an account suspended for non-payment says that no payment is recorded and, when the period ended, that the scheduler suspends it again', async () => {
    const user = userEvent.setup();
    const rows = FAMILY();
    rows[3] = client(4, { email: 'rodzina@example.test', subdomain: 'jan-3', accountStatus: 'suspended', suspendedByAdmin: false, billingMode: 'manual_renewal' });
    const api = apiOf(rows);
    const resume = vi.spyOn(api, 'resumeCustomer');
    vi.spyOn(api, 'getAdminClientImpact').mockResolvedValue(impact({ resume: { periodEnded: true, currentPeriodEnd: '2026-10-01T10:00:00.000Z', billingResumes: false } }));
    renderApp('/admin/clients?client=sub_004', api);
    await user.click(await openDrawer('adm-jan-3'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    const effects = await within(dlg).findByTestId('adm-suspend-effects');
    expect(effects).toHaveTextContent('This account was suspended for non-payment. Resuming does not record a payment.');
    expect(effects).toHaveTextContent(`The billing period ended on ${formatDate('2026-10-01T10:00:00.000Z', 'en')} and resuming does not extend it. Without a payment the system suspends the account again at its next check.`);
    await user.type(within(dlg).getByTestId('adm-suspend-reason'), 'Paid by transfer, checking');
    await user.click(within(dlg).getByTestId('adm-suspend-confirm'));
    await waitFor(() => expect(resume).toHaveBeenCalledWith('sub_004', false, 'Paid by transfer, checking')); // suspended by non-payment: the resume route
  });

  it('a refusal of the server stays in the dialog and the reason is kept', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY());
    vi.spyOn(api, 'suspendCustomer').mockRejectedValue(new ApiError(makeProblem('transition_not_allowed', 409, 'Cannot suspend from pending_payment')));
    renderApp('/admin/clients?client=sub_003', api);
    await user.click(await openDrawer('adm-ola-2'));
    const dlg = await screen.findByTestId('adm-suspend-dialog');
    await within(dlg).findByTestId('adm-suspend-effects');
    await user.type(within(dlg).getByTestId('adm-suspend-reason'), 'Wakacje rodziny');
    await user.click(within(dlg).getByTestId('adm-suspend-confirm'));
    expect(await within(dlg).findByRole('alert')).toBeInTheDocument();
    expect(within(dlg).getByTestId('adm-suspend-reason')).toHaveValue('Wakacje rodziny');
    expect(api.getDb().adminCustomers.find((c) => c.id === 'sub_003')?.accountStatus).toBe('active');
  });
});

/** a console whose only event waiting for a decision is the one given (and its review) */
const withEvent = (w: AdminWebhookDto, review: Partial<AdminWebhookReviewDto> = {}) => (db: Db) => {
  const c = (db.adminConsole = seedConsole(db.adminCustomers, Date.now()));
  c.webhooks = [w];
  c.reviews = { [w.id]: { id: w.id, type: w.type, status: w.status, receivedAt: w.receivedAt, reason: w.lastError, customer: null, received: null, expected: [], ...review } };
};
const waiting = (over: Partial<AdminWebhookDto> = {}): AdminWebhookDto => ({
  id: 301, provider: 'stripe', eventId: 'evt_301', type: 'invoice.paid', status: 'manual_review', receivedAt: '2026-10-07T08:00:00.000Z', processedAt: null, attempts: 1, lastError: 'amount_or_currency_mismatch', resolution: null, ...over,
});

describe('AUD-179: "Approve" shows the money and the customer, wants a reason and tells the truth about the result', () => {
  it('a click on "Approve" opens a dialog with the customer, the amount expected and the amount received; nothing is sent before the confirmation, which wants a reason', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting(), {
      customer: { subscriptionId: 'sub_003', email: 'rodzina@example.test', subdomain: 'ola-2' },
      received: { amountMinor: 200, currency: 'PLN' },
      expected: [{ amountMinor: 2900, currency: 'PLN' }],
    }));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    await user.click(await within(await screen.findByTestId('admin-webhooks')).findByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await within(dlg).findByTestId('adm-wh-amounts');
    expect(resolve).not.toHaveBeenCalled();
    expect(within(dlg).getByTestId('adm-wh-customer')).toHaveTextContent('rodzina@example.test');
    expect(within(dlg).getByTestId('adm-wh-customer')).toHaveTextContent('ola-2');
    expect(within(dlg).getByTestId('adm-wh-expected')).toHaveTextContent(money(2900, 'PLN'));
    expect(within(dlg).getByTestId('adm-wh-received')).toHaveTextContent(money(200, 'PLN'));
    expect(within(dlg).getByTestId('adm-wh-diff')).toHaveTextContent(`−${money(2700, 'PLN')}`);
    expect(within(dlg).getByTestId('adm-wh-reason-code')).toHaveTextContent('The amount or currency of the payment differs from the expected one.');
    expect(within(dlg).getByTestId('adm-wh-effect')).toHaveTextContent('extends the billing period of the customer although the amount differs');
    const confirm = within(dlg).getByTestId('adm-wh-confirm');
    expect(confirm).toBeDisabled();
    await user.type(within(dlg).getByTestId('adm-wh-note'), '   ');
    expect(confirm).toBeDisabled();
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Paid after a discount');
    expect(confirm).toBeEnabled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('an approval that settled the event: the reason of the admin goes to the server, the toast says what the server did, the event leaves the waiting list', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting(), { received: { amountMinor: 200, currency: 'PLN' }, expected: [{ amountMinor: 2900, currency: 'PLN' }] }));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    await user.click(await within(box).findByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await within(dlg).findByTestId('adm-wh-amounts');
    await user.type(within(dlg).getByTestId('adm-wh-note'), '  Paid after a discount  ');
    await user.click(within(dlg).getByTestId('adm-wh-confirm'));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(301, 'approve', 'Paid after a discount'));
    await waitFor(() => expect(live()).toHaveTextContent('Approved: the event was applied.'));
    await waitFor(() => expect(screen.queryByTestId('adm-wh-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(box).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument());
  });

  it('approve with the result manual_review (a dispute): a message that nothing changed with the reason, no "resolved" toast, the event stays and can still be rejected', async () => {
    const user = userEvent.setup();
    const dispute = waiting({ id: 302, eventId: 'evt_302', type: 'charge.dispute.created', lastError: 'dispute_opened' });
    const api = apiOf(FAMILY(), withEvent(dispute, { customer: { subscriptionId: 'sub_003', email: 'rodzina@example.test', subdomain: 'ola-2' } }));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    await user.click(await within(box).findByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await within(dlg).findByTestId('adm-wh-customer');
    expect(within(dlg).queryByTestId('adm-wh-amounts')).not.toBeInTheDocument(); // not a payment
    expect(within(dlg).getByTestId('adm-wh-effect')).toHaveTextContent('Approving may change nothing');
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Checked at the provider');
    await user.click(within(dlg).getByTestId('adm-wh-confirm'));
    const wait = await within(dlg).findByTestId('adm-wh-waiting');
    expect(resolve).toHaveBeenCalledWith(302, 'approve', 'Checked at the provider');
    expect(wait).toHaveTextContent('The approval changed nothing: the event still waits for a decision.');
    expect(wait).toHaveTextContent('Reason: The customer opened a dispute at the payment provider.');
    expect(live()).not.toHaveTextContent('Event resolved');
    expect(live()).not.toHaveTextContent('Approved');
    await user.click(within(dlg).getByTestId('adm-wh-close'));
    await waitFor(() => expect(screen.queryByTestId('adm-wh-dialog')).not.toBeInTheDocument());
    expect(within(box).getByRole('button', { name: 'Approve' })).toBeInTheDocument(); // still on the list, waiting
    expect(api.getDb().adminConsole?.webhooks?.[0]).toMatchObject({ id: 302, status: 'manual_review', resolution: null });
    // "Reject" closes it, with the reason of the admin (R2B-2: it is no longer one click with a fixed phrase)
    await user.click(within(box).getByRole('button', { name: 'Reject' }));
    const rej = await screen.findByTestId('adm-wh-reject-dialog');
    await user.type(within(rej).getByTestId('adm-wh-reject-note'), 'Settled outside the system');
    await user.click(within(rej).getByTestId('adm-wh-reject-confirm'));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(302, 'reject', 'Settled outside the system'));
    await waitFor(() => expect(within(box).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument());
  });

  it('somebody was first (409 not_in_review): the dialog says so and the list is read again', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const list = vi.spyOn(api, 'listAdminWebhooks');
    vi.spyOn(api, 'resolveAdminWebhook').mockRejectedValue(new ApiError(makeProblem('not_in_review', 409, 'Event is not awaiting manual review')));
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    await user.click(await within(box).findByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await within(dlg).findByTestId('adm-wh-event');
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Second decision');
    const before = list.mock.calls.length;
    await user.click(within(dlg).getByTestId('adm-wh-confirm'));
    expect(await within(dlg).findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it('an event that no longer waits (status changed since the list was read) cannot be approved from the dialog', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const real = api.getAdminWebhookReview.bind(api);
    vi.spyOn(api, 'getAdminWebhookReview').mockImplementation(async (id, o) => ({ ...(await real(id, o)), status: 'processed' }));
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    await user.click(await within(box).findByRole('button', { name: 'Approve' }));
    const dlg = await screen.findByTestId('adm-wh-dialog');
    expect(await within(dlg).findByTestId('adm-wh-gone')).toHaveTextContent('This event no longer waits for a decision (status: OK).');
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Too late');
    expect(within(dlg).getByTestId('adm-wh-confirm')).toBeDisabled();
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(within(box).getByRole('button', { name: 'Approve' })).toHaveFocus()); // the focus goes back to the button that opened the dialog
  });
});

describe('R2B-2: "Reject" asks for a reason, as "Approve", "Suspend" and "Resume" do', () => {
  const openReject = async (user: ReturnType<typeof userEvent.setup>, box: HTMLElement) => {
    await user.click(await within(box).findByRole('button', { name: 'Reject' }));
    return screen.findByTestId('adm-wh-reject-dialog');
  };

  it('a click on "Reject" only opens a dialog and sends nothing; the button that confirms stays off without a reason (also for spaces only and for 2 characters)', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const dlg = await openReject(user, await screen.findByTestId('admin-webhooks'));
    expect(resolve).not.toHaveBeenCalled(); // one click no longer rejects
    const confirm = within(dlg).getByTestId('adm-wh-reject-confirm');
    expect(confirm).toBeDisabled();
    const note = within(dlg).getByTestId('adm-wh-reject-note');
    await user.type(note, '     ');
    expect(confirm).toBeDisabled();
    await user.clear(note);
    await user.type(note, ' ab ');
    expect(confirm).toBeDisabled();
    await user.type(note, 'c');
    expect(confirm).toBeEnabled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('the dialog names the event, why it waits and what rejecting does; it needs no read of the review, so it opens at once', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const review = vi.spyOn(api, 'getAdminWebhookReview');
    renderApp('/admin/payments', api);
    const dlg = await openReject(user, await screen.findByTestId('admin-webhooks'));
    expect(dlg).toHaveAccessibleName('Reject this event?');
    expect(within(dlg).getByTestId('adm-wh-reject-event')).toHaveTextContent(`invoice.paid · received ${formatDateTime('2026-10-07T08:00:00.000Z', 'en')}`);
    expect(within(dlg).getByTestId('adm-wh-reject-why')).toHaveTextContent('The amount or currency of the payment differs from the expected one.');
    expect(within(dlg).getByTestId('adm-wh-reject-effect')).toHaveTextContent('Rejecting closes the event without applying it');
    expect(within(dlg).getByTestId('adm-wh-reject-effect')).toHaveTextContent('cannot be approved afterwards');
    expect(within(dlg).getByTestId('adm-wh-reject-effect')).toHaveTextContent('Rejecting refunds nothing');
    expect(review).not.toHaveBeenCalled();
  });

  it('the reason of the admin goes to the server trimmed, the toast says the event is rejected, the event leaves the waiting list and the dialog closes', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    const dlg = await openReject(user, box);
    await user.type(within(dlg).getByTestId('adm-wh-reject-note'), '  Settled outside the system, the customer paid by transfer  ');
    await user.click(within(dlg).getByTestId('adm-wh-reject-confirm'));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(301, 'reject', 'Settled outside the system, the customer paid by transfer'));
    await waitFor(() => expect(live()).toHaveTextContent('Rejected: the event is closed without effect.'));
    await waitFor(() => expect(screen.queryByTestId('adm-wh-reject-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(box).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument());
    expect(api.getDb().adminConsole?.webhooks?.[0]).toMatchObject({ id: 301, status: 'rejected', resolution: 'rejected' });
  });

  it('two quick clicks on the confirmation are one request', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const real = api.resolveAdminWebhook.bind(api);
    const resolve = vi.spyOn(api, 'resolveAdminWebhook').mockImplementation(async (id, resolution, reason) => { await gate; return real(id, resolution, reason); });
    renderApp('/admin/payments', api);
    const dlg = await openReject(user, await screen.findByTestId('admin-webhooks'));
    await user.type(within(dlg).getByTestId('adm-wh-reject-note'), 'Settled outside the system');
    await user.dblClick(within(dlg).getByTestId('adm-wh-reject-confirm'));
    expect(resolve).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(screen.queryByTestId('adm-wh-reject-dialog')).not.toBeInTheDocument());
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('somebody was first (409 not_in_review): the dialog says so, the reason is kept and the list is read again', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const list = vi.spyOn(api, 'listAdminWebhooks');
    vi.spyOn(api, 'resolveAdminWebhook').mockRejectedValue(new ApiError(makeProblem('not_in_review', 409, 'Event is not awaiting manual review')));
    renderApp('/admin/payments', api);
    const dlg = await openReject(user, await screen.findByTestId('admin-webhooks'));
    await user.type(within(dlg).getByTestId('adm-wh-reject-note'), 'Second decision');
    const before = list.mock.calls.length;
    await user.click(within(dlg).getByTestId('adm-wh-reject-confirm'));
    expect(await within(dlg).findByRole('alert')).toBeInTheDocument();
    expect(within(dlg).getByTestId('adm-wh-reject-note')).toHaveValue('Second decision');
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByTestId('adm-wh-reject-dialog')).toBeInTheDocument();
  });

  it('"Cancel" sends nothing, leaves the event on the list and gives the focus back to the "Reject" button', async () => {
    const user = userEvent.setup();
    const api = apiOf(FAMILY(), withEvent(waiting()));
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    const dlg = await openReject(user, box);
    await user.type(within(dlg).getByTestId('adm-wh-reject-note'), 'Changed my mind');
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('adm-wh-reject-dialog')).not.toBeInTheDocument());
    expect(resolve).not.toHaveBeenCalled();
    await waitFor(() => expect(within(box).getByRole('button', { name: 'Reject' })).toHaveFocus());
    expect(api.getDb().adminConsole?.webhooks?.[0]).toMatchObject({ id: 301, status: 'manual_review', resolution: null });
  });
});

describe('texts: the dialogs are in Polish, English and German', () => {
  type Tree = { [k: string]: string | Tree };
  const leaves = (o: Tree, path = ''): Array<[string, string]> =>
    Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[`${path}${k}`, v] as [string, string]] : leaves(v, `${path}${k}.`)));
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
  const blocks = (lang: string): Array<[string, string]> => {
    const T = consoleText(lang);
    // fromEntries loses the nested shape for the helper; the blocks are plain objects of strings
    return [
      ...leaves(T.del as unknown as Tree, 'del.'),
      ...leaves(T.confirm as unknown as Tree, 'confirm.'),
      ...leaves(T.whApprove as unknown as Tree, 'whApprove.'),
      ...leaves(T.whReject as unknown as Tree, 'whReject.'),
    ];
  };

  it('the same keys and the same {placeholders} in pl, en and de, and no German or Polish text that is just the English one', () => {
    const en = new Map(blocks('en'));
    for (const lang of ['pl', 'de']) {
      const other = new Map(blocks(lang));
      expect([...other.keys()].sort()).toEqual([...en.keys()].sort());
      for (const [k, v] of other) {
        expect(vars(v), `${lang} ${k}`).toEqual(vars(en.get(k)!));
        expect(v.trim(), `${lang} ${k}`).not.toBe('');
        if (!['whApprove.or', 'whApprove.reasons.transition_denied'].includes(k) && en.get(k)!.length > 8) expect(v, `${lang} ${k} is the English text`).not.toBe(en.get(k));
      }
    }
  });

  it('the dialogs render in Polish and German (the title and the buttons)', async () => {
    const user = userEvent.setup();
    for (const [lang, title, suspendBtn] of [['pl', 'Zawiesić rodzina@example.test (ola-2)?', 'Zawieś'], ['de', 'rodzina@example.test (ola-2) sperren?', 'Sperren']] as const) {
      await act(() => setupI18n(lang));
      const { unmount } = renderApp('/admin/clients?client=sub_003', apiOf(FAMILY()));
      await user.click(await openDrawer('adm-ola-2'));
      const dlg = await screen.findByTestId('adm-suspend-dialog');
      expect(dlg).toHaveAccessibleName(title);
      await within(dlg).findByTestId('adm-suspend-effects');
      expect(within(dlg).getByTestId('adm-suspend-confirm')).toHaveTextContent(suspendBtn);
      unmount();
    }
    await act(() => setupI18n('en'));
  });

  it('the dialog of "Reject" renders in Polish and German (the title, the reason field and the buttons)', async () => {
    const user = userEvent.setup();
    for (const [lang, button, title, label, confirmBtn] of [
      ['pl', 'Odrzuć', 'Odrzucić zdarzenie?', 'Powód odrzucenia (zapisywany w dzienniku audytu)', 'Odrzuć zdarzenie'],
      ['de', 'Ablehnen', 'Dieses Ereignis ablehnen?', 'Grund der Ablehnung (im Audit-Protokoll gespeichert)', 'Ereignis ablehnen'],
    ] as const) {
      await act(() => setupI18n(lang));
      const { unmount } = renderApp('/admin/payments', apiOf(FAMILY(), withEvent(waiting())));
      const box = await screen.findByTestId('admin-webhooks');
      await user.click(await within(box).findByRole('button', { name: button }));
      const dlg = await screen.findByTestId('adm-wh-reject-dialog');
      expect(dlg).toHaveAccessibleName(title);
      expect(within(dlg).getByLabelText(label)).toBe(within(dlg).getByTestId('adm-wh-reject-note'));
      expect(within(dlg).getByTestId('adm-wh-reject-confirm')).toHaveTextContent(confirmBtn);
      unmount();
    }
    await act(() => setupI18n('en'));
  });
});
