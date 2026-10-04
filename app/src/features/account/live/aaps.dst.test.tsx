import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockNextWindowStart } from '@/api/mock/aaps';
import { seedCustomer } from '@/api/mock/seed';
import type { AapsBuildWindowDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/*
 * Build window on the day the clocks go back (Europe/Warsaw, Sun 2026-10-25: 03:00 CEST → 02:00 CET, so 02:00 happens twice).
 * The UI shows what the backend sends in `next_window_start` and formats it in the WINDOW's zone – never in the browser's or in UTC.
 * Backend defect D-13: it sent the second 02:00 (01:00 UTC) where the first (00:00 UTC) was meant – on the clock both read "02:00".
 */

const WARSAW: AapsBuildWindowDto = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };
const SAT_EVENING = Date.parse('2026-10-24T20:00:00Z'); // 22:00 in Warsaw (CEST), the evening before the change

async function queued(window: AapsBuildWindowDto, nextWindowStart: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: SAT_EVENING });
  const api = makeApi((db) => {
    seedCustomer(db, { menu: 'all' });
    db.aapsWindow = window;
  });
  api.aapsDemo((await api.getMe()).subscription!.id, 'queue');
  const real = api.getAapsBuilder.bind(api);
  vi.spyOn(api, 'getAapsBuilder').mockImplementation(async (o) => ({ ...(await real(o)), inWindow: false, next_window_start: nextWindowStart }));
  return api;
}

describe('build window on the autumn clock change (2026-10-25, Europe/Warsaw)', () => {
  it('mock: the evening before, the next 02:00 is the FIRST one: 02:00+02:00 = 00:00 UTC', () => {
    const next = mockNextWindowStart(WARSAW, SAT_EVENING);
    expect(next).toBe('2026-10-25T02:00:00+02:00');
    expect(Date.parse(next!)).toBe(Date.parse('2026-10-25T00:00:00Z'));
  });

  it('mock: after the change the next start is Monday 02:00+01:00 (01:00 UTC), not a repeat of Sunday', () => {
    const afterOpening = Date.parse('2026-10-25T00:30:00Z');
    expect(mockNextWindowStart({ ...WARSAW, days: [1] }, afterOpening)).toBe('2026-10-26T02:00:00+01:00');
  });

  it.each([
    ['the first 02:00 (CEST, +02:00)', '2026-10-25T02:00:00+02:00'],
    ['the same instant written in UTC', '2026-10-25T00:00:00Z'],
    ['the second 02:00 (CET, 01:00 UTC) – the defect D-13', '2026-10-25T01:00:00Z'],
  ])('queue: "Start o 02:00" in the window zone for %s', async (_label, next) => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', await queued(WARSAW, next));
    await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent('Start o 02:00'));
    expect(screen.getByTestId('aaps-queue-window')).toHaveTextContent('02:00–05:00 (Europe/Warsaw)');
    expect(screen.getByTestId('aaps-queue-window')).toHaveTextContent(/niedziela|25/);
  });

  it('queue: a window in UTC shows the UTC clock (00:00), not Warsaw time', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', await queued({ ...WARSAW, start: '00:00', end: '03:00', timezone: 'UTC' }, '2026-10-25T00:00:00Z'));
    await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent('Start o 00:00'));
  });

  it('queue: a 03:00 window on that day starts at 03:00 CET (02:00 UTC)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/aaps', await queued({ ...WARSAW, start: '03:00', end: '06:00' }, '2026-10-25T03:00:00+01:00'));
    await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent('Starts at 03:00'));
  });
});
