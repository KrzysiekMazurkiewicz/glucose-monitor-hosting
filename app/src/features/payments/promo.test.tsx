import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

/* a promo code in the order (step 4): checked before paying, the price on the button drops, the code goes with the checkout */

describe('promo code in the order', () => {
  it('a wrong code says why; a good one lowers the price and is sent with the checkout', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => {
      db.promoCodes = [{ code: 'START20', percentOff: 20, amountOffMinor: null, currency: null, planIds: null, maxRedemptions: null, redemptions: 0, validUntil: null, active: true, note: null, createdAt: new Date().toISOString() }];
    });
    const sent: (string | undefined)[] = [];
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => (sent.push(req.promoCode), orig(req, key));
    const { router } = renderApp('/order/1', api);
    await user.click(await screen.findByRole('radio', { name: /Standard/ }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await user.type(screen.getByLabelText('E-mail'), 'promo@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
    await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
    await user.click(screen.getByRole('checkbox', { name: /health data/i }));
    await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Set up your Nightscout' });
    await user.type(screen.getByLabelText('Your address'), 'promotest');
    await user.type(screen.getByLabelText('API_SECRET'), 'correct-horse-battery');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Payment' });
    await act(async () => { await router.navigate('/order/4'); });

    await user.click(await screen.findByTestId('promo-open'));
    await user.type(screen.getByTestId('promo-input'), 'nope');
    await user.click(screen.getByTestId('promo-apply'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No such code');
    await user.clear(screen.getByTestId('promo-input'));
    await user.type(screen.getByTestId('promo-input'), 'start20');
    await user.click(screen.getByTestId('promo-apply'));
    expect(await screen.findByTestId('promo-applied')).toHaveTextContent(/Code START20: −.*0[.,]70.*you pay.*2[.,]79/);
    expect(screen.getByTestId('pay-submit')).toHaveTextContent(/2[.,]79/);

    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['START20']);
  });

  it('a Plus code is checked with the catalog id, the year and the currency', async () => {
    const api = makeApi((db) => {
      db.promoCodes = [{ code: 'PLUS10', percentOff: 10, amountOffMinor: null, currency: null, planIds: ['plus'], maxRedemptions: null, redemptions: 0, validUntil: null, active: true, note: null, createdAt: new Date().toISOString() }];
    });
    await expect(api.checkPromo({ code: 'PLUS10', planId: 'plus' })).rejects.toMatchObject({ problem: { status: 404, code: 'plan_not_found' } });
    await expect(api.checkPromo({ code: 'PLUS10', planId: 'plus', interval: 'year', currency: 'EUR' })).resolves.toMatchObject({ code: 'PLUS10', priceMinor: 4990, currency: 'EUR' });
  });
});
