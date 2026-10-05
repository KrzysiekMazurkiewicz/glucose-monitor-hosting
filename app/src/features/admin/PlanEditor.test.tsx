import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedAdmin } from '@/api/mock/seed';
import { PLAN_VIEW_KEY } from '@/features/admin/console/PlanEditor';
import { loadCatalogue, readCachedPlans } from '@/features/pricing/plansCache';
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
    expect(table.getAllByRole('rowheader')).toHaveLength(19);
    expect(table.getByRole('rowheader', { name: 'Start' })).toBeInTheDocument();
    expect(table.getByRole('rowheader', { name: 'Osoby' })).toBeInTheDocument();
    expect(table.getByRole('rowheader', { name: 'Plan i faktury' })).toBeInTheDocument();
    expect(table.getAllByRole('switch')).toHaveLength(16 * 3);
    for (const plan of ['Trial', 'Standard', 'Plus']) {
      expect(table.getByRole('switch', { name: `Dziś w planie ${plan}` })).toBeChecked();
      expect(table.getByRole('checkbox', { name: new RegExp(`Start w planie ${plan}`) })).toBeDisabled();
    }
    expect(table.getByRole('switch', { name: 'Raporty w planie Plus' })).toBeChecked();
    expect(table.getByRole('switch', { name: 'Raporty w planie Standard' })).not.toBeChecked();
    expect(table.getByRole('switch', { name: 'Raporty w planie Trial' })).not.toBeChecked();
    expect(table.getByRole('rowheader', { name: /Integracje/ })).toHaveTextContent('Wkrótce');
    expect(table.getByRole('rowheader', { name: /Karta ICE/ })).not.toHaveTextContent('Wkrótce'); // prawdziwy ekran
    expect(screen.getByTestId('admin-plan-snapshot')).toHaveTextContent('Dodanie funkcji działa od razu');
    expect(table.getByRole('switch', { name: 'Aplikacja AAPS w planie Plus' })).toBeChecked();
    expect(table.getByRole('switch', { name: 'Aplikacja AAPS w planie Standard' })).not.toBeChecked();
    expect(screen.getByTestId('admin-matrix-group-monitoring')).toHaveTextContent('Monitoring');
    expect(screen.getAllByText('Zawsze dostępne').length).toBeGreaterThan(0);
  });

  it('toggles a cell from the keyboard and names it for the feature and the plan', async () => {
    await showTable();
    const user = userEvent.setup();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    const trial = await screen.findByRole('switch', { name: 'Dziś w planie Trial' });
    trial.focus();
    await user.keyboard('{ArrowRight}');
    const standard = screen.getByRole('switch', { name: 'Dziś w planie Standard' });
    expect(standard).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    const journalStandard = screen.getByRole('switch', { name: 'Dziennik w planie Standard' });
    expect(journalStandard).toHaveFocus();
    await user.keyboard(' ');
    expect(journalStandard).not.toBeChecked();
    expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 1');
  });

  it('keeps one draft, previews every changed plan, and saves only those plans', async () => {
    await showTable();
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const preview = vi.spyOn(api, 'previewAdminPlanFeatures');
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await user.click(await screen.findByRole('switch', { name: 'Dziennik w planie Trial' }));
    await user.click(screen.getByRole('switch', { name: 'Dziś w planie Standard' }));
    expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 2');
    const removal = screen.getByTestId('admin-feature-removal');
    expect(removal).toHaveTextContent('Obecni klienci zachowują ją do końca subskrypcji');
    expect(removal).toHaveTextContent('mają ją do końca już opłaconego okresu, potem znika');
    await user.click(screen.getByTestId('admin-features-matrix-preview'));
    const affected = await screen.findByTestId('admin-features-matrix-affected');
    expect(affected).toHaveTextContent('Trial');
    expect(affected).toHaveTextContent('Standard');
    expect(affected).not.toHaveTextContent('Plus');
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenCalledWith('trial', expect.objectContaining({ featureRemoval: 'retain', features: expect.not.arrayContaining(['screen_journal']) }));
    expect(preview).toHaveBeenCalledWith('standard', expect.objectContaining({ features: expect.not.arrayContaining(['screen_today']) }));
    expect(upd).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('admin-plan-discard'));
    expect(screen.queryByTestId('admin-plan-draft')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Dziennik w planie Trial' })).toBeChecked();
    await user.click(screen.getByRole('switch', { name: 'Dziś w planie Standard' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    const confirm = await screen.findByTestId('admin-features-matrix-confirm');
    expect(confirm).toHaveTextContent('Standard');
    expect(confirm).toHaveTextContent('4');
    expect(within(confirm).queryByText('Trial')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('admin-features-matrix-confirm-go'));
    await waitFor(() => expect(upd).toHaveBeenCalledTimes(1));
    expect(upd).toHaveBeenCalledWith('standard', expect.objectContaining({
      featureRemoval: 'retain',
      features: expect.not.arrayContaining(['screen_today']),
    }));
    expect(upd.mock.calls[0]![1].features).toEqual(expect.arrayContaining(['backups', 'screen_journal']));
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
    await user.click(await screen.findByRole('switch', { name: 'Dziś w planie Standard' }));
    await user.click(screen.getByRole('switch', { name: 'Dziennik w planie Plus' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    const result = await screen.findByTestId('admin-features-save-result');
    expect(result).toHaveTextContent('Zapisano: Standard.');
    expect(result).toHaveTextContent('Nie zapisano: Plus.');
    expect(result.querySelector('[data-problem-code="internal_error"]')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('admin-plan-draft')).toHaveTextContent('Niezapisane zmiany: 1'));
    expect(screen.getByRole('switch', { name: 'Dziennik w planie Plus' })).not.toBeChecked();
    expect(upd.mock.calls.map((c) => c[0]).sort()).toEqual(['plus', 'standard']);
    const after = await api.getAdminPlans();
    expect(after.items.find((p) => p.id === 'standard')!.features.some((f) => f.key === 'screen_today')).toBe(false);
    expect(after.items.find((p) => p.id === 'plus')!.features.some((f) => f.key === 'screen_journal')).toBe(true);
  });

  it('every plan that is stored drops the cached storefront catalogue, also when another plan of the same save fails; a save that stores nothing keeps it', async () => {
    await showTable();
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const orig = api.updateAdminPlan.bind(api);
    let refuseAll = true;
    vi.spyOn(api, 'updateAdminPlan').mockImplementation(async (id, body) => {
      if (refuseAll || id === 'plus') throw new ApiError(makeProblem('internal_error', 500, 'fail'));
      return orig(id, body);
    });
    await loadCatalogue(api);
    renderApp('/admin/pricing', api);
    await user.click(await screen.findByRole('switch', { name: 'Dziś w planie Standard' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    expect(await screen.findByTestId('admin-features-save-result')).toHaveTextContent('Nie zapisano: Standard.');
    expect(readCachedPlans()).not.toBeNull(); // nothing was stored: the storefront did not change
    refuseAll = false;
    await user.click(screen.getByRole('switch', { name: 'Dziennik w planie Plus' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    expect(await screen.findByTestId('admin-features-save-result')).toHaveTextContent('Zapisano: Standard.');
    expect(screen.getByTestId('admin-features-save-result')).toHaveTextContent('Nie zapisano: Plus.');
    expect(readCachedPlans()).toBeNull(); // Standard was stored, so the cached catalogue is out of date although Plus failed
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
    await user.click(screen.getByRole('switch', { name: 'Raporty w planie Plus' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    expect(await screen.findByTestId('admin-aaps-block')).toHaveTextContent('Niekupowalne: budowanie APK jest wyłączone na serwerze');
    expect(screen.queryByTestId('admin-features-matrix-confirm')).not.toBeInTheDocument();
    expect(upd).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('admin-plan-discard'));
    await user.click(screen.getByRole('switch', { name: 'Raporty w planie Standard' }));
    await user.click(screen.getByTestId('admin-plan-matrix-save'));
    await user.click(await screen.findByTestId('admin-features-matrix-confirm-go'));
    await waitFor(() => expect(upd).toHaveBeenCalledTimes(1));
    expect(upd).toHaveBeenCalledWith('standard', expect.objectContaining({ features: expect.arrayContaining(['screen_reports']) }));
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
    expect(await screen.findByRole('switch', { name: 'Heute im Tarif Standard' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Berichte im Tarif Plus' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Berichte im Tarif Standard' })).not.toBeChecked();
    expect(screen.getByRole('rowheader', { name: 'Tagebuch' })).toBeInTheDocument();
    expect(screen.queryByRole('rowheader', { name: 'Backups' })).not.toBeInTheDocument();
    expect(screen.getByTestId('admin-plan-snapshot')).toHaveTextContent('Eine hinzugefügte Funktion gilt sofort');
    expect(screen.getByRole('switch', { name: 'AAPS-App im Tarif Plus' })).toBeChecked();
  });
});
