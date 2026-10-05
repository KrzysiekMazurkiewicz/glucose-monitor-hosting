import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { Db } from '@/api/mock/db';
import { seedAdmin } from '@/api/mock/seed';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/**
 * Settings › Beta seats. The owner decides how many instances may be created: the old hardware cap (“max. 10”) is gone, `seats.max` is only the
 * technical bound of the field (1000), the node memory budget is a warning with a confirmation, and a total below the taken seats is a ceiling
 * for new sign-ups only.
 */

function seatsApi(prepare?: (db: Db) => void) {
  return makeApi((db) => {
    seedAdmin(db);
    db.capacity = { total: 10, taken: 9, waitlist: 0 };
    db.seatMax = 1000;
    db.seatMemoryBudget = 61;
    prepare?.(db);
  });
}

const saveButton = () => screen.getByRole('button', { name: 'Save the limit' });

beforeEach(async () => {
  await setupI18n('en');
});

describe('settings › beta seats: unlocked', () => {
  it('the plus button is not stuck at the old cap of 10: 10 becomes 11 and the save sends the number with the version', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const plus = await screen.findByRole('button', { name: 'Raise the limit' });
    expect(plus).toBeEnabled();
    expect(screen.getByTestId('admin-seats-max')).toHaveTextContent('max. 1000');
    expect(saveButton()).toBeDisabled();
    await user.click(plus);
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('11');
    await user.click(saveButton());
    await waitFor(() => expect(put).toHaveBeenCalledWith(11, 0));
    await waitFor(() => expect(api.getDb().capacity.total).toBe(11));
    expect(screen.getByTestId('live-region')).toHaveTextContent('Seat limit saved');
  });

  it('a typed number sets the limit; above the technical bound or not a number is an error and Save stays off', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '40');
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('40');
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByTestId('admin-seats-error')).not.toBeInTheDocument();

    await user.clear(input);
    await user.type(input, '1001');
    expect(await screen.findByTestId('admin-seats-error')).toHaveTextContent('At most 1000 seats');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(saveButton()).toBeDisabled();

    await user.clear(input);
    await user.type(input, 'abc');
    expect(await screen.findByTestId('admin-seats-error')).toHaveTextContent(/whole number/i);
    expect(saveButton()).toBeDisabled();

    // a negative whole number is “too low”, not “not a whole number”
    await user.clear(input);
    await user.type(input, '-3');
    expect(await screen.findByTestId('admin-seats-error')).toHaveTextContent('At least 0.');
    expect(screen.getByTestId('admin-seats-error')).not.toHaveTextContent(/whole number/i);
    expect(saveButton()).toBeDisabled();
    expect(put).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '1000');
    expect(screen.queryByTestId('admin-seats-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('1000');
    expect(screen.getByRole('button', { name: 'Raise the limit' })).toBeDisabled();
    await user.click(saveButton());
    await user.click(within(await screen.findByTestId('admin-seats-confirm')).getByTestId('dlg-confirm')); // 1000 is far over the memory budget (61)
    await waitFor(() => expect(put).toHaveBeenCalledWith(1000, 0));
  });

  it('zero is allowed and the minus button stops there, not at the taken seats', async () => {
    const user = userEvent.setup();
    const api = seatsApi((db) => { db.capacity = { total: 2, taken: 9, waitlist: 0 }; });
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const minus = await screen.findByRole('button', { name: 'Lower the limit' });
    expect(minus).toBeEnabled(); // 2 is already below the 9 taken seats
    await user.click(minus);
    await user.click(minus);
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('0');
    expect(minus).toBeDisabled();
    await user.click(saveButton());
    await waitFor(() => expect(put).toHaveBeenCalledWith(0, 0));
  });
});

describe('settings › beta seats: below the taken seats', () => {
  it('says it is a ceiling for new sign-ups only, and saves', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const minus = await screen.findByRole('button', { name: 'Lower the limit' });
    expect(screen.queryByTestId('admin-seats-below-taken')).not.toBeInTheDocument();
    for (let i = 0; i < 5; i++) await user.click(minus); // 10 → 5, taken 9
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('5');
    const note = screen.getByTestId('admin-seats-below-taken');
    expect(note).toHaveTextContent('below the taken seats (9)');
    expect(note).toHaveTextContent('only applies to new sign-ups');
    expect(note).toHaveTextContent('nobody loses anything');
    await user.click(saveButton());
    await waitFor(() => expect(put).toHaveBeenCalledWith(5, 0));
    await waitFor(() => expect(api.getDb().capacity).toMatchObject({ total: 5, taken: 9 }));
  });
});

describe('settings › beta seats: the server memory budget is a warning, not a cap', () => {
  it('within the budget there is only a hint and Save goes straight through', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    expect(await screen.findByTestId('admin-seats-budget')).toHaveTextContent('fits about 61 instances');
    await user.clear(input);
    await user.type(input, '40');
    expect(screen.queryByTestId('admin-seats-over-budget')).not.toBeInTheDocument();
    await user.click(saveButton());
    await waitFor(() => expect(put).toHaveBeenCalledWith(40, 0));
    expect(screen.queryByTestId('admin-seats-confirm')).not.toBeInTheDocument();
  });

  it('above the budget there is a warning and a confirmation before the save, and the number is still accepted', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '70');
    const warn = await screen.findByTestId('admin-seats-over-budget');
    expect(warn).toHaveTextContent('70 seats');
    expect(warn).toHaveTextContent('about 61 instances');
    expect(warn).toHaveTextContent('memory runs out');
    expect(screen.queryByTestId('admin-seats-budget')).not.toBeInTheDocument();
    await user.click(saveButton());
    const dlg = await screen.findByTestId('admin-seats-confirm');
    expect(put).not.toHaveBeenCalled();
    expect(dlg).toHaveTextContent('70 seats');
    await user.click(within(dlg).getByTestId('dlg-confirm'));
    await waitFor(() => expect(put).toHaveBeenCalledWith(70, 0));
    await waitFor(() => expect(api.getDb().capacity.total).toBe(70));
  });

  it('cancelling the confirmation saves nothing', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const put = vi.spyOn(api, 'updateAdminSeats');
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '99');
    await user.click(saveButton());
    const dlg = await screen.findByTestId('admin-seats-confirm');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('admin-seats-confirm')).not.toBeInTheDocument());
    expect(put).not.toHaveBeenCalled();
    expect(dlg).not.toBeInTheDocument();
    expect(api.getDb().capacity.total).toBe(10);
  });

  it('a server that does not send memoryBudget shows no warning and never invents one', async () => {
    const user = userEvent.setup();
    const api = seatsApi((db) => { db.seatMemoryBudget = null; });
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '500');
    expect(screen.queryByTestId('admin-seats-budget')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-seats-over-budget')).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });
});

describe('settings › beta seats: frozen, read-only, concurrent edit', () => {
  it('MAX_INSTANCES=0 on the server (frozen): the controls are off and the page says why', async () => {
    const api = seatsApi((db) => { db.seatsFrozen = true; });
    renderApp('/admin/settings', api);
    expect(await screen.findByTestId('admin-seats-frozen')).toHaveTextContent('MAX_INSTANCES=0');
    expect(screen.getByRole('button', { name: 'Raise the limit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Lower the limit' })).toBeDisabled();
    expect(screen.getByTestId('admin-seats-input')).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('0'); // the effective total while frozen
  });

  it('Support and Finance cannot change the number of seats: controls off, a note says only the owner can', async () => {
    for (const role of ['support', 'finance'] as const) {
      const api = seatsApi();
      const base = await api.getAdminSettings();
      vi.spyOn(api, 'getAdminSettings').mockResolvedValue({ ...base, admins: [{ email: 'admin@glucohost.example', name: 'Ada', role }] });
      api.getDb().adminStaffRole = role;
      const { unmount } = renderApp('/admin/settings', api);
      expect(await screen.findByTestId('admin-seats-readonly')).toHaveTextContent('Only the owner');
      expect(screen.getByRole('button', { name: 'Raise the limit' })).toBeDisabled();
      expect(screen.getByTestId('admin-seats-input')).toBeDisabled();
      expect(saveButton()).toBeDisabled();
      unmount();
    }
  });

  it('a 403 on save locks the card as read-only instead of a raw error', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    vi.spyOn(api, 'updateAdminSeats').mockRejectedValue(new ApiError(makeProblem('forbidden', 403, 'Only an administrator can change these settings')));
    renderApp('/admin/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Raise the limit' }));
    await user.click(saveButton());
    expect(await screen.findByTestId('admin-seats-readonly')).toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Raise the limit' })).toBeDisabled();
  });

  it('a 409 stale_version drops the draft and shows what somebody else saved', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    vi.spyOn(api, 'updateAdminSeats').mockImplementation(async () => {
      api.getDb().capacity.total = 25; // somebody else saved 25 meanwhile
      api.getDb().seatsVersion = 3;
      throw new ApiError(makeProblem('stale_version', 409, 'The seat limit was updated in another session', { version: 3 }));
    });
    renderApp('/admin/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Raise the limit' }));
    await user.click(saveButton());
    const note = await screen.findByTestId('admin-seats-stale');
    await waitFor(() => expect(note).toHaveTextContent('saved value: 25'));
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('25');
    expect(saveButton()).toBeDisabled(); // nothing to save until the owner changes the number again
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
  });

  it('a server-side 422 above the bound names the bound at the field, in Polish too', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const user = userEvent.setup();
    const api = seatsApi();
    vi.spyOn(api, 'updateAdminSeats').mockRejectedValue(new ApiError(makeProblem('validation_failed', 422, 'Seat limit is out of range', {
      errors: [{ field: 'total', code: 'max', message: 'Must be at most 1000' }],
    })));
    renderApp('/admin/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Zwiększ limit' }));
    await user.click(screen.getByRole('button', { name: 'Zapisz limit' }));
    expect(await screen.findByTestId('admin-seats-error')).toHaveTextContent('Maksymalnie 1000 miejsc (górna granica pola).');
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    await act(() => i18n.changeLanguage('en'));
  });
});

describe('settings › beta seats and the calculator „Will it fit?”', () => {
  it('the unsaved number goes to the preview: memory is evaluated for it and a note says so', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const preview = vi.spyOn(api, 'previewAdminLimits');
    renderApp('/admin/settings', api);
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 2500 });
    expect(preview.mock.calls.at(-1)?.[0].seats).toBeUndefined(); // the saved number: nothing extra to send

    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '130'); // 61 seats fit the memory budget
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[0].seats).toBe(130), { timeout: 2500 });
    const mem = await screen.findByTestId('lim-memory');
    await waitFor(() => expect(mem).toHaveTextContent('With 130 seats'), { timeout: 2500 });
    expect(mem).toHaveTextContent('It does not fit');
    expect(within(mem).getByRole('progressbar', { name: 'Server memory' })).toBeInTheDocument();
    expect(screen.getByTestId('lim-seats-draft')).toHaveTextContent('unsaved number of seats: 130');
  });

  it('the “all seats” scenario uses the unsaved number as the account count', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    const preview = vi.spyOn(api, 'previewAdminLimits');
    renderApp('/admin/settings', api);
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 2500 });
    await user.click(screen.getByTestId('lim-scenario-seats'));
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[0].accounts).toBe(10), { timeout: 2500 });
    const input = screen.getByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '25');
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({ accounts: 25, seats: 25 }), { timeout: 2500 });
  });

  it('memory never blocks saving the APK limits: the limit status stays disk and builders only', async () => {
    const user = userEvent.setup();
    const api = seatsApi();
    renderApp('/admin/settings', api);
    const input = await screen.findByTestId('admin-seats-input');
    await user.clear(input);
    await user.type(input, '900'); // far over the memory budget
    const files = await screen.findByTestId('lim-input-apkFiles');
    await user.clear(files);
    await user.type(files, '4');
    await waitFor(() => expect(screen.getByTestId('lim-memory')).toHaveTextContent('It does not fit'), { timeout: 2500 });
    await waitFor(() => expect(screen.getByTestId('lim-save')).toBeEnabled(), { timeout: 2500 });
    expect(screen.queryByTestId('lim-over')).not.toBeInTheDocument();
  });

  it('explains why accounts (calculator) and seats (instances) differ', async () => {
    const api = seatsApi((db) => { db.capacity = { total: 100, taken: 83, waitlist: 0 }; });
    renderApp('/admin/settings', api);
    expect(await screen.findByTestId('lim-accounts-note', {}, { timeout: 2500 })).toHaveTextContent('Beta seats are instances: one account can hold several');
  });
});
