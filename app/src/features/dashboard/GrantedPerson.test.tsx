import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

type Grant = NonNullable<NonNullable<Parameters<typeof seedCustomer>[1]>['grant']>;
/** the trial account GlucareHub gave a plan for free (admin console › Special access) */
const withGrant = (grant: Grant) => makeApi((db) => seedCustomer(db, { planId: 'trial-14d', billingMode: 'manual_renewal', grant }));

/** People page + Plan & invoices for an account whose access was GRANTED (the "friend" account: Plus, no end date) – it must not look like a trial. */
describe('access granted by GlucareHub', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('no end date: "Access granted" instead of the trial, no payment prompt, the card names plan, reason and validity', async () => {
    renderApp('/dashboard/people', withGrant({ plan: 'plus', untilDays: null, reason: 'family' }));
    const banner = await screen.findByTestId('grant-banner');
    expect(banner).toHaveTextContent('Access granted by GlucareHub');
    expect(banner).toHaveTextContent('no end date');
    expect(screen.getByTestId('sub-badge')).toHaveTextContent('Access granted');
    expect(within(screen.getByTestId('instance-list')).getByRole('link')).toHaveTextContent('Access granted');
    expect(screen.queryByText(/Free trial/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose plan and pay' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('cancel-sub')).not.toBeInTheDocument();
    expect(screen.queryByTestId('change-plan')).not.toBeInTheDocument();
    const card = screen.getByRole('region', { name: /Subscription & billing/ });
    expect(card).toHaveTextContent('Plus');
    expect(card).toHaveTextContent('Family & friends');
    expect(card).toHaveTextContent('no end date');
    expect(card).toHaveTextContent('Not applicable');
    expect(card).not.toHaveTextContent('Not added yet');
    expect(within(card).queryByRole('link', { name: 'See plans' })).not.toBeInTheDocument(); // nothing ends, so nothing to choose
  });

  it('with an end date: shows it, names the reminder a week earlier and links to the plans', async () => {
    renderApp('/dashboard/people', withGrant({ plan: 'hosting', untilDays: 80, reason: 'tester' }));
    const banner = await screen.findByTestId('grant-banner');
    expect(banner).toHaveTextContent(/You do not have to pay until/);
    expect(banner).toHaveTextContent('A week before it ends we will remind you');
    expect(screen.getByTestId('grant-see-plans')).toHaveAttribute('href', '/dashboard/billing');
    const card = screen.getByRole('region', { name: /Subscription & billing/ });
    expect(card).toHaveTextContent('Beta tester');
    expect(card).toHaveTextContent(/until /);
    expect(within(card).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/dashboard/billing');
  });

  it('a grant limited to OTHER people does not cover this person: the normal trial state is shown', async () => {
    const api = withGrant({ plan: 'plus', untilDays: null, reason: 'family', instanceIds: ['00000000-0000-4000-8000-000000000000'] });
    renderApp('/dashboard/people', api);
    expect(await screen.findByTestId('trial-upgrade')).toBeInTheDocument();
    expect(screen.queryByTestId('grant-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('sub-badge')).toHaveTextContent('Free trial');
  });

  it('a grant that lists this person covers them', async () => {
    const api = withGrant({ plan: 'plus', untilDays: null, reason: 'family' });
    const db = api.getDb();
    db.subscription!.grant = { ...db.subscription!.grant!, instanceIds: [db.instance!.id] };
    renderApp('/dashboard/people', api);
    expect(await screen.findByTestId('grant-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
  });

  it('Your plan shows the plan it grants and its validity, not the free trial, and offers no upgrade', async () => {
    renderApp('/dashboard/billing', withGrant({ plan: 'plus', untilDays: null, reason: 'family' }));
    const plan = await screen.findByTestId(/^your-plan-/);
    expect(within(plan).getByRole('heading', { level: 3 })).toHaveTextContent('Plus');
    expect(plan).toHaveTextContent('Family & friends · no end date');
    expect(plan).not.toHaveTextContent('Free trial');
    expect(within(plan).queryByTestId('your-plan-upgrade')).not.toBeInTheDocument();
    expect(screen.getByTestId('billing-status')).toHaveTextContent('Access granted by GlucareHub');
  });
});

describe('instance address on the People page', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('shows the address with a copy button that copies the full URL', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db)));
    const host = (await screen.findByTestId('instance-address')).textContent ?? '';
    expect(host).toMatch(/^[a-z0-9.-]+$/);
    await user.click(screen.getByTestId('copy-address'));
    expect(await navigator.clipboard.readText()).toBe(`https://${host}`);
    expect(screen.getByTestId('copy-address')).toHaveAccessibleName('Address copied');
  });

  it('after the domain cutover the new address is shown with the previous one as a note until its end date', async () => {
    const api = makeApi((db) => seedCustomer(db));
    const inst = api.getDb().instance!;
    inst.url = 'https://patrycja.glucarehub.com';
    inst.legacyHost = 'patrycja-gh.xyz-365.com';
    inst.legacyUntil = new Date(Date.now() + 40 * 86_400_000).toISOString();
    renderApp('/dashboard/people', api);
    expect(await screen.findByTestId('instance-address')).toHaveTextContent('patrycja.glucarehub.com');
    expect(screen.getByTestId('instance-address')).not.toHaveTextContent('xyz-365');
    const note = screen.getByTestId('legacy-host');
    expect(note).toHaveTextContent('patrycja-gh.xyz-365.com');
  });
});
