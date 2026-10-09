import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { DEMO_SUBDOMAIN, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * R2B-3 (owner's decisions 9.10.2026): Data sources are outside the plan, like the "no data" alarm, and the Notifications screen is always there,
 * also when nobody has `screen_alerts`: the free part works (the "no data" and urgent-low alarms, recipients and channels, switching any alarm
 * off), the paid rules show locked with the plan.
 */

const drop = (db: Db, ...keys: string[]) => {
  db.subscription!.entitlements = db.subscription!.entitlements.filter((e) => !keys.includes(e.key));
};

describe('R2B-3: Data sources and Notifications without the plan', () => {
  it('Data sources: the menu never locks them and a person without screen_sources gets the whole screen', async () => {
    await setupI18n('en');
    renderApp('/dashboard/sources', makeApi((db) => { seedCustomer(db); drop(db, 'screen_sources'); }));
    expect(await screen.findByTestId('sources')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    expect(await screen.findByTestId(`source-${DEMO_SUBDOMAIN}`)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('nav-sources')[0]).not.toHaveAttribute('data-locked'));
    expect(screen.queryByTestId('nav-plan-badge-sources')).not.toBeInTheDocument();
  });

  it('Notifications, nobody has screen_alerts: the screen and the free part work, paid rules and quiet hours are locked and can only be switched off', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => { seedCustomer(db); drop(db, 'screen_alerts'); });
    renderApp('/dashboard/alerts', api);
    expect(await screen.findByTestId('alerts')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('nav-alerts')[0]).not.toHaveAttribute('data-locked'));
    expect(await screen.findByTestId('plan-readonly')).toHaveAttribute('data-feature', 'screen_alerts');

    // the free rules: no lock, every setting works
    for (const rule of ['no_data', 'urgent_low']) {
      const row = screen.getByTestId(`alert-rule-${rule}`);
      expect(within(row).queryByTestId('alert-rule-locked'), rule).not.toBeInTheDocument();
      expect(within(row).getByTestId('alert-threshold'), rule).toBeEnabled();
    }
    // a paid rule that is on: locked, no threshold or channels, the switch only turns it off
    const low = () => screen.getByTestId('alert-rule-low');
    expect(within(low()).getByTestId('alert-rule-locked')).toBeInTheDocument();
    expect(within(low()).queryByTestId('alert-threshold')).not.toBeInTheDocument();
    await user.click(within(low()).getByTestId('alert-switch'));
    await waitFor(() => expect(within(low()).getByTestId('alert-switch')).toHaveAttribute('aria-checked', 'false'));
    expect(within(low()).getByTestId('alert-switch')).toBeDisabled(); // back on only with the plan
    expect(within(screen.getByTestId('alert-rule-fast_drop')).getByTestId('alert-switch')).toBeDisabled();
    // quiet hours (on by default) are locked too: switching them off works, the hours are not offered
    const quiet = screen.getByTestId('alerts-quiet');
    expect(within(quiet).queryByTestId('alerts-quiet-start')).not.toBeInTheDocument();
    await user.click(within(quiet).getByTestId('alerts-quiet-switch'));
    await waitFor(() => expect(within(screen.getByTestId('alerts-quiet')).getByTestId('alerts-quiet-switch')).toHaveAttribute('aria-checked', 'false'));
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();

    // recipients and channels are free
    await user.click(screen.getByTestId('alerts-add-recipient-open'));
    await user.type(screen.getByTestId('alerts-add-name'), 'Grandma');
    await user.selectOptions(screen.getByTestId('alerts-add-kind'), 'none');
    await user.click(screen.getByTestId('alerts-add-submit'));
    await waitFor(() => expect(screen.getAllByTestId('alerts-recipient').some((r) => r.textContent?.includes('Grandma'))).toBe(true));
  });
});
