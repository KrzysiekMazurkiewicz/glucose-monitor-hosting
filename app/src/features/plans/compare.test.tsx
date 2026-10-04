import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PlanDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { PANEL_FEATURES } from './offer';

const px = (priceMinor: number) => ({ priceMinor, purchasable: true });
const base = { description: '', recommended: false, trialDays: null, prices: {} };
const trial: PlanDto = { ...base, id: 'trial', name: 'Trial', tier: 'trial', intervals: [], sortOrder: 0, trialDays: 14, features: [{ key: 'backups', labelEn: 'Backups', labelPl: 'Kopie zapasowe' }] };
const standard: PlanDto = { ...base, id: 'standard', name: 'Standard', tier: 'standard', intervals: ['month', 'year'], sortOrder: 10, features: trial.features, prices: { month: { EUR: px(349) }, year: { EUR: px(3490) } } };
const plus: PlanDto = {
  ...base, id: 'plus', name: 'Plus', tier: 'plus', intervals: ['year'], sortOrder: 20,
  features: [...trial.features, { key: 'aaps_build', labelEn: 'AAPS build', labelPl: 'Budowanie AAPS' }],
  prices: { year: { EUR: px(6000) } },
};

describe('pricing on the landing page', () => {
  it('lists every panel feature as included in every plan, next to the plan modules', async () => {
    await setupI18n('en');
    const api = makeApi();
    api.getPlans = async () => ({ suggestedCurrency: 'EUR', items: [trial, standard, plus] });
    renderApp('/', api);
    const table = within(await screen.findByRole('table'));
    expect(table.getByRole('rowheader', { name: 'AAPS build' })).toBeInTheDocument();
    for (const name of ['School pack – card and link for the teacher', 'Telegram and e-mail notifications for the family', 'Devices & supplies with reminders']) {
      const row = table.getByRole('rowheader', { name }).closest('tr')!;
      expect(within(row).getAllByText('Included')).toHaveLength(3);
    }
    expect(table.getAllByRole('rowheader')).toHaveLength(2 + PANEL_FEATURES.length);
    expect(screen.getAllByTestId('plan-all-features')[0]).toHaveTextContent(`+ ${PANEL_FEATURES.length} panel features`);
  });

  it('names the differentiating features in German, not with the English API label', async () => {
    await setupI18n('de');
    const api = makeApi();
    api.getPlans = async () => ({ suggestedCurrency: 'EUR', items: [trial, standard, plus] });
    renderApp('/', api);
    const table = within(await screen.findByRole('table'));
    expect(table.getByRole('rowheader', { name: 'AAPS bauen' })).toBeInTheDocument();
    expect(table.getByRole('rowheader', { name: 'Datensicherungen' })).toBeInTheDocument();
    expect(table.queryByRole('rowheader', { name: 'AAPS build' })).not.toBeInTheDocument();
    expect(table.queryByRole('rowheader', { name: 'Backups' })).not.toBeInTheDocument();
  });

  it('shows the Plus yearly price in the monthly view and lets the customer choose it', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi();
    api.getPlans = async () => ({ suggestedCurrency: 'EUR', items: [trial, standard, plus] });
    renderApp('/', api);
    const card = within(await screen.findByTestId('plan-card-plus'));
    expect(card.getByText(/€60/)).toBeInTheDocument();
    expect(card.getByTestId('plan-plus-month-equiv')).toHaveTextContent('€5');
    expect(card.getByTestId('plan-plus-yearly-only')).toBeInTheDocument();
    await user.click(card.getByTestId('plan-plus-choose-year'));
    expect(await screen.findByRole('radio', { name: 'Plus' })).toBeChecked();
    expect(screen.getByRole('button', { name: /yearly/i, pressed: true })).toBeInTheDocument();
  });
});
