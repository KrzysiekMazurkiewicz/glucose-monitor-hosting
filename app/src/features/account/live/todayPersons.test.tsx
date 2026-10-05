import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { GlucoseItemDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { personTone } from './PersonCard';

afterEach(() => vi.restoreAllMocks());

function item(o: Partial<GlucoseItemDto> = {}): GlucoseItemDto {
  return {
    subscriptionId: 'sub_1', instanceId: 'ins_1', subdomain: 'zosia', units: 'mg/dl', unreachable: false, fetchedAt: new Date().toISOString(),
    readings: [], treatments: [], loop: null, device: null, stats14: null, ...o,
  };
}
/** a reading every 5 min, the last one `endAgoMin` minutes before now */
function readings(value: number, endAgoMin: number, count = 24): GlucoseItemDto['readings'] {
  const t = Date.now();
  return Array.from({ length: count }, (_, i) => [t - endAgoMin * 60_000 - (count - 1 - i) * 300_000, value, 'Flat'] as GlucoseItemDto['readings'][number]);
}
const FIVE = [
  item({ subscriptionId: 'sub_1', instanceId: 'ins_1', subdomain: 'zosia', readings: readings(200, 1) }), // high
  item({ subscriptionId: 'sub_2', instanceId: 'ins_2', subdomain: 'mama', readings: readings(60, 1) }), // low
  item({ subscriptionId: 'sub_3', instanceId: 'ins_3', subdomain: 'tata', readings: readings(120, 1) }), // in range
  item({ subscriptionId: 'sub_4', instanceId: 'ins_4', subdomain: 'dziadek', readings: readings(150, 47) }), // stale: 47 min
  item({ subscriptionId: 'sub_5', instanceId: 'ins_5', subdomain: 'babcia' }), // no readings
];
const card = (sub: string) => screen.getByTestId(`today-person-${sub}`);
const valueOf = (sub: string) => within(card(sub)).getByTestId('person-card-value');

describe('Dziś: the person cards', () => {
  it('the only person is a plain card: not a button, no group, no "chosen" frame; colour hue and freshness dot', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue([item({ readings: readings(120, 1) })]);
    renderApp('/dashboard/today', api);
    const c = await screen.findByTestId('today-person-zosia');
    expect(c.tagName).toBe('DIV');
    expect(c).not.toHaveAttribute('aria-pressed');
    expect(c.className).not.toMatch(/border-2|border-foreground|border-primary/);
    expect(screen.queryByRole('group', { name: 'People' })).toBeNull();
    const avatar = within(c).getByTestId('person-avatar');
    expect(avatar).toHaveAttribute('data-tone', String(personTone('zosia')));
    expect(avatar.querySelector('[data-fresh="fresh"]')).not.toBeNull();
    expect(valueOf('zosia').className).toMatch(/text-g-ok/);
    expect(c).toHaveTextContent('Zosia');
    expect(c).toHaveTextContent(/1 min/);
  });

  it('several people: toggle buttons in a labelled group, the first chosen; the value colour follows the range, freshness the age of the data', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue(FIVE);
    renderApp('/dashboard/today', api);
    await screen.findByTestId('today-person-zosia');
    const group = screen.getByRole('group', { name: 'People' });
    expect(within(group).getAllByRole('button')).toHaveLength(5);
    expect(card('zosia')).toHaveAttribute('aria-pressed', 'true');
    for (const s of ['mama', 'tata', 'dziadek', 'babcia']) expect(card(s)).toHaveAttribute('aria-pressed', 'false');

    expect(valueOf('zosia').className).toMatch(/text-g-high/);
    expect(valueOf('mama').className).toMatch(/text-g-low/);
    expect(valueOf('tata').className).toMatch(/text-g-ok/);
    expect(valueOf('dziadek').className).toMatch(/text-g-stale/);
    expect(valueOf('babcia').className).toMatch(/text-g-stale/);
    expect(valueOf('babcia')).toHaveTextContent(/^—$/); // no value, no arrow

    const dot = (s: string) => within(card(s)).getByTestId('person-avatar').querySelector('[data-fresh]')!.getAttribute('data-fresh');
    expect(dot('zosia')).toBe('fresh');
    expect(dot('dziadek')).toBe('aging');
    expect(dot('babcia')).toBe('none');
    // what a screen reader gets in place of the dot
    expect(within(card('zosia')).getByText('Data is fresh.')).toBeInTheDocument();
    expect(within(card('dziadek')).getByText('Data older than 10 min.')).toBeInTheDocument();
    expect(within(card('babcia')).getByText('No readings.')).toBeInTheDocument();
    // the unit and the range are read out after the value
    expect(card('zosia')).toHaveAccessibleName(/mg\/dL, High/);
    expect(card('mama')).toHaveAccessibleName(/mg\/dL, Low/);
  });

  it('every person keeps their own hue; choosing a person moves the chosen frame and the main panel', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue(FIVE);
    renderApp('/dashboard/today', api);
    await screen.findByTestId('today-person-zosia');
    for (const s of ['zosia', 'mama', 'tata', 'dziadek', 'babcia']) {
      expect(within(card(s)).getByTestId('person-avatar')).toHaveAttribute('data-tone', String(personTone(s)));
    }
    expect(card('zosia').className).toMatch(/border-primary\/70/);
    expect(card('mama').className).not.toMatch(/border-primary\/70/);

    await user.click(card('mama'));
    expect(card('mama')).toHaveAttribute('aria-pressed', 'true');
    expect(card('zosia')).toHaveAttribute('aria-pressed', 'false');
    expect(card('mama').className).toMatch(/border-primary\/70/);
    expect(card('zosia').className).not.toMatch(/border-primary\/70/);
    expect(screen.getByRole('region', { name: 'Mama' })).toBeInTheDocument();
    expect(screen.getByTestId('today-value')).toHaveTextContent('60');

    // keyboard: Tab to a card and Space/Enter chooses it
    card('tata').focus();
    await user.keyboard('{Enter}');
    expect(card('tata')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Tata' })).toBeInTheDocument();
  });

  it.each([
    ['pl', 'Dane świeże.', 'Dane starsze niż 10 min.', 'Brak odczytów.'],
    ['de', 'Daten aktuell.', 'Daten älter als 10 Minuten.', 'Keine Werte.'],
  ] as const)('the freshness texts are translated (%s)', async (lang, fresh, aging, none) => {
    await setupI18n(lang);
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue(FIVE);
    renderApp('/dashboard/today', api);
    await screen.findByTestId('today-person-zosia');
    expect(within(card('zosia')).getByText(fresh)).toBeInTheDocument();
    expect(within(card('dziadek')).getByText(aging)).toBeInTheDocument();
    expect(within(card('babcia')).getByText(none)).toBeInTheDocument();
  });

  it('in mmol/L the card shows the comma value and the unit for screen readers', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getGlucose').mockResolvedValue([item({ units: 'mmol', readings: readings(142, 1) })]);
    renderApp('/dashboard/today', api);
    await screen.findByTestId('today-person-zosia');
    expect(valueOf('zosia')).toHaveTextContent('7,9');
    // the only person is a plain card (no role, so no accessible name): a screen reader simply reads its content
    expect(card('zosia')).toHaveTextContent(/mmol\/L/);
  });
});
