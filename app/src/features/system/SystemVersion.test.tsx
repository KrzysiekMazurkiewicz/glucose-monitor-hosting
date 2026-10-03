import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, networkProblem } from '@/api/problem';
import { MOCK_SYSTEM_VERSION } from '@/api/mock/mockApi';
import { seedAdmin } from '@/api/mock/seed';
import type { SystemVersionDto } from '@/api/types';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { formatBuiltAt } from './format';
import { clearSystemVersionCache } from './useSystemVersion';

const adminApi = () => makeApi((db) => seedAdmin(db));

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(async () => {
  clearSystemVersionCache();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await setupI18n('en');
});

async function settle(spy: { mock: { results: { value?: unknown }[] } }) {
  await act(async () => {
    await Promise.all(spy.mock.results.map((r) => Promise.resolve(r.value).catch(() => undefined)));
  });
}

describe('system version in the UI', () => {
  it('renders the admin label and the footer version from GET /v1/version', async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp('/admin', adminApi());
    const label = await screen.findByTestId('admin-version-label');
    expect(label).toHaveTextContent('v0.9.0-beta.1 · staging');
    const versionBtn = screen.getByTestId('admin-version');
    expect(versionBtn).toHaveAccessibleName('Version v0.9.0-beta.1 · staging');
    expect(versionBtn).toHaveAccessibleDescription(`a1b2c3d · ${formatBuiltAt(MOCK_SYSTEM_VERSION.builtAt!, 'en')}`);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent(`a1b2c3d · ${formatBuiltAt(MOCK_SYSTEM_VERSION.builtAt!, 'en')}`);
    expect(tip).toHaveAttribute('data-state', 'closed');
    await user.click(screen.getByTestId('admin-version'));
    expect(tip).toHaveAttribute('data-state', 'open');
    await user.keyboard('{Escape}');
    expect(tip).toHaveAttribute('data-state', 'closed');
    unmount();

    renderApp('/', makeApi());
    const foot = await screen.findByTestId('site-version');
    expect(foot).toHaveTextContent('v0.9.0-beta.1');
    expect(foot).toHaveTextContent('System version 0.9.0-beta.1');
    expect(foot.querySelector('[aria-hidden="true"]')).toHaveTextContent('v0.9.0-beta.1');
  });

  it('shows the settings rows and copies one line, with a live confirmation', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderApp('/admin/settings', adminApi());
    const about = await screen.findByTestId('admin-about');
    expect(within(about).getByRole('heading', { name: 'About the system' })).toBeInTheDocument();
    expect(within(about).getByTestId('admin-version-number')).toHaveTextContent('0.9.0-beta.1');
    expect(within(about).getByTestId('admin-version-commit')).toHaveTextContent('a1b2c3d4e5f6');
    expect(within(about).getByTestId('admin-version-built')).toHaveTextContent(formatBuiltAt(MOCK_SYSTEM_VERSION.builtAt!, 'en'));
    expect(within(about).getByTestId('admin-version-env')).toHaveTextContent('staging');
    const status = within(about).getByTestId('admin-version-copy-status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('');

    await user.click(within(about).getByRole('button', { name: 'Copy' }));
    const line = writeText.mock.calls[0]?.[0];
    expect(line).toBe(
      `Version 0.9.0-beta.1 · Commit a1b2c3d4e5f6 · Build date ${formatBuiltAt(MOCK_SYSTEM_VERSION.builtAt!, 'en')} · Environment staging`,
    );
    expect(line).not.toMatch(/\n/);
    expect(status).toHaveTextContent('System description copied.');

    writeText.mockRejectedValueOnce(new Error('denied'));
    await user.click(within(about).getByRole('button', { name: 'Copy' }));
    expect(status).toHaveTextContent('Could not copy.');
  });

  it('shows nothing when the version endpoint fails or the body is unusable', async () => {
    const failing = adminApi();
    const spy = vi.spyOn(failing, 'getSystemVersion').mockRejectedValue(new ApiError(networkProblem()));
    const { unmount } = renderApp('/admin/settings', failing);
    await screen.findByTestId('admin-seats-total');
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await settle(spy);
    await settle(spy);
    expect(screen.queryByTestId('admin-version')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-about')).not.toBeInTheDocument();
    expect(screen.getByTestId('admin-seats-total')).toBeInTheDocument();
    unmount();

    clearSystemVersionCache();
    const bad = makeApi();
    let deliver!: (v: SystemVersionDto) => void;
    const pending = new Promise<SystemVersionDto>((resolve) => {
      deliver = resolve;
    });
    vi.spyOn(bad, 'getSystemVersion').mockReturnValue(pending);
    renderApp('/', bad);
    expect(await screen.findByText(/© 2026/)).toBeInTheDocument();
    expect(screen.queryByTestId('site-version')).not.toBeInTheDocument();
    await act(async () => {
      deliver({ version: 'nope' } as SystemVersionDto);
      await pending.catch(() => undefined);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('site-version')).not.toBeInTheDocument();
  });

  it('asks for the version once for the sidebar and the settings section', async () => {
    const api = adminApi();
    const spy = vi.spyOn(api, 'getSystemVersion');
    renderApp('/admin/settings', api);
    await screen.findByTestId('admin-version');
    await screen.findByTestId('admin-about');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('is in Polish and accepts a missing build date', async () => {
    const api = adminApi();
    vi.spyOn(api, 'getSystemVersion').mockResolvedValue({ ...MOCK_SYSTEM_VERSION, builtAt: null });
    await act(() => i18n.changeLanguage('pl'));
    renderApp('/admin/settings', api);
    const about = await screen.findByTestId('admin-about');
    expect(within(about).getByRole('heading', { name: 'O systemie' })).toBeInTheDocument();
    expect(within(about).getByRole('button', { name: 'Kopiuj' })).toBeInTheDocument();
    expect(within(about).getByTestId('admin-version-built')).toHaveTextContent('nieznana');
    expect(screen.getByRole('tooltip')).toHaveTextContent('a1b2c3d · Data builda nieznana');
    expect(screen.getByRole('tooltip')).not.toHaveTextContent(/Invalid Date/);
    await act(() => i18n.changeLanguage('en'));
  });
});
