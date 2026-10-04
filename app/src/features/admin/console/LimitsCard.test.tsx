import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedAdmin } from '@/api/mock/seed';
import type { AdminLimitsPreviewDto } from '@/api/types';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';

const adminApi = () => makeApi((db) => seedAdmin(db));

function shaped(partial: Partial<AdminLimitsPreviewDto> & { accounts: number }): AdminLimitsPreviewDto {
  return {
    assumptions: {
      accounts: partial.accounts,
      avgApkMb: { value: 40, source: 'measured' },
      avgBuildMinutes: { value: 10, source: 'measured' },
      builderConcurrency: 20,
      buildWindow: { start: '02:00', end: '05:00', timeZone: 'Europe/Warsaw', minutes: 180 },
      diskTotalMb: 40 * 1024,
      diskFreeMb: 40 * 1024,
      ...partial.assumptions,
    },
    disk: partial.disk ?? {
      currentUsedMb: 512,
      worstCaseMb: Math.round(8.2 * 1024),
      freeAfterWorstCaseMb: 40 * 1024,
      status: 'ok',
    },
    builders: partial.builders ?? {
      worstCaseBuildsPerDay: partial.accounts * 3,
      worstCaseMinutes: 95,
      windowMinutes: 180,
      fitsAccounts: 2,
      status: 'ok',
    },
    dataAfterSuspend: partial.dataAfterSuspend ?? { currentMb: 640, worstCaseMb: 800 },
    impacted: partial.impacted ?? { accountsOverNewLimits: 5, byLimit: { buildsPerDay: 5 } },
  };
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('settings limits', () => {
  it('edits inside the server bounds, shows min and max on the field, and discards', async () => {
    const user = userEvent.setup();
    renderApp('/admin/settings', adminApi());
    const builds = await screen.findByTestId('lim-input-buildsPerDay');
    expect(builds).toHaveValue('3');
    expect(builds).toHaveAccessibleDescription(/Allowed: 1–20/);
    await user.click(screen.getByRole('button', { name: 'Increase APK builds per day' }));
    expect(builds).toHaveValue('4');
    expect(screen.getByTestId('lim-unsaved')).toHaveTextContent('Unsaved changes: 1');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(builds).toHaveValue('3');
    expect(screen.queryByTestId('lim-unsaved')).not.toBeInTheDocument();

    await user.clear(builds);
    await user.type(builds, '0');
    expect(await screen.findByTestId('lim-error-buildsPerDay')).toHaveTextContent('At least 1.');
    expect(screen.getByTestId('lim-save')).toBeDisabled();
    await user.clear(builds);
    await user.type(builds, '21');
    expect(screen.getByTestId('lim-error-buildsPerDay')).toHaveTextContent('At most 20.');
    expect(screen.getByTestId('lim-error-buildsPerDay')).not.toHaveTextContent('Must be at most');
    await user.clear(builds);
    await user.type(builds, '20');
    expect(screen.getByRole('button', { name: 'Increase APK builds per day' })).toBeDisabled();
    await user.clear(builds);
    await user.type(builds, '1');
    expect(screen.getByRole('button', { name: 'Decrease APK builds per day' })).toBeDisabled();
    await user.clear(builds);
    await user.type(builds, 'x');
    expect(screen.getByTestId('lim-error-buildsPerDay')).toHaveTextContent('Enter a whole number.');
  });

  it('blocks save while the preview is over, and a suggestion brings it back under', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const save = vi.spyOn(api, 'updateAdminLimits');
    renderApp('/admin/settings', api);
    const files = await screen.findByTestId('lim-input-apkFiles');
    await user.clear(files);
    await user.type(files, '10');
    await user.click(screen.getByTestId('lim-scenario-seats'));
    const over = await screen.findByTestId('lim-over', {}, { timeout: 2500 });
    expect(over).toHaveTextContent('Saving is blocked');
    expect(over).toHaveTextContent('APK files');
    expect(screen.getByTestId('lim-save')).toBeDisabled();
    expect(screen.getByTestId('lim-save')).toHaveAttribute('aria-describedby', 'lim-over');
    await user.click(screen.getByTestId('lim-apply'));
    expect(files).toHaveValue('7');
    await waitFor(() => expect(screen.getByTestId('lim-status')).toHaveTextContent('Tight'), { timeout: 2500 });
    expect(screen.queryByTestId('lim-over')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('lim-save'));
    const dlg = await screen.findByTestId('lim-confirm');
    await user.click(within(dlg).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Limits saved'));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ apkFiles: 7, version: 1 }));
    expect(screen.queryByTestId('lim-unsaved')).not.toBeInTheDocument();
  });

  it('a 409 keeps the draft, reloads, and shows what was saved in the meantime', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const base = await api.getAdminSettings();
    let reads = 0;
    vi.spyOn(api, 'getAdminSettings').mockImplementation(async () => {
      reads += 1;
      if (reads === 1) return structuredClone(base);
      return structuredClone({ ...base, limits: { ...base.limits, buildsPerDay: 8, version: 2 } });
    });
    vi.spyOn(api, 'updateAdminLimits').mockRejectedValue(new ApiError(makeProblem('stale_version', 409, 'Limits were changed', { version: 2 })));
    renderApp('/admin/settings', api);
    const builds = await screen.findByTestId('lim-input-buildsPerDay');
    await user.click(screen.getByRole('button', { name: 'Increase APK builds per day' }));
    await waitFor(() => expect(screen.getByTestId('lim-save')).toBeEnabled(), { timeout: 2500 });
    await user.click(screen.getByTestId('lim-save'));
    const stale = await screen.findByTestId('lim-stale');
    expect(stale).toHaveTextContent('Someone changed the limits in the meantime');
    expect(builds).toHaveValue('4');
    expect(stale).toHaveTextContent('Saved now: 8');
    expect(stale).toHaveTextContent('Your change: 4');
    expect(screen.getByTestId('lim-version')).toHaveTextContent('Version 2');
  });

  it('a 422 names the field and uses the bounds from the problem, not the English message', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'updateAdminLimits').mockRejectedValue(new ApiError(makeProblem('validation_failed', 422, 'Limit is out of range', {
      errors: [{ field: 'buildsPerDay', code: 'max', message: 'Must be at most 10' }],
      bounds: { buildsPerDay: { min: 1, max: 10 } },
    })));
    renderApp('/admin/settings', api);
    const builds = await screen.findByTestId('lim-input-buildsPerDay');
    await user.clear(builds);
    await user.type(builds, '15');
    await waitFor(() => expect(screen.getByTestId('lim-save')).toBeEnabled(), { timeout: 2500 });
    await user.click(screen.getByTestId('lim-save'));
    const err = await screen.findByTestId('lim-error-buildsPerDay');
    expect(err).toHaveTextContent('At most 10.');
    expect(err).not.toHaveTextContent('Must be at most');
    expect(builds).toHaveAccessibleDescription(/Allowed: 1–10/);
  });

  it('Support and Finance see the fields read-only, with no save button', async () => {
    for (const role of ['support', 'finance'] as const) {
      const api = adminApi();
      const base = await api.getAdminSettings();
      vi.spyOn(api, 'getAdminSettings').mockResolvedValue({
        ...base,
        admins: [{ email: 'admin@glucohost.example', name: 'Ada', role }],
      });
      const { unmount } = renderApp('/admin/settings', api);
      expect(await screen.findByTestId('lim-readonly')).toHaveTextContent('only view limits');
      expect(screen.getByTestId('lim-input-buildsPerDay')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Restore the default for APK builds per day' })).toBeDisabled();
      expect(screen.queryByTestId('lim-save')).not.toBeInTheDocument();
      expect(screen.getByTestId('lim-scenario-today')).toBeEnabled();
      unmount();
    }
  });

  it('scenarios send today without accounts, the seat total, and a custom count', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const preview = vi.spyOn(api, 'previewAdminLimits');
    renderApp('/admin/settings', api);
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 2500 });
    expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({ limits: { buildsPerDay: 3 } });
    expect(preview.mock.calls.at(-1)?.[0].accounts).toBeUndefined();

    await user.click(screen.getByTestId('lim-scenario-seats'));
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[0].accounts).toBe(100), { timeout: 2500 });

    await user.click(screen.getByTestId('lim-scenario-custom'));
    const custom = screen.getByTestId('lim-custom-accounts');
    await user.clear(custom);
    await user.type(custom, '12');
    await waitFor(() => expect(preview.mock.calls.at(-1)?.[0].accounts).toBe(12), { timeout: 2500 });
  });

  it('debounces preview calls and aborts the one that is already in flight', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const pending: { signal: AbortSignal | undefined; resolve: (v: AdminLimitsPreviewDto) => void }[] = [];
    vi.spyOn(api, 'previewAdminLimits').mockImplementation((_body, o) => new Promise((resolve, reject) => {
      const signal = o?.signal;
      const abort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort);
      pending.push({ signal, resolve });
    }));
    renderApp('/admin/settings', api);
    await waitFor(() => expect(pending).toHaveLength(1), { timeout: 2500 });
    await user.click(screen.getByRole('button', { name: 'Increase APK builds per day' }));
    await user.click(screen.getByRole('button', { name: 'Increase APK builds per day' }));
    await waitFor(() => expect(pending[0]?.signal?.aborted).toBe(true));
    await waitFor(() => expect(pending).toHaveLength(2), { timeout: 2500 });
    expect(pending[1]?.signal?.aborted).not.toBe(true);
    pending[1]!.resolve(shaped({ accounts: 6, impacted: { accountsOverNewLimits: 0, byLimit: {} } }));
    expect(await screen.findByTestId('lim-summary')).toHaveTextContent('6 accounts');
    expect(screen.queryByTestId('lim-preview-error')).not.toBeInTheDocument();
  });

  it('renders the Polish summary with plural forms for accounts, the window and the fit line', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const api = adminApi();
    vi.spyOn(api, 'previewAdminLimits').mockResolvedValue(shaped({ accounts: 50 }));
    renderApp('/admin/settings', api);
    const summary = await screen.findByTestId('lim-summary', {}, { timeout: 2500 });
    expect(summary).toHaveTextContent('Przy 50 kontach i tych limitach zajmiesz do 8,2 GB z 40 GB wolnych; budowanie potrwa najwyżej 95 z 180 minut okna nocnego.');
    expect(screen.getByText('W oknie nocnym zmieszczą się 2 konta przy tych limitach.')).toBeInTheDocument();
    expect(screen.getByTestId('lim-impact')).toHaveTextContent('5 obecnych kont przekroczy nowe limity.');
    await act(() => i18n.changeLanguage('en'));
  });

  it('exposes status as text, a live region and a table for the same figures', async () => {
    const api = adminApi();
    vi.spyOn(api, 'previewAdminLimits').mockResolvedValue(shaped({ accounts: 50, impacted: { accountsOverNewLimits: 0, byLimit: {} } }));
    renderApp('/admin/settings', api);
    const card = await screen.findByTestId('admin-settings-limits');
    const status = await within(card).findByTestId('lim-status', {}, { timeout: 2500 });
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('It fits');
    const disk = within(card).getByRole('progressbar', { name: 'Disk use' });
    expect(disk).toHaveAttribute('aria-valuemin', '0');
    expect(disk).toHaveAttribute('aria-valuemax', '100');
    expect(disk).toHaveAttribute('aria-valuetext', expect.stringMatching(/%/));
    const table = within(card).getByRole('table', { name: 'Capacity figures', hidden: true });
    expect(within(table).getAllByRole('row').length).toBeGreaterThan(1);
    const digest = [...card.querySelectorAll('h2, h3, button, input, [role="progressbar"], [role="status"], table')].map((el) =>
      [el.tagName.toLowerCase(), el.getAttribute('role') ?? '', el.getAttribute('aria-label') ?? '', el.getAttribute('data-testid') ?? ''].join('|'),
    );
    expect(digest).toMatchInlineSnapshot(`
      [
        "h2|||",
        "h3|||",
        "button||Decrease APK builds per day|",
        "input|||lim-input-buildsPerDay",
        "button||Increase APK builds per day|",
        "button||Restore the default for APK builds per day|",
        "h3|||",
        "button||Decrease APK files|",
        "input|||lim-input-apkFiles",
        "button||Increase APK files|",
        "button||Restore the default for APK files|",
        "button||Decrease APK size|",
        "input|||lim-input-apkStorageMb",
        "button||Increase APK size|",
        "button||Restore the default for APK size|",
        "button||Decrease File storage|",
        "input|||lim-input-fileDays",
        "button||Increase File storage|",
        "button||Restore the default for File storage|",
        "button||Decrease Data after suspension|",
        "input|||lim-input-dataAfterSuspendDays",
        "button||Increase Data after suspension|",
        "button||Restore the default for Data after suspension|",
        "h3|||",
        "input|||lim-scenario-today",
        "input|||lim-scenario-seats",
        "input|||lim-scenario-custom",
        "p|status||lim-status",
        "div|progressbar|Disk use|",
        "div|progressbar|Builder load|",
        "table|||",
      ]
    `);
  });
});
