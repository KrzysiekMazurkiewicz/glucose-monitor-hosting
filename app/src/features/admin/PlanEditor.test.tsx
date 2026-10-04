import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedAdmin } from '@/api/mock/seed';
import { PLAN_VIEW_KEY } from '@/features/admin/console/PlanEditor';
import { makeApi, renderApp, setupI18n } from '@/test/render';

const matchMedia = window.matchMedia;

beforeEach(async () => {
  await setupI18n('pl');
  window.localStorage.removeItem(PLAN_VIEW_KEY);
  window.matchMedia = matchMedia;
});

afterEach(() => {
  window.localStorage.removeItem(PLAN_VIEW_KEY);
  window.matchMedia = matchMedia;
});

function wideScreen() {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('min-width: 1024px'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

async function showTable() {
  window.localStorage.setItem(PLAN_VIEW_KEY, 'table');
}

describe('admin plan feature matrix', () => {
  it('renders differentiating features against every plan and keeps panel features read-only', async () => {
    await showTable();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    const matrix = within(await screen.findByTestId('admin-plan-matrix'));
    const table = within(matrix.getByRole('table'));
    expect(table.getAllByRole('columnheader').map((h) => h.textContent?.replace(/\s+/g, ' '))).toEqual(
      expect.arrayContaining([expect.stringMatching(/Trial/), expect.stringMatching(/Standard/), expect.stringMatching(/Plus/)]),
    );
    expect(table.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Kopie zapasowe', 'Eksport danych', 'Wsparcie', 'Budowanie AAPS']);
    for (const plan of ['Trial', 'Standard', 'Plus']) {
      expect(table.getByRole('switch', { name: `Kopie zapasowe w planie ${plan}` })).toBeChecked();
      expect(table.getByRole('switch', { name: `Eksport danych w planie ${plan}` })).toBeChecked();
      expect(table.getByRole('switch', { name: `Wsparcie w planie ${plan}` })).toBeChecked();
    }
    expect(table.getByRole('switch', { name: 'Budowanie AAPS w planie Plus' })).toBeChecked();
    expect(table.getByRole('switch', { name: 'Budowanie AAPS w planie Trial' })).not.toBeChecked();
    expect(table.getByRole('switch', { name: 'Budowanie AAPS w planie Standard' })).not.toBeChecked();
    const always = screen.getByTestId('admin-plan-always');
    expect(within(always).getByRole('heading', { name: 'W każdym planie' })).toBeInTheDocument();
    expect(always).toHaveTextContent('Pakiet szkolny – karta i link dla nauczycielki');
    expect(within(always).queryByRole('switch')).not.toBeInTheDocument();
    expect(within(always).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('toggles a cell from the keyboard and names it for the feature and the plan', async () => {
    await showTable();
    const user = userEvent.setup();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    const trial = await screen.findByRole('switch', { name: 'Kopie zapasowe w planie Trial' });
    trial.focus();
    await user.keyboard('{ArrowRight}');
    const standard = screen.getByRole('switch', { name: 'Kopie zapasowe w planie Standard' });
    expect(standard).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    const exportStandard = screen.getByRole('switch', { name: 'Eksport danych w planie Standard' });
    expect(exportStandard).toHaveFocus();
    await user.keyboard(' ');
    expect(exportStandard).not.toBeChecked();
    expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 1');
  });

  it('keeps one draft, previews every changed plan, and saves only those plans', async () => {
    await showTable();
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const preview = vi.spyOn(api, 'previewAdminPlanFeatures');
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await user.click(await screen.findByRole('switch', { name: 'Eksport danych w planie Trial' }));
    await user.click(screen.getByRole('switch', { name: 'Wsparcie w planie Standard' }));
    expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 2');
    await user.click(screen.getByTestId('admin-features-matrix-preview'));
    const affected = await screen.findByTestId('admin-features-matrix-affected');
    expect(affected).toHaveTextContent('Trial');
    expect(affected).toHaveTextContent('Standard');
    expect(affected).not.toHaveTextContent('Plus');
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenCalledWith('trial', expect.objectContaining({ featureRemoval: 'retain', features: expect.not.arrayContaining(['export']) }));
    expect(preview).toHaveBeenCalledWith('standard', expect.objectContaining({ features: expect.not.arrayContaining(['support']) }));
    expect(upd).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('admin-plan-discard'));
    expect(screen.queryByTestId('admin-plan-draft')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Eksport danych w planie Trial' })).toBeChecked();
    await user.click(screen.getByRole('switch', { name: 'Eksport danych w planie Standard' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    const confirm = await screen.findByTestId('admin-features-matrix-confirm');
    expect(confirm).toHaveTextContent('Standard');
    expect(confirm).toHaveTextContent('4');
    expect(within(confirm).queryByText('Trial')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('admin-features-matrix-confirm-go'));
    await waitFor(() => expect(upd).toHaveBeenCalledTimes(1));
    expect(upd).toHaveBeenCalledWith('standard', { features: ['backups', 'support'], featureRemoval: 'retain' });
    await waitFor(() => expect(screen.queryByTestId('admin-plan-draft')).not.toBeInTheDocument());
  });

  it('reports a partial save: the plans that were stored and the plan that failed', async () => {
    await showTable();
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const orig = api.updateAdminPlan.bind(api);
    const upd = vi.spyOn(api, 'updateAdminPlan').mockImplementation(async (id, body) => {
      if (id === 'plus') throw new ApiError(makeProblem('internal_error', 500, 'fail'));
      return orig(id, body);
    });
    renderApp('/admin/pricing', api);
    await user.click(await screen.findByRole('switch', { name: 'Eksport danych w planie Standard' }));
    await user.click(screen.getByRole('switch', { name: 'Kopie zapasowe w planie Plus' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    const result = await screen.findByTestId('admin-features-save-result');
    expect(result).toHaveTextContent('Zapisano: Standard.');
    expect(result).toHaveTextContent('Nie zapisano: Plus.');
    expect(result.querySelector('[data-problem-code="internal_error"]')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 1'));
    expect(screen.getByRole('switch', { name: 'Kopie zapasowe w planie Plus' })).not.toBeChecked();
    expect(upd.mock.calls.map((c) => c[0]).sort()).toEqual(['plus', 'standard']);
    const after = await api.getAdminPlans();
    expect(after.items.find((p) => p.id === 'standard')!.features.some((f) => f.key === 'export')).toBe(false);
    expect(after.items.find((p) => p.id === 'plus')!.features.some((f) => f.key === 'backups')).toBe(true);
  });

  it('refuses to save AAPS builds onto a plan that is on sale while the builder is off', async () => {
    await showTable();
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.aapsBuilderOff = true;
    });
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await waitFor(() => expect(screen.getByTestId('admin-plans')).toHaveAttribute('data-builder', 'off'));
    expect(screen.getByTestId('admin-aaps-unpurchasable-plus')).toHaveTextContent('Niekupowalne: budowanie APK jest wyłączone na serwerze');
    await user.click(screen.getByRole('switch', { name: 'Budowanie AAPS w planie Standard' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    expect(await screen.findByTestId('admin-aaps-block')).toHaveTextContent('Niekupowalne: budowanie APK jest wyłączone na serwerze');
    expect(screen.queryByTestId('admin-features-matrix-confirm')).not.toBeInTheDocument();
    expect(upd).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('admin-plan-discard'));
    await user.click(screen.getByRole('switch', { name: 'Budowanie AAPS w planie Plus' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    await waitFor(() => expect(upd).toHaveBeenCalledTimes(1));
    expect(upd).toHaveBeenCalledWith('plus', expect.objectContaining({ features: expect.not.arrayContaining(['aaps_build']) }));
  });

  it('in the tab editor, blocks turning a plan on sale when it includes AAPS builds and the builder is off', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.aapsBuilderOff = true;
    });
    await api.updateAdminPlan('trial', { active: false });
    await api.updateAdminPlan('trial', { features: ['backups', 'export', 'support', 'aaps_build'] });
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await waitFor(() => expect(screen.getByTestId('admin-plans')).toHaveAttribute('data-builder', 'off'));
    await user.click(screen.getByTestId('admin-plan-trial'));
    expect(screen.getByTestId('admin-aaps-unpurchasable')).toHaveTextContent('Niekupowalne: budowanie APK jest wyłączone na serwerze');
    expect(screen.getByRole('checkbox', { name: 'W sprzedaży' })).toBeDisabled();
    await user.click(screen.getByTestId('admin-plan-standard'));
    const selected = screen.getByRole('tab', { selected: true });
    expect(selected).toHaveTextContent('Standard');
    expect(selected.className).toMatch(/underline/);
    expect(selected.className).toMatch(/font-extrabold/);
    expect(selected.querySelector('svg')).toBeTruthy();
    const plus = screen.getByRole('tab', { name: /Plus/ });
    expect(plus).toHaveAttribute('aria-selected', 'false');
    expect(plus.className).not.toMatch(/underline/);
    await user.click(screen.getByRole('checkbox', { name: 'Budowanie AAPS' }));
    await user.click(screen.getByTestId('admin-plan-save'));
    expect(await screen.findByTestId('admin-aaps-block')).toHaveTextContent('Niekupowalne: budowanie APK jest wyłączone na serwerze');
    expect(upd).not.toHaveBeenCalled();
  });

  it('remembers the table or tabs choice and defaults from the screen width', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const first = renderApp('/admin/pricing', api);
    expect(await screen.findByTestId('admin-plan-editor')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zakładki', pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tabela' }));
    expect(screen.getByTestId('admin-plan-matrix')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-plan-editor')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(PLAN_VIEW_KEY)).toBe('table');
    first.unmount();
    const second = renderApp('/admin/pricing', api);
    expect(await screen.findByTestId('admin-plan-matrix')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zakładki' }));
    expect(window.localStorage.getItem(PLAN_VIEW_KEY)).toBe('tabs');
    second.unmount();
    const third = renderApp('/admin/pricing', api);
    expect(await screen.findByTestId('admin-plan-editor')).toBeInTheDocument();
    third.unmount();
    window.localStorage.removeItem(PLAN_VIEW_KEY);
    wideScreen();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    expect(await screen.findByTestId('admin-plan-matrix')).toBeInTheDocument();
  });

  it('uses the German feature name in the cell label', async () => {
    await setupI18n('de');
    await showTable();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    expect(await screen.findByRole('switch', { name: 'Datensicherungen im Tarif Standard' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'AAPS bauen im Tarif Plus' })).toBeChecked();
    expect(screen.getByRole('rowheader', { name: 'Datenexport' })).toBeInTheDocument();
    expect(screen.queryByRole('rowheader', { name: 'Backups' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'In jedem Tarif' })).toBeInTheDocument();
  });
});
