import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { PlanDto, PlansCatalogDto } from '@/api/types';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';
import { alternateCurrency, initialCurrency, labelForKey, periodHasPrice, plusYearCurrency, upgradeOffer } from './offer';

const feature = (key: string, labelEn: string, labelPl: string) => ({ key, labelEn, labelPl });
const px = (priceMinor: number, purchasable = true) => ({ priceMinor, purchasable });

function standard(prices: PlanDto['prices']): PlanDto {
  return {
    id: 'standard',
    name: 'Standard',
    description: '',
    tier: 'standard',
    intervals: ['month', 'year'],
    sortOrder: 10,
    recommended: false,
    trialDays: null,
    features: [feature('backups', 'Backups', 'Kopie zapasowe')],
    prices,
  };
}

const trial: PlanDto = {
  id: 'trial',
  name: 'Trial',
  description: '',
  tier: 'trial',
  intervals: [],
  sortOrder: 0,
  recommended: false,
  trialDays: 14,
  features: [],
  prices: {},
};

describe('default currency from suggestedCurrency', () => {
  it('uses the suggestion only when the plan has a price for the selected period, otherwise EUR', () => {
    const monthEur = [trial, standard({ month: { EUR: px(349), PLN: px(1499) }, year: { EUR: px(3490), USD: px(3900) } })];
    expect(initialCurrency('USD', monthEur, 'month', false, 'USD', 'standard')).toBe('EUR');
    expect(initialCurrency('USD', monthEur, 'year', false, 'EUR', 'standard')).toBe('USD');
    expect(initialCurrency('PLN', monthEur, 'month', false, 'EUR', 'standard')).toBe('PLN');
    expect(initialCurrency('PLN', monthEur, 'year', false, 'PLN', 'standard')).toBe('EUR');
    expect(initialCurrency('USD', monthEur, 'month', true, 'USD', 'standard')).toBe('USD');
    expect(periodHasPrice(monthEur, 'month', 'USD', 'standard')).toBe(false);
    const listedButNotBuyable = [trial, standard({ month: { EUR: px(349), USD: px(399, false) } })];
    expect(initialCurrency('USD', listedButNotBuyable, 'month', false, 'USD', 'standard')).toBe('EUR');
    expect(periodHasPrice(listedButNotBuyable, 'month', 'USD', 'standard')).toBe(false);
  });

  it('offers another currency only when that period has a purchasable price', () => {
    const monthPln = [trial, standard({ month: { PLN: px(1499) }, year: { EUR: px(3490) } })];
    expect(alternateCurrency('PLN', monthPln, 'month', 'standard')).toBeNull();
    expect(alternateCurrency('USD', monthPln, 'year', 'standard')).toBe('EUR');
    expect(alternateCurrency('EUR', monthPln, 'month', 'standard')).toBe('PLN');
    const both = [trial, standard({ month: { EUR: px(349), USD: px(399) } })];
    expect(alternateCurrency('PLN', both, 'month', 'standard')).toBe('EUR');
    expect(alternateCurrency('EUR', [trial, standard({ month: { EUR: px(349), USD: px(399, false) } })], 'month', 'standard')).toBeNull();
  });

  it('a trial upgrade uses a currency and period that can actually be bought', () => {
    const yearPln = [trial, standard({ year: { PLN: px(14990) } })];
    expect(upgradeOffer(yearPln, 'USD')?.currency).toBe('PLN');
    expect(upgradeOffer(yearPln, 'USD')?.interval).toBe('year');
    const monthEur = [trial, standard({ month: { EUR: px(349) }, year: { PLN: px(14990) } })];
    expect(upgradeOffer(monthEur, 'PLN')).toMatchObject({ currency: 'EUR', interval: 'month' });
  });

  it('keeps a label for a feature removed from every public plan', () => {
    expect(labelForKey([], 'export', 'pl')).toBe('Eksport danych');
    expect(labelForKey([], 'export', 'en')).toBe('Data export');
    expect(labelForKey([standard({ month: { EUR: px(349) } })], 'export', 'pl')).toBe('Eksport danych');
    expect(labelForKey([], 'custom_key', 'en')).toBe('custom_key');
  });

  it('picks Plus yearly in the subscription currency, then any other currency that can be bought', () => {
    const plus = (prices: PlanDto['prices']): PlanDto => ({ ...standard(prices), id: 'plus', name: 'Plus', tier: 'plus', intervals: ['year'] });
    const eurOnly = [plus({ year: { EUR: px(4990) } })];
    expect(plusYearCurrency(eurOnly, 'PLN')).toBe('EUR');
    expect(plusYearCurrency(eurOnly, 'EUR')).toBe('EUR');
    const plnToo = [plus({ year: { EUR: px(4990), PLN: px(19900) } })];
    expect(plusYearCurrency(plnToo, 'PLN')).toBe('PLN');
    expect(plusYearCurrency([plus({ year: { EUR: px(4990, false) } })], 'PLN')).toBeUndefined();
  });
});

describe('a listed price the provider cannot charge', () => {
  it('disables that currency in the price list and explains it', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi();
    api.getPlans = async () => ({
      suggestedCurrency: 'USD',
      items: [trial, standard({ month: { EUR: px(349), USD: px(399, false) } })],
    });
    renderApp('/order/1', api);
    expect(await screen.findByRole('radio', { name: 'Standard' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'EUR', pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'USD' }));
    const card = screen.getByTestId('plan-card-standard');
    expect(card).toHaveAttribute('data-state', 'not-purchasable');
    expect(screen.getByTestId('plan-not-purchasable')).toHaveTextContent(/cannot be paid/i);
    expect(screen.getByRole('radio', { name: 'Standard' })).toBeDisabled();
  });
});

describe('checkout when the provider has no price for a listed currency', () => {
  it('stays on the payment step, explains it in the current language, and offers another currency', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi();
    const catalog: PlansCatalogDto = {
      suggestedCurrency: 'EUR',
      items: [
        trial,
        standard({
          month: { EUR: px(349), PLN: px(1499) },
          year: { EUR: px(3490) },
        }),
      ],
    };
    api.getPlans = async () => catalog;
    api.checkout = async () => {
      throw new ApiError(makeProblem('price_not_purchasable', 422, 'This price cannot be purchased'));
    };
    renderApp('/order/1', api);
    expect(await screen.findByRole('radio', { name: 'Standard' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'EUR', pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Standard' }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await user.type(screen.getByLabelText('E-mail'), 'usd@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
    await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
    await user.click(screen.getByRole('checkbox', { name: /health data/i }));
    await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Set up your Nightscout' });
    await user.type(screen.getByLabelText('Your address'), 'usdhost');
    await user.type(screen.getByLabelText('API_SECRET'), 'correct-horse-battery');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Payment' });
    await user.click(screen.getByRole('checkbox', { name: /automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    const alert = await screen.findByTestId('checkout-currency-fail');
    expect(alert).toHaveTextContent('We could not start the payment in EUR.');
    expect(alert).toHaveTextContent('Choose another currency');
    expect(screen.getByTestId('checkout-currency-switch')).toHaveTextContent('PLN');
    expect(screen.getByRole('heading', { name: 'Payment' })).toBeInTheDocument();
    await user.click(screen.getByTestId('checkout-currency-switch'));
    expect(screen.queryByTestId('checkout-currency-fail')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Payment' })).toBeInTheDocument();
    expect(screen.getByTestId('pay-submit')).toHaveTextContent(/14[.,]99|PLN|zł/);
  });
});
