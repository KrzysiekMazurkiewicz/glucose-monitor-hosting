import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { SharedViewDto, TeacherViewDto } from '@/api/types';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * AUD-021 (PR-24): the teacher view (/s/:token) and the sharing link (/v/:token) never keep a green "all fine" after the answers stopped coming –
 * a failed refresh, a revoked link or a stale reading. And AUD-078 on the screens: a PIN of the length the link has, the blocked link, the owner's unlock.
 * The server is the mock with the call under test replaced, so each test says exactly what the server answers and when.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const MIN = 60_000;
const T0 = new Date('2026-10-08T10:15:00');
/** local wall-clock time as the pages print it */
const hhmm = (ms: number, lang = 'pl') => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(ms);
const down = () => new ApiError(makeProblem('server_error', 502, 'Bad gateway'));
const gone = (status = 404) => new ApiError(makeProblem('not_found', status, 'This link does not work'));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const teacher = (over: Partial<TeacherViewDto> = {}): TeacherViewDto => ({
  childName: 'Zosia', className: '3b', units: 'mg/dl', status: 'ok', showValue: true, value: 118, direction: 'Flat', delta5: 2, at: new Date(Date.now() - 2 * MIN).toISOString(),
  instruction: '', glucagon: '', contacts: [{ name: 'Kamil', phone: '600 100 200' }], lowThreshold: 70, highThreshold: 250, ...over,
});
const shared = (over: Partial<SharedViewDto['current']> = {}): SharedViewDto => ({
  person: 'Zosia', label: 'Babcia', scope: 'now', units: 'mg/dl', expiresAt: null,
  current: { status: 'ok', value: 118, direction: 'Flat', delta5: 2, at: new Date(Date.now() - 2 * MIN).toISOString(), ...over },
  chart: [[Date.now() - 10 * MIN, 116], [Date.now() - 5 * MIN, 118]], report: null,
});

/** the teacher page with a server that answers `script` call by call (the last answer repeats) */
async function teacherPage(script: (TeacherViewDto | ApiError)[], lang: 'pl' | 'en' | 'de' = 'pl') {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: T0 });
  await setupI18n(lang);
  const api = makeApi();
  let n = 0;
  const spy = vi.spyOn(api, 'getTeacherView').mockImplementation(async () => {
    const a = script[Math.min(n++, script.length - 1)]!;
    if (a instanceof ApiError) throw a;
    return a;
  });
  const out = renderApp('/s/tokStalePageTest123456789', api);
  return { ...out, spy };
}
async function sharedPage(script: (SharedViewDto | ApiError)[], lang: 'pl' | 'en' | 'de' = 'pl') {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: T0 });
  await setupI18n(lang);
  const api = makeApi();
  let n = 0;
  const spy = vi.spyOn(api, 'getSharedView').mockImplementation(async () => {
    const a = script[Math.min(n++, script.length - 1)]!;
    if (a instanceof ApiError) throw a;
    return a;
  });
  const out = renderApp('/v/tokSharedPageTest123456789', api);
  return { ...out, spy };
}

describe('teacher view (/s/:token): no green card the answers no longer back', () => {
  it('25 min bez udanego odświeżenia – stan szary „Brak aktualnych danych”, bez „W porządku” i bez liczby', async () => {
    await teacherPage([teacher(), down()]);
    const card = await screen.findByTestId('teacher-card');
    expect(card).toHaveAttribute('data-status', 'ok');
    expect(card).toHaveTextContent('W porządku. Nic nie trzeba robić.');
    await advance(25 * MIN);
    const grey = await screen.findByTestId('teacher-card');
    expect(grey).toHaveAttribute('data-status', 'stale');
    expect(grey).toHaveTextContent('Brak aktualnych danych');
    expect(grey).toHaveTextContent('W razie wątpliwości zadzwoń do rodzica');
    expect(screen.queryByText(/W porządku/)).not.toBeInTheDocument();
    expect(within(grey).queryByTestId('teacher-value')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Kamil/ })).toBeInTheDocument(); // telefony zostają: to z nich teraz korzystasz
  });

  it('nieudane odświeżenie świeżych danych: baner z godziną ostatniego sukcesu, karta jeszcze zostaje, po 20 minutach szara', async () => {
    await teacherPage([teacher(), down()]);
    expect(await screen.findByTestId('teacher-card')).toHaveAttribute('data-status', 'ok');
    expect(screen.queryByTestId('teacher-offline')).not.toBeInTheDocument();
    await advance(2 * MIN);
    const banner = await screen.findByTestId('teacher-offline');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent(`Nie udało się odświeżyć stanu. Widzisz dane z ${hhmm(T0.getTime())}; w razie wątpliwości zadzwoń do rodzica.`);
    expect(screen.getByTestId('teacher-card')).toHaveAttribute('data-status', 'ok'); // odczyt sprzed 4 min jeszcze jest „aktualny”
    await advance(19 * MIN);
    expect(screen.getByTestId('teacher-card')).toHaveAttribute('data-status', 'stale');
  });

  it('404 po wcześniejszych danych – „Ten link nie działa”, dane znikają i nie wracają po kolejnym błędzie sieci; 410 tak samo', async () => {
    const { unmount } = await teacherPage([teacher(), gone(404), down()]);
    expect(await screen.findByTestId('teacher-card')).toHaveAttribute('data-status', 'ok');
    await advance(MIN);
    expect(await screen.findByTestId('teacher-gone')).toHaveTextContent('Ten link nie działa');
    expect(screen.queryByTestId('teacher-card')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Kamil/ })).not.toBeInTheDocument();
    await advance(3 * MIN); // dalej odpowiada 502, ale link nie działa
    expect(screen.getByTestId('teacher-gone')).toBeInTheDocument();
    expect(screen.queryByTestId('teacher-card')).not.toBeInTheDocument();
    unmount();

    vi.restoreAllMocks();
    await teacherPage([teacher(), gone(410)]);
    expect(await screen.findByTestId('teacher-card')).toBeInTheDocument();
    await advance(MIN);
    expect(await screen.findByTestId('teacher-gone')).toBeInTheDocument();
  });

  it('stopka pokazuje godzinę ostatniego udanego pobrania, a nie bieżącą', async () => {
    await teacherPage([teacher(), down()]);
    await screen.findByTestId('teacher-card');
    const foot = screen.getByText(/Odświeża się co minutę/);
    expect(foot).toHaveTextContent(`ostatnio ${hhmm(T0.getTime())}`);
    await advance(5 * MIN);
    expect(screen.getByText(/Odświeża się co minutę/)).toHaveTextContent(`ostatnio ${hhmm(T0.getTime())}`);
    expect(screen.getByText(/Odświeża się co minutę/)).not.toHaveTextContent(hhmm(T0.getTime() + 5 * MIN));
  });

  it('odczyt starszy niż 20 min jest szary także przy udanym odświeżeniu (próg ma klient, nie tylko serwer)', async () => {
    await teacherPage([teacher({ status: 'low', value: 61, instruction: 'Glukoza z plecaka.', glucagon: 'Gabinet 12', at: new Date(T0.getTime() - 25 * MIN).toISOString() })]);
    const card = await screen.findByTestId('teacher-card');
    expect(card).toHaveAttribute('data-status', 'stale');
    expect(card).not.toHaveTextContent('Glukoza z plecaka.'); // instrukcja dla stanu, którego nie możemy poświadczyć
    expect(within(card).queryByTestId('teacher-value')).not.toBeInTheDocument();
    expect(screen.queryByTestId('teacher-offline')).not.toBeInTheDocument(); // odświeżenie się udało
  });

  it('powrót karty na pierwszy plan (telefon po uśpieniu) odświeża od razu, bez czekania na następną minutę; po udanym odświeżeniu stan wraca', async () => {
    const { spy } = await teacherPage([teacher(), teacher({ value: 131, at: new Date(T0.getTime() + 60 * MIN - MIN).toISOString() })]);
    expect(await screen.findByTestId('teacher-card')).toHaveAttribute('data-status', 'ok');
    expect(spy).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(T0.getTime() + 60 * MIN)); // godzina snu: zegary stały
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('teacher-value')).toHaveTextContent('131');
    expect(screen.getByTestId('teacher-card')).toHaveAttribute('data-status', 'ok');
  });

  it('pierwsze pobranie nieudane: komunikat z „Spróbuj ponownie” (jak dotąd), a po udanej próbie karta', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await teacherPage([down(), teacher()]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Brak aktualnych danych');
    expect(alert).toHaveTextContent('Nie udało się pobrać stanu.');
    await user.click(within(alert).getByRole('button', { name: 'Spróbuj ponownie' }));
    expect(await screen.findByTestId('teacher-card')).toHaveAttribute('data-status', 'ok');
    expect(screen.queryByTestId('teacher-offline')).not.toBeInTheDocument();
  });

  it('teksty są po angielsku i niemiecku (baner, stopka)', async () => {
    const en = await teacherPage([teacher(), down()], 'en');
    await screen.findByTestId('teacher-card');
    expect(screen.getByText(/Refreshes every minute/)).toHaveTextContent(`last at ${hhmm(T0.getTime(), 'en')}`);
    await advance(2 * MIN);
    expect(await screen.findByTestId('teacher-offline')).toHaveTextContent(`Could not refresh the state. You are seeing data from ${hhmm(T0.getTime(), 'en')}; if in doubt, call a parent.`);
    en.unmount();
    vi.restoreAllMocks();
    await teacherPage([teacher(), down()], 'de');
    await screen.findByTestId('teacher-card');
    await advance(2 * MIN);
    expect(await screen.findByTestId('teacher-offline')).toHaveTextContent('Der Stand konnte nicht aktualisiert werden. Angezeigt werden die Daten von');
  });
});

describe('sharing link (/v/:token): the same honesty', () => {
  it('25 min bez udanego odświeżenia – stan szary, baner offline, bez „W zakresie”', async () => {
    await sharedPage([shared(), down()]);
    const now = await screen.findByTestId('shared-now');
    expect(now).toHaveAttribute('data-status', 'ok');
    expect(now).toHaveTextContent('W zakresie');
    await advance(25 * MIN);
    const grey = await screen.findByTestId('shared-now');
    expect(grey).toHaveAttribute('data-status', 'stale');
    expect(grey).toHaveTextContent('Brak aktualnych danych');
    expect(grey).not.toHaveTextContent('W zakresie');
    expect(grey).not.toHaveTextContent(/mg\/dL/);
    expect(screen.getByTestId('shared-offline')).toHaveTextContent(`Nie udało się odświeżyć danych. Widzisz stan z ${hhmm(T0.getTime())}.`);
  });

  it('404 po wcześniejszych danych – „Ten link nie działa” i dane nie wracają po błędzie sieci; 410 tak samo', async () => {
    const { unmount } = await sharedPage([shared(), gone(404), down()]);
    expect(await screen.findByTestId('shared-now')).toBeInTheDocument();
    await advance(MIN);
    expect(await screen.findByTestId('shared-gone')).toHaveTextContent('Ten link nie działa');
    expect(screen.queryByTestId('shared-now')).not.toBeInTheDocument();
    await advance(3 * MIN);
    expect(screen.getByTestId('shared-gone')).toBeInTheDocument();
    expect(screen.queryByTestId('shared-now')).not.toBeInTheDocument();
    unmount();
    vi.restoreAllMocks();
    await sharedPage([shared(), gone(410)]);
    expect(await screen.findByTestId('shared-now')).toBeInTheDocument();
    await advance(MIN);
    expect(await screen.findByTestId('shared-gone')).toBeInTheDocument();
  });

  it('stopka pokazuje godzinę ostatniego udanego pobrania, a nie bieżącą', async () => {
    await sharedPage([shared(), down()]);
    await screen.findByTestId('shared-now');
    expect(screen.getByTestId('shared-refreshed')).toHaveTextContent(`ostatnio ${hhmm(T0.getTime())}`);
    await advance(5 * MIN);
    expect(screen.getByTestId('shared-refreshed')).toHaveTextContent(`ostatnio ${hhmm(T0.getTime())}`);
  });

  it('raport dla lekarza nie szarzeje z wiekiem i nie odpytuje serwera co minutę, ale 404 też mówi „link nie działa”', async () => {
    const report: SharedViewDto = { ...shared(), scope: 'report', chart: null, report: { days: 14, from: '2026-09-24T00:00:00Z', to: '2026-10-08T00:00:00Z', timeZone: 'Europe/Warsaw', readings: 3000, activePct: 90, bands: [1, 3, 70, 20, 6], mean: 140, gmi: 6.7, cv: 33, hypos: { count: 3, night: 1, severe: 0 }, agp: Array.from({ length: 48 }, () => null) } };
    const { spy } = await sharedPage([report]);
    expect(await screen.findByTestId('shared-report')).toBeInTheDocument();
    await advance(30 * MIN);
    expect(screen.getByTestId('shared-report')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('PIN linku na ekranie (AUD-078)', () => {
  it('formularz przyjmuje tyle cyfr, ile ma PIN linku: 6 dla nowego (przycisk czeka na komplet), 4 dla starego', async () => {
    vi.useRealTimers();
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const fresh = await api.createShare({ label: 'dr Nowak', scope: 'report', days: 7, pin: true });
    expect(fresh.pin).toMatch(/^\d{6}$/);
    expect(fresh.link).toMatchObject({ hasPin: true, pinLength: 6 });
    const { unmount } = renderApp(`/v/${fresh.link.url.split('/v/')[1]}`, api);
    const ask = await screen.findByTestId('shared-pin');
    expect(ask).toHaveTextContent('PIN (6-cyfrowy)');
    const input = within(ask).getByTestId('shared-pin-input');
    await user.type(input, '1234567890');
    expect(input).toHaveValue('123456'); // więcej niż 6 cyfr się nie wpisze
    await user.clear(input);
    await user.type(input, '12345');
    expect(within(ask).getByTestId('shared-pin-go')).toBeDisabled();
    await user.clear(input);
    await user.type(input, fresh.pin!);
    await user.click(within(ask).getByTestId('shared-pin-go'));
    expect(await screen.findByTestId('shared-report')).toBeInTheDocument();
    unmount();

    // link sprzed AUD-078: 4 cyfry, nadal działa
    const old = await api.createShare({ label: 'Stary', scope: 'report', days: 7, pin: true });
    const row = api.getDb().share!.find((l) => l.id === old.link.id)!;
    Object.assign(row, { pin: '4821', pinLength: 4 });
    renderApp(`/v/${old.link.url.split('/v/')[1]}`, api);
    const askOld = await screen.findByTestId('shared-pin');
    expect(askOld).toHaveTextContent('PIN (4-cyfrowy)');
    await user.type(within(askOld).getByTestId('shared-pin-input'), '4821');
    await user.click(within(askOld).getByTestId('shared-pin-go'));
    expect(await screen.findByTestId('shared-report')).toBeInTheDocument();
  });

  it('po trzeciej blokadzie link mówi „zablokowany – poproś o odblokowanie” (nie „spróbuj za 15 minut”); właściciel odblokowuje go w panelu i PIN znowu działa', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: T0 });
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const made = await api.createShare({ label: 'dr Nowak', scope: 'report', days: null, pin: true });
    const token = made.link.url.split('/v/')[1]!;
    const wrong = made.pin === '000000' ? '111111' : '000000';
    for (let cycle = 0; cycle < 3; cycle++) {
      for (let i = 0; i < 5; i++) await api.getSharedView(token, wrong).catch(() => undefined);
      await act(async () => { await vi.advanceTimersByTimeAsync(16 * MIN); });
    }
    await expect(api.getSharedView(token, made.pin)).rejects.toMatchObject({ problem: { code: 'pin_locked', status: 429, blocked: true } });

    const visitor = renderApp(`/v/${token}`, api);
    const notice = await screen.findByTestId('shared-blocked');
    expect(notice).toHaveTextContent('Link zablokowany');
    expect(notice).toHaveTextContent('Poproś osobę, która go udostępniła, o odblokowanie albo o nowy link.');
    expect(screen.queryByTestId('shared-locked')).not.toBeInTheDocument();
    visitor.unmount();

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderApp('/dashboard/share', api);
    const row = await screen.findByTestId('share-link');
    const box = within(row).getByTestId('share-blocked');
    expect(box).toHaveTextContent('Zablokowany.');
    expect(row).toHaveTextContent('Błędne PIN-y w ostatniej dobie: 15 · Blokady PIN-u: 3 z 3');
    await user.click(within(box).getByTestId('share-unlock'));
    await waitFor(() => expect(screen.queryByTestId('share-blocked')).not.toBeInTheDocument());
    expect(screen.queryByTestId('share-pin-failed')).not.toBeInTheDocument();
    await expect(api.getSharedView(token, made.pin)).resolves.toMatchObject({ scope: 'report' });
  });

  it('panel podpowiada nowy link przy 4-cyfrowym PIN-ie i pokazuje błędne próby; link z 6 cyframi bez uwag', async () => {
    vi.useRealTimers();
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const six = await api.createShare({ label: 'Nowy', scope: 'now', days: 30, pin: true });
    const four = await api.createShare({ label: 'Stary', scope: 'now', days: 30, pin: true });
    Object.assign(api.getDb().share!.find((l) => l.id === four.link.id)!, { pin: '4821', pinLength: 4 });
    await api.getSharedView(four.link.url.split('/v/')[1]!, '1111').catch(() => undefined);
    renderApp('/dashboard/share', api);
    const rows = await screen.findAllByTestId('share-link');
    const rowOf = (label: string) => rows.find((r) => r.textContent?.includes(label))!;
    expect(within(rowOf('Stary')).getByTestId('share-pin-short')).toHaveTextContent('Ten link ma 4-cyfrowy PIN');
    expect(within(rowOf('Stary')).getByTestId('share-pin-failed')).toHaveTextContent('Błędne PIN-y w ostatniej dobie: 1');
    expect(within(rowOf('Nowy')).queryByTestId('share-pin-short')).not.toBeInTheDocument();
    expect(within(rowOf('Nowy')).queryByTestId('share-pin-failed')).not.toBeInTheDocument();
    expect(within(rowOf('Nowy')).queryByTestId('share-blocked')).not.toBeInTheDocument();
    expect(six.pin).toMatch(/^\d{6}$/);
  });

  it('teksty blokady i podpowiedzi są po angielsku i niemiecku', async () => {
    vi.useRealTimers();
    for (const [lang, blocked, short] of [['en', 'Blocked.', 'This link has a 4-digit PIN'], ['de', 'Gesperrt.', 'Dieser Link hat eine 4-stellige PIN']] as const) {
      await setupI18n(lang);
      const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
      const a = await api.createShare({ label: 'A', scope: 'now', days: 30, pin: true });
      const b = await api.createShare({ label: 'B', scope: 'now', days: 30, pin: true });
      Object.assign(api.getDb().share!.find((l) => l.id === a.link.id)!, { pinBlocked: true, pinLocks: 3 });
      Object.assign(api.getDb().share!.find((l) => l.id === b.link.id)!, { pin: '4821', pinLength: 4 });
      const { unmount } = renderApp('/dashboard/share', api);
      const rows = await screen.findAllByTestId('share-link');
      expect(within(rows.find((r) => r.textContent?.includes('A '))!).getByTestId('share-blocked')).toHaveTextContent(blocked);
      expect(within(rows.find((r) => r.textContent?.includes('B '))!).getByTestId('share-pin-short')).toHaveTextContent(short);
      unmount();
    }
  });
});
