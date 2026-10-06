import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { GlucoseItemDto, PlanDto, PlansCatalogDto } from '@/api/types';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { ago, agoText, chartModel, deltaPer5, fmtDelta, fmtValue, gearRows, statusOf } from './model';
import { liveText } from './text';

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse('2026-10-01T12:00:00Z');
const L = liveText('pl');

function item(o: Partial<GlucoseItemDto> = {}): GlucoseItemDto {
  return {
    subscriptionId: 'sub_1', instanceId: 'ins_1', subdomain: 'zosia', units: 'mg/dl', unreachable: false, fetchedAt: new Date(NOW).toISOString(),
    readings: [], treatments: [], loop: null, device: null, stats14: null, ...o,
  };
}
/** readings every 5 min for `hours`, ending `endAgoMin` minutes before NOW */
function series(hours: number, v: (i: number) => number, endAgoMin = 1): GlucoseItemDto['readings'] {
  const n = hours * 12;
  return Array.from({ length: n }, (_, i) => [NOW - endAgoMin * 60_000 - (n - 1 - i) * 300_000, v(i), 'Flat'] as GlucoseItemDto['readings'][number]);
}

describe('glucose model', () => {
  it('status: in range / high / low by the last reading, stale after 20 min, none without readings', () => {
    expect(statusOf(item(), NOW)).toBe('none');
    expect(statusOf(item({ readings: series(1, () => 120) }), NOW)).toBe('ok');
    expect(statusOf(item({ readings: series(1, () => 200) }), NOW)).toBe('high');
    expect(statusOf(item({ readings: series(1, () => 60) }), NOW)).toBe('low');
    expect(statusOf(item({ readings: series(1, () => 120, 21) }), NOW)).toBe('stale');
  });

  it('change per 5 min from the reading ~5 min before; mmol formatting with a comma in Polish', () => {
    const g = item({ readings: series(1, (i) => 100 + i * 3) });
    expect(deltaPer5(g)).toBeCloseTo(3);
    expect(fmtDelta(3, 'mg/dl', 'pl')).toBe('+3');
    expect(fmtDelta(-9, 'mmol', 'pl')).toBe('−0,5');
    expect(fmtValue(142, 'mmol', 'pl')).toBe('7,9');
    expect(fmtValue(142.4, 'mg/dl', 'pl')).toBe('142');
    expect(deltaPer5(item({ readings: [[NOW - 60_000, 120, null]] }))).toBeNull();
  });

  it('chart: the last reading sits at "now", a gap breaks the line, markers follow treatments, a fresh loop adds the forecast', () => {
    const readings = [...series(2, () => 150, 90), ...series(1, () => 150)]; // 34 min without readings in between
    const g = item({
      readings,
      treatments: [{ at: NOW - 30 * 60_000, kind: 'meal', carbs: 45 }, { at: NOW - 10 * 3_600_000, kind: 'insulin', insulin: 2 }],
      loop: { app: 'AAPS', at: NOW - 2 * 60_000, iob: 1.2, cob: 20, basalRate: 0.4, basalMinutesLeft: 20, forecast: [150, 152, 155, 158, 160, 162, 165] },
    });
    const c = chartModel(g, NOW, 6, L);
    expect(c.W).toBe(520);
    expect(c.forecast).not.toBeNull();
    expect(c.last!.x).toBeCloseTo(520 - (520 * 60_000) / (6 * 3_600_000), 0);
    expect(c.line.match(/M/g)).toHaveLength(2); // the gap splits the line
    expect(c.markers).toEqual([expect.objectContaining({ kind: 0, title: 'Posiłek · 45 g' })]); // the 10 h old insulin is outside 6 h
    const stale = chartModel(item({ readings: series(2, () => 150, 40), loop: g.loop }), NOW, 6, L);
    expect(stale.forecast).toBeNull();
    expect(stale.W).toBe(600);
  });

  it('devices: only reported rows, site change due after 3 days, low phone battery warns', () => {
    const rows = gearRows(item({ device: { uploaderBattery: 15, pumpBattery: null, pumpReservoir: null, sensorStartedAt: NOW - 8.5 * 86_400_000, siteChangedAt: NOW - 3.2 * 86_400_000, insulinChangedAt: null } }), NOW, 'pl', L);
    expect(rows.map((r) => r.key)).toEqual(['sensor', 'site', 'phone']);
    expect(rows[0]).toMatchObject({ value: 'Dzień 9', warn: false });
    expect(rows[1]).toMatchObject({ note: 'Czas na wymianę wkłucia', warn: true });
    expect(rows[2]).toMatchObject({ value: '15%', note: 'Naładuj telefon', warn: true });
    expect(gearRows(item(), NOW, 'pl', L)).toEqual([]);
  });

  it('relative time', () => {
    expect(ago(NOW - 3 * 60_000, NOW, 'en')).toMatch(/3 min/);
    expect(ago(NOW - 5 * 3_600_000, NOW, 'en')).toMatch(/5 hr/);
  });

  it('"X ago" of the last reading in the words of Źródła danych and Pierwsze kroki: minutes, hours under 48 h, then days', () => {
    const W = { now: 'przed chwilą', min: '{n} min temu', h: '{n} h temu', d: '{n} dni temu' };
    const at = (ms: number) => new Date(NOW - ms).toISOString();
    expect(agoText(null, NOW, W)).toBe('');
    expect(agoText(at(29_000), NOW, W)).toBe('przed chwilą');
    expect(agoText(at(-60_000), NOW, W)).toBe('przed chwilą'); // a clock ahead of ours is "just now", never negative
    expect(agoText(at(59 * 60_000), NOW, W)).toBe('59 min temu');
    expect(agoText(at(60 * 60_000), NOW, W)).toBe('1 h temu');
    expect(agoText(at(47 * 3_600_000 + 59 * 60_000), NOW, W)).toBe('48 h temu');
    expect(agoText(at(48 * 3_600_000), NOW, W)).toBe('2 dni temu');
  });
});

describe('Today (/dashboard/today) on real data', () => {
  it('shows the instance from GET /me/glucose: value, loop, devices, 14-day ranges; the range changes the axis; phone and night views', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('today-value')).toHaveTextContent(/^\d{2,3}$/);
    expect(screen.getByTestId('medical-notice')).toHaveTextContent('Not a medical device.');
    expect(screen.getByTestId('today-loop')).toHaveTextContent('AAPS');
    expect(screen.getByTestId('today-loop')).toHaveTextContent('1.2 U');
    // therapy from Nightscout: the temporary profile with its %, the temporary target in the instance units
    expect(screen.getByTestId('today-profile-now')).toHaveTextContent(/^Profile: Dzień · 120% · until \d{2}:\d{2}/);
    expect(screen.getByTestId('today-therapy-target')).toHaveTextContent(/Temporary target140–160 mg\/dLuntil \d{2}:\d{2}.* · Activity/);
    expect(screen.queryByTestId('today-therapy-loopOff')).toBeNull();
    expect(screen.getAllByTestId('today-target')).toHaveLength(1);
    expect(screen.getAllByTestId('today-profile').map((x) => x.textContent)).toEqual(['120%']);
    expect(screen.getByTestId('today-gear')).toHaveTextContent('Uploading phone');
    expect(screen.getByTestId('today-bands')).toHaveTextContent('In range 70–180');
    expect(screen.getByTestId('today-gmi')).toHaveTextContent(/%/);
    expect(screen.getAllByTestId('today-marker').length).toBeGreaterThan(0);
    expect(screen.getByTestId('today-forecast')).toBeInTheDocument();
    expect(screen.getByTestId('today-totals')).toHaveTextContent('Today so far');
    // basal strip: the loop's temp basal or the profile plan, with the current rate
    expect(screen.getByTestId('today-basal')).toHaveAccessibleName(/Basal: basal [\d.]+ U\/h/);
    expect(screen.getByTestId('today-ticks').children.length).toBeGreaterThanOrEqual(5);
    await user.click(screen.getByRole('button', { name: '24 h' }));
    // 24 h: a tick every 4 hours on round clock times
    expect(screen.getByTestId('today-ticks').children.length).toBeGreaterThanOrEqual(5);
    expect(screen.getByTestId('today-ticks').children.length).toBeLessThanOrEqual(7);
    // menu: Today is a real screen now (no "soon")
    const nav = await screen.findByTestId('account-nav');
    expect(within(nav).getByRole('link', { name: /^Today$/ })).toHaveAttribute('aria-current', 'page');
    await user.click(screen.getByRole('button', { name: 'Phone' }));
    expect(screen.getByTestId('today-phone-day')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Night' }));
    expect(screen.getByTestId('today-phone-night')).toHaveStyle({ background: '#000000' });
  });

  it('stale data, an unreachable instance and an instance without readings are said plainly (Polish, mmol/L)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const now = Date.now();
    vi.spyOn(api, 'getGlucose').mockResolvedValue([
      { ...item({ subdomain: 'dziadek', units: 'mmol', unreachable: true }), readings: Array.from({ length: 24 }, (_, i) => [now - 47 * 60_000 - (23 - i) * 300_000, 150, 'Flat'] as GlucoseItemDto['readings'][number]) },
      item({ subscriptionId: 'sub_2', instanceId: 'ins_2', subdomain: 'mama' }),
    ]);
    renderApp('/dashboard/today', api);
    expect(await screen.findByTestId('today-stale')).toHaveTextContent('Brak nowych danych od 47 min');
    expect(screen.getByTestId('today-unreachable')).toBeInTheDocument();
    expect(screen.getByTestId('today-value')).toHaveTextContent('8,3');
    await user.click(screen.getByTestId('today-person-mama'));
    expect(screen.getByTestId('today-empty')).toHaveTextContent('Ta instancja nie ma jeszcze odczytów');
  });

  it('an account without instances gets the "add a person" call to action', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue([]);
    renderApp('/dashboard/today', api);
    expect(await screen.findByTestId('today-none')).toHaveTextContent('Add a person');
  });
});

describe('Start (/dashboard) and Plan & invoices (/dashboard/billing)', () => {
  it('trial: the hero counts the days, the 14-day tiles are real, Plus is greyed; "Choose a plan" pays the upgrade via POST /me/upgrade', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d' }));
    const upgrade = vi.spyOn(api, 'upgrade');
    renderApp('/dashboard', api);
    const hero = await screen.findByTestId('start-hero-trial');
    expect(hero).toHaveTextContent('Okres próbny do');
    expect(within(hero).getByRole('link', { name: 'Porównaj Hosting i Plus' })).toHaveAttribute('href', '/dashboard/billing#your-plan');
    expect(screen.getByTestId('start-days')).toHaveTextContent('9');
    await waitFor(() => expect(screen.getByTestId('start-tile-readings')).not.toHaveTextContent(/^0/));
    expect(screen.getByTestId('start-without')).toHaveTextContent('koniec okresu próbnego');
    expect(screen.getByTestId('start-plus')).not.toHaveTextContent(/wkrótce|coming soon/i);
    expect(screen.getByTestId('start-plus')).toHaveTextContent('Budowanie AAPS');
    // suggestedCurrency from the API is EUR, and Standard month has a EUR price
    expect(screen.getByTestId('start-total')).toHaveTextContent(/€|EUR/);
    await user.click(screen.getByTestId('start-row-cta'));
    const dlg = await screen.findByTestId('pay-dialog');
    await user.click(within(dlg).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(upgrade).toHaveBeenCalledWith(expect.objectContaining({ planId: 'standard', interval: 'month', currency: 'EUR' }), expect.any(String), expect.any(String));
    expect(go.mock.calls[0]![0]).toMatch(/^\/mock\/checkout\//);
  });

  it('paid account: Start says everything works; billing lists the person card, the greyed Plus plan and the payment history', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db));
    const { router } = renderApp('/dashboard', api);
    expect(await screen.findByTestId('start-hero-paid')).toHaveTextContent('Everything works.');
    expect(screen.queryByTestId('start-without')).not.toBeInTheDocument();
    await router.navigate('/dashboard/billing');
    const card = await screen.findByTestId(/^billing-person-/);
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Renews|Paid until/);
    expect(within(card).getByText('Card')).toBeInTheDocument();
    expect(screen.getByTestId('your-plan')).toBeInTheDocument();
    expect(screen.getByTestId('your-plan')).not.toHaveTextContent(/coming soon|wkrótce/i);
    expect(await screen.findByTestId('billing-history')).toBeInTheDocument();
    const nav = screen.getByTestId('account-nav');
    expect(within(nav).getByRole('link', { name: /^Plan & invoices/ })).toHaveAttribute('aria-current', 'page');
  });

  it('the old account management lives under People (/dashboard/people)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('sub-badge')).toBeInTheDocument();
    expect(within(screen.getByTestId('account-nav')).getByRole('link', { name: /^People$/ })).toHaveAttribute('aria-current', 'page');
  });
});

describe('access granted by GlucareHub (admin › Special access)', () => {
  it('no end date: "Access from GlucareHub" hero instead of the trial countdown, no "Choose a plan", nothing to pay, no trial days in the menu', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', billingMode: 'manual_renewal', grant: { plan: 'plus', untilDays: null } }));
    renderApp('/dashboard', api);
    const hero = await screen.findByTestId('start-hero-granted');
    expect(hero).toHaveTextContent('Dostęp od GlucareHub · Plus');
    expect(hero).toHaveTextContent('Bez opłat, bez daty końca');
    expect(screen.getByTestId('start-grant-term')).toHaveTextContent('bezterminowo');
    expect(screen.queryByTestId('start-hero-trial')).not.toBeInTheDocument();
    expect(screen.queryByTestId('start-days')).not.toBeInTheDocument();
    expect(screen.queryByTestId('start-without')).not.toBeInTheDocument();
    expect(screen.queryByTestId('start-row-cta')).not.toBeInTheDocument();
    expect(screen.getByTestId('start-row-grant')).toHaveTextContent('Dostęp przyznany');
    expect(screen.queryByTestId('start-total')).not.toBeInTheDocument();
    expect(screen.queryByText(/dni do końca/)).not.toBeInTheDocument();
  });

  it('with an end date: the hero counts the days of access and Plan & invoices says who granted it until when', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', billingMode: 'manual_renewal', grant: { plan: 'hosting', untilDays: 80 } }));
    const { router } = renderApp('/dashboard', api);
    const hero = await screen.findByTestId('start-hero-granted');
    expect(hero).toHaveTextContent('Bez opłat do');
    expect(screen.getByTestId('start-grant-term')).toHaveTextContent('80');
    await router.navigate('/dashboard/billing');
    expect(await screen.findByTestId('billing-status')).toHaveTextContent(/Dostęp przyznany przez GlucareHub · do /);
    expect(screen.queryByTestId('billing-cta')).not.toBeInTheDocument();
  });
});

describe('plan prices on Start and Plan & invoices', () => {
  it('a yearly subscription is labelled yearly and is not added into a monthly total', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db, { planId: 'standard-year-eur' }));
    const { router } = renderApp('/dashboard', api);
    const total = await screen.findByTestId('start-total');
    expect(total).toHaveTextContent('/ year');
    expect(total).not.toHaveTextContent('/ month');
    await router.navigate('/dashboard/billing');
    const card = await screen.findByTestId(/^billing-person-/);
    expect(card).toHaveTextContent('/ year');
    expect(card).not.toHaveTextContent('/ month');
  });

  it('a trial does not offer an upgrade when the catalogue has no purchasable price', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d' }));
    const listed: PlanDto = {
      id: 'standard', name: 'Standard', description: '', tier: 'standard', intervals: ['month'], sortOrder: 10, recommended: true, trialDays: null, features: [],
      prices: { month: { EUR: { priceMinor: 349, purchasable: false } } },
    };
    const catalog: PlansCatalogDto = { suggestedCurrency: 'EUR', items: [listed] };
    api.getPlans = async () => catalog;
    renderApp('/dashboard', api);
    await screen.findByTestId('start-hero-trial');
    expect(screen.queryByTestId('start-row-cta')).not.toBeInTheDocument();
    expect(screen.getByTestId('start-plans')).toHaveTextContent('Paid plans are switched off');
  });
});
