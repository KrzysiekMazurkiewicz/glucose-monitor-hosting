import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AAPS_VERSIONS } from '@/api/mock/aaps';
import { ApiError, makeProblem } from '@/api/problem';
import { seedCustomer } from '@/api/mock/seed';
import type { AapsBuildDto, AapsStateDto, AapsVersionDto, AapsVersionsDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { derivedView } from './AapsPage';
import { formatWarsawClock, screenForBuildStatus, waitingStatusLines, type WaitingCopy } from './aapsAvailability';
import { aapsText } from './aapsText';

afterEach(() => vi.restoreAllMocks());

const subOf = async (api: ReturnType<typeof makeApi>) => (await api.getMe()).subscription!.id;

const WINTER = '2026-01-15T22:45:00.000Z';
const SUMMER = '2026-07-15T12:05:00.000Z';

function listed(rows: AapsVersionDto[]): AapsVersionsDto {
  return { fetchedAt: '2026-11-01T06:00:00.000Z', versions: rows };
}

const line = (version: string, channel: AapsVersionDto['channel'], extra: Partial<AapsVersionDto> = {}): AapsVersionDto => ({
  version,
  channel,
  releasedAt: '2026-11-01T00:00:00.000Z',
  note: version,
  minAndroid: 12,
  ...extra,
});

async function openWizard(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByTestId('aaps-start'));
  return screen.findByTestId('aaps-wizard');
}

async function toSummary(user: ReturnType<typeof userEvent.setup>, wiz: HTMLElement) {
  await user.click(within(wiz).getByTestId('aaps-next'));
  await user.click(within(wiz).getByTestId('aaps-next'));
  for (const i of [0, 1, 2]) await user.click(within(wiz).getByTestId(`aaps-consent-${i}`));
  await user.click(within(wiz).getByTestId('aaps-next'));
  await within(wiz).findByTestId('aaps-summary');
}

function waitCopy(lang: 'pl' | 'en' | 'de'): WaitingCopy {
  const T = aapsText(lang);
  return { lead: T.waitLead, reasonLine: T.waitReasonLine, next: T.waitNext, attempt: T.waitAttempt, reason: T.waitReason };
}

describe('formatWarsawClock', () => {
  it('formats a fixed UTC instant in Europe/Warsaw, winter and summer, independent of the machine zone', () => {
    expect(formatWarsawClock(WINTER, 'pl')).toBe('23:45');
    expect(formatWarsawClock(SUMMER, 'pl')).toBe('14:05');
    expect(formatWarsawClock('not-a-date', 'pl')).toBeNull();
  });

  it('builds a headline, a reason line, and a next-attempt line; drops the clock or the attempt when they are empty', () => {
    const pl = waitCopy('pl');
    expect(waitingStatusLines({ nextAttemptAt: WINTER, attemptCount: 2, waitReason: 'insufficient_memory' }, pl, 'pl')).toEqual({
      lead: 'Czeka na wolne zasoby serwera',
      reason: 'Powód: za mało wolnej pamięci na serwerze.',
      next: 'Następna próba o 23:45 (próba 2).',
    });
    expect(waitingStatusLines({ nextAttemptAt: WINTER, attemptCount: 0, waitReason: 'insufficient_memory' }, pl, 'pl').next).toBe('Następna próba o 23:45.');
    expect(waitingStatusLines({ nextAttemptAt: null, attemptCount: 4, waitReason: 'outside_build_window' }, pl, 'pl')).toEqual({
      lead: 'Czeka na wolne zasoby serwera',
      reason: 'Powód: poza oknem budowania.',
      next: '(próba 4).',
    });
    expect(waitingStatusLines({ nextAttemptAt: null, attemptCount: 0, waitReason: 'outside_build_window' }, pl, 'pl').next).toBeNull();
    expect(waitingStatusLines({ nextAttemptAt: null, attemptCount: 0, waitReason: null }, pl, 'pl')).toEqual({
      lead: 'Czeka na wolne zasoby serwera',
      reason: null,
      next: null,
    });

    const en = waitCopy('en');
    expect(waitingStatusLines({ nextAttemptAt: WINTER, attemptCount: 2, waitReason: 'insufficient_memory' }, en, 'en')).toEqual({
      lead: 'Waiting for free server resources',
      reason: 'Reason: not enough free memory on the server.',
      next: 'Next attempt at 23:45 (attempt 2).',
    });
    const de = waitCopy('de');
    expect(waitingStatusLines({ nextAttemptAt: WINTER, attemptCount: 2, waitReason: 'outside_build_window' }, de, 'de')).toEqual({
      lead: 'Wartet auf freie Serverressourcen',
      reason: 'Grund: außerhalb des Build-Fensters.',
      next: 'Nächster Versuch um 23:45 (Versuch 2).',
    });
  });
});

describe('AAPS wizard – builder image', () => {
  it('hides a version with builderAvailable false and keeps one whose flag is missing (newest available stable)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api, 'getAapsVersions').mockResolvedValue(listed([
      line('4.0.0', 'stable', { builderAvailable: false, unavailableReason: 'no_builder_image' }),
      ...AAPS_VERSIONS,
    ]));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    expect(within(wiz).queryByRole('radio', { name: /4\.0\.0/ })).not.toBeInTheDocument();
    expect(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ })).toBeChecked();
  });

  it('shows that version again, and selects it, when the server sets builderAvailable true', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api, 'getAapsVersions').mockResolvedValue(listed([
      line('4.0.0', 'stable', { builderAvailable: true, unavailableReason: null }),
      ...AAPS_VERSIONS.map((v) => (v.version === '3.4.2.6' ? { ...v, channel: 'old' as const } : v)),
    ]));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    expect(within(wiz).getByRole('radio', { name: /4\.0\.0/ })).toBeChecked();
    expect(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ })).toBeInTheDocument();
  });

  it('shows an empty state and no submit when every version lacks a builder image', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api, 'getAapsVersions').mockResolvedValue(listed(
      AAPS_VERSIONS.map((v) => ({ ...v, builderAvailable: false, unavailableReason: 'no_builder_image' as const })),
    ));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    const empty = within(wiz).getByTestId('aaps-no-builder');
    expect(empty).toHaveTextContent('Budowanie chwilowo niedostępne');
    expect(empty).toHaveTextContent('nie ma teraz obrazu budującego');
    expect(within(wiz).queryByTestId('aaps-next')).not.toBeInTheDocument();
    expect(within(wiz).queryByRole('radio', { name: /3\.4\.2\.6/ })).not.toBeInTheDocument();
    expect(within(wiz).getByRole('button', { name: 'Anuluj' })).toBeEnabled();
  });
});

describe('AAPS – waiting_resources', () => {
  async function withWait(patch: Partial<AapsBuildDto>) {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    api.aapsDemo(await subOf(api), 'queue');
    const real = api.getAaps.bind(api);
    vi.spyOn(api, 'getAaps').mockImplementation(async (id, o) => {
      const st = await real(id, o);
      if (!st.active) return st;
      return { ...st, active: { ...st.active, status: 'waiting_resources', ...patch } };
    });
    return api;
  }

  it('shows the Warsaw time, the attempt and the memory reason in one polite status', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', await withWait({
      waitReason: 'insufficient_memory',
      nextAttemptAt: WINTER,
      attemptCount: 2,
    }));
    const status = await screen.findByTestId('aaps-waiting-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(within(status).getByTestId('aaps-waiting-lead')).toHaveTextContent('Czeka na wolne zasoby serwera');
    expect(within(status).getByTestId('aaps-waiting-reason')).toHaveTextContent('Powód: za mało wolnej pamięci na serwerze.');
    expect(within(status).getByTestId('aaps-waiting-next')).toHaveTextContent('Następna próba o 23:45 (próba 2).');
    expect(status).not.toHaveTextContent('22:45');
    expect(screen.queryByTestId('aaps-building')).not.toBeInTheDocument();
    expect(screen.getByTestId('aaps-waiting')).toBeInTheDocument();
  });

  it('does not rewrite the status when a later poll returns the same wait', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', await withWait({
      waitReason: 'insufficient_memory',
      nextAttemptAt: WINTER,
      attemptCount: 2,
    }));
    const status = await screen.findByTestId('aaps-waiting-status');
    const before = status.textContent;
    let mutations = 0;
    const obs = new MutationObserver(() => { mutations += 1; });
    obs.observe(status, { subtree: true, characterData: true, childList: true });
    await new Promise((r) => setTimeout(r, 3400));
    obs.disconnect();
    expect(status.textContent).toBe(before);
    expect(mutations).toBe(0);
  });

  it('omits the clock when nextAttemptAt is null and names the build window', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', await withWait({
      waitReason: 'outside_build_window',
      nextAttemptAt: null,
      attemptCount: 4,
    }));
    const status = await screen.findByTestId('aaps-waiting-status');
    expect(within(status).getByTestId('aaps-waiting-lead')).toHaveTextContent('Czeka na wolne zasoby serwera');
    expect(within(status).getByTestId('aaps-waiting-reason')).toHaveTextContent('Powód: poza oknem budowania.');
    expect(within(status).getByTestId('aaps-waiting-next')).toHaveTextContent('(próba 4).');
    expect(status).not.toHaveTextContent('Następna próba');
    expect(status.textContent ?? '').not.toMatch(/\d{2}:\d{2}/);
  });
});

describe('AAPS wizard – 409 version unavailable', () => {
  it('shows the problem detail, moves focus to it, and leaves the form usable', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const detail = 'Dla wersji AAPS 4.0.0 nie ma obrazu buildera. Zlecenie nie zostało dodane do kolejki.';
    vi.spyOn(api, 'createAapsBuild').mockRejectedValueOnce(new ApiError({
      type: 'https://glucarehub.com/problems/aaps-version-unavailable',
      title: 'Conflict',
      status: 409,
      detail,
    }));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    await toSummary(user, wiz);
    await user.click(within(wiz).getByTestId('aaps-next'));
    const alert = await screen.findByTestId('aaps-version-unavailable');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(detail);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(within(wiz).getByTestId('aaps-next')).toBeEnabled();
    expect(within(wiz).getByTestId('aaps-summary')).toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
  });

  it('keeps the translated problem alert for a different 409', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api, 'createAapsBuild').mockRejectedValueOnce(new ApiError(makeProblem('aaps_limit_reached', 409, 'limit', {
      detail: 'RAW-DETAIL-SHOULD-NOT-SHOW',
      limit: 3,
      resetsAt: '2026-01-16T23:00:00.000Z',
    })));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    await toSummary(user, wiz);
    await user.click(within(wiz).getByTestId('aaps-next'));
    expect(await screen.findByTestId('problem-alert')).toBeInTheDocument();
    expect(screen.queryByText('RAW-DETAIL-SHOULD-NOT-SHOW')).not.toBeInTheDocument();
    expect(screen.queryByTestId('aaps-version-unavailable')).not.toBeInTheDocument();
    expect(within(wiz).getByTestId('aaps-next')).toBeEnabled();
  });
});

describe('history label for waiting_resources', () => {
  it('uses the translated status in PL, EN and DE, not the building label', async () => {
    const label = { pl: 'Czeka na zasoby', en: 'Waiting for resources', de: 'Wartet auf Ressourcen' } as const;
    for (const lang of ['pl', 'en', 'de'] as const) {
      await setupI18n(lang);
      const user = userEvent.setup();
      const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
      const sub = await subOf(api);
      const rows = await api.listAapsBuilds(sub);
      vi.spyOn(api, 'listAapsBuilds').mockResolvedValue(rows.map((b, i) => (i === 0 ? { ...b, status: 'waiting_resources' } : b)));
      const view = renderApp('/dashboard/aaps', api);
      await user.click(await screen.findByRole('button', { name: aapsText(lang).history }));
      const row = (await screen.findAllByTestId('aaps-history-row'))[0]!;
      expect(row).toHaveTextContent(label[lang]);
      expect(row).not.toHaveTextContent(aapsText(lang).status.building);
      view.unmount();
    }
  });
});

describe('screenForBuildStatus', () => {
  it('does not send waiting_resources to the building screen', () => {
    expect(screenForBuildStatus('waiting_resources')).toBe('waiting');
    expect(screenForBuildStatus('queued')).toBe('queue');
    expect(screenForBuildStatus('building')).toBe('building');
    expect(screenForBuildStatus('done')).toBe('done');
    expect(screenForBuildStatus('error')).toBe('error');
    expect(screenForBuildStatus('canceled')).toBe('overview');
  });
});

describe('derivedView waiting_resources', () => {
  it('sends an active waiting build to the waiting screen and leaves a queued build on the queue', () => {
    const base = { eligible: true, active: null, last: null, lastDone: null, installed: null } as unknown as AapsStateDto;
    const now = Date.now();
    expect(derivedView({ ...base, active: { status: 'waiting_resources' } as AapsBuildDto }, now)).toBe('waiting');
    expect(derivedView({ ...base, active: { status: 'queued' } as AapsBuildDto }, now)).toBe('queue');
    expect(derivedView({ ...base, active: { status: 'building' } as AapsBuildDto }, now)).toBe('building');
  });
});
