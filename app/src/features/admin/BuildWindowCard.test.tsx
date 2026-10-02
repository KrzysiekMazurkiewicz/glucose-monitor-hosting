import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedAdmin, seedCustomer } from '@/api/mock/seed';
import type { AapsBuildWindowAdminDto, AapsBuildWindowDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

const adminApi = (w?: Partial<AapsBuildWindowDto>) => {
  const api = makeApi((db) => {
    seedAdmin(db);
    if (w) db.aapsWindow = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7], ...w };
  });
  return api;
};
const cardRaw = async () => within(await screen.findByTestId('build-window'));
/** the card once its form has loaded */
const card = async () => {
  await screen.findByTestId('bw-form');
  return cardRaw();
};

afterEach(() => vi.useRealTimers());
beforeEach(async () => {
  await setupI18n('en');
});

describe('admin card "APK build window"', () => {
  it('renders the saved window: switch, labelled 24 h times, seven day toggles with aria-pressed, zone, nearest start from the backend, the "does not interrupt" note', async () => {
    renderApp('/admin/builds', adminApi());
    const c = await card();
    expect(c.getByRole('heading', { name: 'APK build window' })).toBeInTheDocument();
    expect(c.getByRole('switch', { name: 'Build around the clock' })).not.toBeChecked();
    expect(c.getByLabelText('From')).toHaveValue('02:00');
    expect(c.getByLabelText('From')).toHaveAttribute('type', 'time');
    expect(c.getByLabelText('To')).toHaveValue('05:00');
    expect(c.getByLabelText('From')).toHaveAccessibleDescription(/24-hour time, HH:MM/);
    const days = within(c.getByRole('group', { name: 'Days of the week' }));
    expect(days.getAllByRole('button')).toHaveLength(7);
    for (const b of days.getAllByRole('button')) expect(b).toHaveAttribute('aria-pressed', 'true');
    expect(days.getByRole('button', { name: 'Monday' })).toBeInTheDocument();
    expect(days.getByRole('button', { name: 'Sunday' })).toBeInTheDocument();
    expect(c.getByLabelText('Time zone')).toHaveValue('Europe/Warsaw');
    // "Nearest start" is whatever the backend sent in next_window_start (shown in the window's zone), never computed by the UI
    expect(c.getByTestId('bw-next-value')).toHaveTextContent(/02:00 \(Europe\/Warsaw\)/);
    expect(c.getByTestId('bw-next-value').tagName).toBe('TIME');
    expect(c.getByTestId('bw-note')).toHaveTextContent(/does not interrupt a build that is already running/);
    expect(c.getByTestId('bw-save')).toBeDisabled();
  });

  it('shows "—" when the backend sends no next_window_start, and "Right away" without a window', async () => {
    const api = adminApi();
    const spy = vi.spyOn(api, 'getAapsBuildWindow');
    spy.mockResolvedValueOnce({ enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] });
    renderApp('/admin/builds', api);
    expect((await card()).getByTestId('bw-next-value')).toHaveTextContent('—');
  });

  it('"Build around the clock" saves enabled=false (no window), disables the fields and says "Right away"', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const put = vi.spyOn(api, 'updateAapsBuildWindow');
    renderApp('/admin/builds', api);
    const c = await card();
    await user.click(c.getByRole('switch', { name: 'Build around the clock' }));
    expect(c.getByLabelText('From')).toBeDisabled();
    expect(c.getByLabelText('Time zone')).toBeDisabled();
    await user.click(c.getByTestId('bw-save'));
    await waitFor(() => expect(c.getByTestId('bw-status')).toHaveTextContent('Window saved.'));
    expect(put).toHaveBeenCalledWith({ enabled: false, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] });
    expect(c.getByTestId('bw-next-value')).toHaveTextContent('Right away');
    expect(api.getDb().aapsWindow?.enabled).toBe(false);
  });

  it('saves changed times, days and zone: PUT body, success message, the preview comes from the PUT response', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const put = vi.spyOn(api, 'updateAapsBuildWindow');
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('From'), { target: { value: '01:30' } });
    fireEvent.change(c.getByLabelText('To'), { target: { value: '04:15' } });
    await user.click(c.getByRole('button', { name: 'Saturday' }));
    await user.click(c.getByRole('button', { name: 'Sunday' }));
    expect(c.getByRole('button', { name: 'Saturday' })).toHaveAttribute('aria-pressed', 'false');
    await user.selectOptions(c.getByLabelText('Time zone'), 'Europe/London');
    expect(c.getByTestId('bw-next-pending')).toBeInTheDocument();
    await user.click(c.getByTestId('bw-save'));
    await waitFor(() => expect(c.getByTestId('bw-status')).toHaveTextContent('Window saved.'));
    expect(put).toHaveBeenCalledWith({ enabled: true, start: '01:30', end: '04:15', timezone: 'Europe/London', days: [1, 2, 3, 4, 5] });
    expect(c.getByTestId('bw-next-value')).toHaveTextContent(/01:30 \(Europe\/London\)/);
    expect(c.queryByTestId('bw-next-pending')).not.toBeInTheDocument();
    expect(c.getByTestId('bw-save')).toBeDisabled();
  });

  it('shows the loading state on the button while saving', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    let release!: (w: AapsBuildWindowAdminDto) => void;
    vi.spyOn(api, 'updateAapsBuildWindow').mockReturnValue(new Promise((r) => { release = r; }));
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('To'), { target: { value: '06:00' } });
    await user.click(c.getByTestId('bw-save'));
    expect(c.getByTestId('bw-save')).toBeDisabled();
    expect(c.getByTestId('bw-save')).toHaveTextContent('Saving…');
    expect(c.getByTestId('bw-form')).toHaveAttribute('aria-busy', 'true');
    release({ enabled: true, start: '02:00', end: '06:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7], next_window_start: null });
    await waitFor(() => expect(c.getByTestId('bw-status')).toHaveTextContent('Window saved.'));
  });

  it('a window through midnight (22:00 → 06:00) is allowed and explained', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const put = vi.spyOn(api, 'updateAapsBuildWindow');
    renderApp('/admin/builds', api);
    const c = await card();
    expect(c.queryByTestId('bw-overnight')).not.toBeInTheDocument();
    fireEvent.change(c.getByLabelText('From'), { target: { value: '22:00' } });
    fireEvent.change(c.getByLabelText('To'), { target: { value: '06:00' } });
    expect(c.getByTestId('bw-overnight')).toHaveTextContent('from 22:00 to 06:00 the next day');
    await user.click(c.getByTestId('bw-save'));
    await waitFor(() => expect(c.getByTestId('bw-status')).toHaveTextContent('Window saved.'));
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ start: '22:00', end: '06:00' }));
    expect(c.getByTestId('bw-next-value')).toHaveTextContent(/22:00/);
  });

  it('validation: start = end and no day selected are caught before any request, with role=alert messages tied to the fields (aria-describedby, aria-invalid) and focus on the first one', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const put = vi.spyOn(api, 'updateAapsBuildWindow');
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('To'), { target: { value: '02:00' } });
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await user.click(c.getByTestId(`bw-day-${n}`));
    await user.click(c.getByTestId('bw-save'));
    expect(put).not.toHaveBeenCalled();
    const to = c.getByLabelText('To');
    expect(to).toHaveAttribute('aria-invalid', 'true');
    expect(to).toHaveAccessibleDescription(/Start and end must be different/);
    expect(c.getAllByRole('alert').map((a) => a.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Start and end must be different'), expect.stringContaining('Select at least one day')]));
    expect(c.getByRole('group', { name: 'Days of the week' })).toHaveAccessibleDescription(/Select at least one day/);
    // first invalid field in reading order = "To" (the times come before the days)
    expect(to).toHaveFocus();
    // fixing the field removes its message
    fireEvent.change(to, { target: { value: '05:00' } });
    expect(c.queryByText(/Start and end must be different/)).not.toBeInTheDocument();
  });

  it('an empty time is reported as required', async () => {
    const user = userEvent.setup();
    renderApp('/admin/builds', adminApi());
    const c = await card();
    fireEvent.change(c.getByLabelText('From'), { target: { value: '' } });
    await user.click(c.getByTestId('bw-save'));
    expect(c.getByLabelText('From')).toHaveAccessibleDescription(/Enter a time as HH:MM/);
    expect(c.getByLabelText('From')).toHaveFocus();
  });

  it('switching to "around the clock" with an invalid draft falls back to the saved values (never sends half-typed ones)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const put = vi.spyOn(api, 'updateAapsBuildWindow');
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('From'), { target: { value: '' } });
    await user.click(c.getByRole('switch', { name: 'Build around the clock' }));
    await user.click(c.getByTestId('bw-save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith({ enabled: false, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] });
  });

  it('422 aaps_window_invalid with errors[] marks the fields from the server and shows the translated problem', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'updateAapsBuildWindow').mockRejectedValue(new ApiError(makeProblem('aaps_window_invalid', 422, 'invalid', { errors: [{ field: 'start', code: 'format' }, { field: 'timezone', code: 'invalid' }] })));
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('To'), { target: { value: '06:00' } });
    await user.click(c.getByTestId('bw-save'));
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'aaps_window_invalid');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('The build window is not valid');
    await waitFor(() => expect(c.getByLabelText('From')).toHaveAttribute('aria-invalid', 'true'));
    expect(c.getByLabelText('From')).toHaveAccessibleDescription(/24-hour format HH:MM/);
    expect(c.getByLabelText('Time zone')).toHaveAccessibleDescription(/valid time zone/);
    expect(c.getByTestId('bw-status')).toHaveTextContent('');
    // the draft is kept so the admin can correct it
    expect(c.getByLabelText('To')).toHaveValue('06:00');
    expect(c.getByTestId('bw-save')).toBeEnabled();
  });

  it('the mock backend itself answers 422 aaps_window_invalid for a bad body (start = end)', async () => {
    const api = adminApi();
    await expect(api.updateAapsBuildWindow({ enabled: true, start: '03:00', end: '03:00', timezone: 'Europe/Warsaw', days: [1] })).rejects.toMatchObject({
      problem: { status: 422, code: 'aaps_window_invalid', errors: [{ field: 'end', code: 'same' }] },
    });
  });

  it('403 aaps_window_forbidden is shown as a translated alert and the draft stays', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'updateAapsBuildWindow').mockRejectedValue(new ApiError(makeProblem('aaps_window_forbidden', 403, 'forbidden')));
    renderApp('/admin/builds', api);
    const c = await card();
    fireEvent.change(c.getByLabelText('To'), { target: { value: '06:00' } });
    await user.click(c.getByTestId('bw-save'));
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'aaps_window_forbidden');
    expect(alert).toHaveTextContent('Only an administrator can change the build window.');
    expect(c.getByTestId('bw-save')).toBeEnabled();
  });

  it('a customer session gets 403 aaps_window_forbidden from the (mock) endpoints; reading the window through /me works', async () => {
    const api = makeApi((db) => seedCustomer(db));
    await expect(api.getAapsBuildWindow()).rejects.toMatchObject({ problem: { status: 403, code: 'aaps_window_forbidden' } });
    await expect(api.updateAapsBuildWindow({ enabled: false, start: '02:00', end: '05:00', timezone: 'UTC', days: [1] })).rejects.toMatchObject({ problem: { code: 'aaps_window_forbidden' } });
    const b = await api.getAapsBuilder();
    expect(b.window).toMatchObject({ enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw' });
    expect(typeof b.next_window_start).toBe('string');
    expect(b.next_window_start).toMatch(/T02:00:00\+0[12]:00$/);
  });

  it('loading failure shows the problem with a retry', async () => {
    const api = adminApi();
    const spy = vi.spyOn(api, 'getAapsBuildWindow').mockRejectedValueOnce(new ApiError(makeProblem('aaps_window_forbidden', 403, 'forbidden')));
    renderApp('/admin/builds', api);
    const c = await cardRaw();
    const alert = await c.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'aaps_window_forbidden');
    await userEvent.setup().click(c.getByRole('button', { name: /try again|retry/i }));
    expect(await c.findByLabelText('From')).toHaveValue('02:00');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['pl', 'Okno budowania APK', 'Buduj całą dobę', 'Godzina od', 'Najbliższy start'],
    ['de', 'Zeitfenster für APK-Builds', 'Rund um die Uhr bauen', 'Von', 'Nächster Start'],
  ] as const)('is translated (%s)', async (lang, h, allday, from, next) => {
    await setupI18n(lang);
    renderApp('/admin/builds', adminApi());
    const c = await card();
    expect(c.getByRole('heading', { name: h })).toBeInTheDocument();
    expect(c.getByRole('switch', { name: allday })).toBeInTheDocument();
    expect(c.getByLabelText(from)).toBeInTheDocument();
    expect(c.getByText(next)).toBeInTheDocument();
    expect(c.getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'))).toHaveLength(7);
  });
});
