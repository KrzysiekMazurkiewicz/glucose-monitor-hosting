import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import deJson from '@/i18n/locales/de.json';
import { consoleText } from '@/features/admin/consoleText';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/**
 * Review of the whole Settings tab (Ustawienia): defects found by reading the code, each pinned here.
 * 1. With the calculator at “does not fit”, EVERY limit save was blocked, even lowering a limit or changing a field the calculator does not use,
 *    so the owner could not save anything (and could not even get back under capacity).
 * 2. The steppers and the save / reset / discard buttons were 34–40 px, below the 44 px touch target.
 * 3. German texts must use the formal address (Sie) like the rest of the admin panel.
 */

const adminApi = () => makeApi((db) => seedAdmin(db));

function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') out.push(node);
  else if (node && typeof node === 'object') for (const v of Object.values(node)) strings(v, out);
  return out;
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('settings › limits: an existing overrun does not lock the form', () => {
  it('lowering a limit or changing an unrelated field saves while the calculator says “does not fit”; raising a limit that costs capacity stays blocked', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const save = vi.spyOn(api, 'updateAdminLimits');
    renderApp('/admin/settings', api);

    // 1000 accounts overrun the builders and the disk already with the SAVED limits (3 builds per day, 5 files)
    await user.click(await screen.findByTestId('lim-scenario-custom'));
    const accounts = screen.getByTestId('lim-custom-accounts');
    await user.clear(accounts);
    await user.type(accounts, '1000');
    await waitFor(() => expect(screen.getByTestId('lim-status')).toHaveTextContent('It does not fit'), { timeout: 3000 });

    // an unrelated field (file retention) is allowed, with a calm note instead of a block
    const keep = screen.getByTestId('lim-input-fileDays');
    await user.clear(keep);
    await user.type(keep, '20');
    await waitFor(() => expect(screen.getByTestId('lim-save')).toBeEnabled(), { timeout: 3000 });
    expect(screen.getByTestId('lim-over-existing')).toHaveTextContent('already does not fit');
    expect(screen.queryByTestId('lim-over')).not.toBeInTheDocument();

    // raising builds per day makes the worst case worse: blocked, with the suggestion
    const builds = screen.getByTestId('lim-input-buildsPerDay');
    await user.clear(builds);
    await user.type(builds, '4');
    await waitFor(() => expect(screen.getByTestId('lim-over')).toBeInTheDocument(), { timeout: 3000 });
    expect(screen.getByTestId('lim-save')).toBeDisabled();
    expect(screen.queryByTestId('lim-over-existing')).not.toBeInTheDocument();

    // lowering it is allowed even though the result is still over capacity (1 build a day for 1000 accounts still does not fit)
    await user.clear(builds);
    await user.type(builds, '1');
    await waitFor(() => expect(screen.getByTestId('lim-save')).toBeEnabled(), { timeout: 3000 });
    expect(screen.getByTestId('lim-status')).toHaveTextContent('It does not fit');
    expect(screen.queryByTestId('lim-over')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('lim-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ buildsPerDay: 1, fileDays: 20 })));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Limits saved'));
  });
});

describe('settings › touch targets', () => {
  it('steppers, save, reset and discard are at least 44 px (h-11), not the old 34–40 px', async () => {
    const user = userEvent.setup();
    renderApp('/admin/settings', adminApi());
    const tall = (el: HTMLElement) => {
      expect(el.className, el.textContent || el.getAttribute('aria-label') || '').toMatch(/(^|\s)h-11(\s|$)/);
      expect(el.className).not.toMatch(/(^|\s)h-(10|\[34px\])(\s|$)/);
    };
    const square = (el: HTMLElement) => {
      tall(el);
      expect(el.className).toMatch(/(^|\s)w-11(\s|$)/);
    };
    square(await screen.findByRole('button', { name: 'Raise the limit' }));
    square(screen.getByRole('button', { name: 'Lower the limit' }));
    tall(screen.getByRole('button', { name: 'Save the limit' }));
    square(screen.getByRole('button', { name: 'Increase APK builds per day' }));
    square(screen.getByRole('button', { name: 'Decrease APK builds per day' }));
    tall(screen.getByRole('button', { name: 'Restore the default for APK builds per day' }));
    const field = screen.getByTestId('lim-input-buildsPerDay');
    await user.clear(field);
    await user.type(field, '4');
    const unsaved = await screen.findByTestId('lim-unsaved');
    tall(within(unsaved).getByRole('button', { name: 'Discard' }));
    tall(within(unsaved).getByTestId('lim-save'));
  });
});

describe('settings › German texts use the formal address', () => {
  it('no informal pronoun or imperative in the German console texts and the limit calculator texts', () => {
    const informal = /\b(du|dich|dir|dein|deine|deinem|deinen|deiner|prüfe|stell|geh)\b/i;
    const lim = Object.entries(deJson as Record<string, string>)
      .filter(([k]) => k.startsWith('lim_') || k.startsWith('problem_validation_failed_total'))
      .map(([, v]) => v);
    const offenders = [...strings(consoleText('de')), ...lim].filter((s) => informal.test(s));
    expect(offenders).toEqual([]);
  });
});
