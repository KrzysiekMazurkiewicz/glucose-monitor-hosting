import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODE_LIMITS } from '@/api/mock/modes';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import type { ModeInput } from '@/api/types';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { fmtUntil } from './modesModel';
import { modesText } from './modesText';

/* Opieka › Tryby: presets and own modes, thresholds with hints, switching on for a time, the banner on Today, the server rules in the mock */

afterEach(() => {
  vi.useRealTimers();
});

const mode = (name: string, o: Partial<ModeInput> = {}): ModeInput => ({ name, kind: 'activity', lowThreshold: null, highThreshold: null, snoozeMin: null, ...o });

async function setup(lang: 'pl' | 'en' | 'de' = 'pl') {
  await setupI18n(lang);
  const api = makeApi((db) => seedCustomer(db));
  const sub = api.getDb().subscription!.id;
  return { api, sub, user: userEvent.setup() };
}

const idOf = (dto: { modes: { id: string; name: string }[] }, name: string) => dto.modes.find((m) => m.name === name)!.id;
const problemOf = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as ApiError | null)?.problem;

describe('Modes screen (/dashboard/modes)', () => {
  it('is a real screen (no "soon" in the menu) with the safety note, an empty list and the three presets', async () => {
    await setup('pl');
    renderApp('/dashboard/modes', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('modes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tryby');
    expect(screen.getByTestId('medical-notice')).toHaveTextContent('To nie wyrób medyczny.');
    const safety = screen.getByTestId('modes-safety');
    expect(safety).toHaveTextContent('Zmienia tylko próg „Niski cukier”, próg „Wysoki cukier” i drzemkę tych dwóch alarmów.');
    expect(safety).toHaveTextContent('Nigdy go nie obniży.');
    expect(safety).toHaveTextContent('Nie dotyka alarmów „Bardzo niski cukier” i „Brak danych” i niczego nie wyłącza.');
    expect(safety).toHaveTextContent('Kończy się sam o ustawionej porze (najpóźniej po 7 dniach), także gdy aplikacja jest zamknięta.');
    expect(await screen.findByTestId('modes-list-empty')).toHaveTextContent('Nie masz jeszcze trybów');
    expect(screen.getByTestId('modes-history-empty')).toBeInTheDocument();
    for (const k of ['sport', 'illness', 'night']) expect(screen.getByTestId(`mode-preset-${k}`)).toBeEnabled();
    expect(screen.queryByTestId('mode-active')).not.toBeInTheDocument();
    const link = within(screen.getByTestId('account-nav')).getByRole('link', { name: /^Tryby/ });
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).not.toHaveAttribute('data-soon');
    expect(link).not.toHaveTextContent(/Wkrótce/);
  });

  it('a preset opens the form filled in and saving creates the mode with exactly those values', async () => {
    const { api, sub, user } = await setup('pl');
    const create = vi.spyOn(api, 'createMode');
    renderApp('/dashboard/modes', api);
    await user.click(await screen.findByTestId('mode-preset-sport'));
    const form = await screen.findByTestId('mode-form');
    expect(within(form).getByTestId('mode-name')).toHaveValue('Sport');
    expect(within(form).getByTestId('mode-kind')).toHaveValue('activity');
    expect(within(form).getByTestId('mode-low')).toHaveValue('90');
    expect(within(form).getByTestId('mode-high')).toHaveValue('');
    expect(within(form).getByTestId('mode-snooze')).toHaveValue('');
    expect(within(form).getByTestId('mode-low-note')).toHaveTextContent('Alarm „Niski cukier” odezwie się wcześniej: od 90 mg/dL zamiast 70 mg/dL.');
    await user.click(within(form).getByTestId('mode-form-save'));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'Sport', kind: 'activity', lowThreshold: 90, highThreshold: null, snoozeMin: null }, sub));
    const row = await screen.findByTestId('mode-row-Sport');
    expect(row).toHaveTextContent('Aktywność');
    expect(row).toHaveTextContent('niski od 90 mg/dL');
    expect(screen.queryByTestId('mode-form')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-preset-sport')).toBeDisabled();
    expect(screen.getByTestId('mode-preset-sport')).toHaveTextContent('Już dodany');
    expect(screen.getByTestId('mode-preset-illness')).toBeEnabled();
  });

  it('the illness preset is the more sensitive one of the mock-up (low 80, high 200) and says so', async () => {
    const { user } = await setup('pl');
    renderApp('/dashboard/modes', makeApi((db) => seedCustomer(db)));
    await user.click(await screen.findByTestId('mode-preset-illness'));
    const form = await screen.findByTestId('mode-form');
    expect(within(form).getByTestId('mode-low')).toHaveValue('80');
    expect(within(form).getByTestId('mode-high')).toHaveValue('200');
    const high = within(form).getByTestId('mode-high-note');
    expect(high).toHaveTextContent('Alarm „Wysoki cukier” odezwie się wcześniej: od 200 mg/dL zamiast 250 mg/dL.');
    expect(high).not.toHaveAttribute('role'); // earlier is not a warning
  });

  it('the form checks the name, warns when a mode would make the high alarm later and never promises a lower low threshold', async () => {
    const { api, sub, user } = await setup('pl');
    await api.createMode(mode('Sport'), sub);
    const create = vi.spyOn(api, 'createMode');
    renderApp('/dashboard/modes', api);
    await user.click(await screen.findByTestId('mode-add-custom'));
    const form = await screen.findByTestId('mode-form');
    const save = within(form).getByTestId('mode-form-save');
    expect(within(form).getByTestId('mode-bounds')).toHaveTextContent('niski cukier 60 mg/dL–120 mg/dL, wysoki cukier 140 mg/dL–350 mg/dL, drzemka 5–30 min');

    await user.click(save); // empty name
    expect(within(form).getByTestId('mode-name-error')).toHaveTextContent('Wpisz nazwę trybu.');
    await user.type(within(form).getByTestId('mode-name'), '<b>x</b>');
    await user.click(save);
    expect(within(form).getByTestId('mode-name-error')).toHaveTextContent('niedozwolone znaki');
    await user.clear(within(form).getByTestId('mode-name'));
    await user.type(within(form).getByTestId('mode-name'), 'sport'); // taken, whatever the case
    await user.click(save);
    expect(within(form).getByTestId('mode-name-error')).toHaveTextContent('Masz już tryb o takiej nazwie.');
    expect(create).not.toHaveBeenCalled();

    await user.selectOptions(within(form).getByTestId('mode-low'), '60'); // below the person's own 70
    expect(within(form).getByTestId('mode-low-note')).toHaveTextContent('Niżej niż Twoje 70 mg/dL: obowiązuje Twoje ustawienie, bo tryb nie obniża tego progu.');
    await user.selectOptions(within(form).getByTestId('mode-low'), '70');
    expect(within(form).queryByTestId('mode-low-note')).not.toBeInTheDocument();
    await user.selectOptions(within(form).getByTestId('mode-high'), '300');
    const warn = within(form).getByTestId('mode-high-note');
    expect(warn).toHaveTextContent('Uwaga: wyżej niż Twoje 250 mg/dL, więc alarm „Wysoki cukier” odezwie się później niż zwykle.');
    expect(warn).toHaveAttribute('role', 'note');
    expect(within(form).getByTestId('mode-snooze')).toHaveDisplayValue('Bez zmiany (15 min)');
  });

  it('the selects offer only values inside the server bounds', async () => {
    const { user } = await setup('pl');
    renderApp('/dashboard/modes', makeApi((db) => seedCustomer(db)));
    await user.click(await screen.findByTestId('mode-add-custom'));
    const form = await screen.findByTestId('mode-form');
    const values = (id: string) => within(within(form).getByTestId(id)).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(values('mode-low')).toEqual(['', ...Array.from({ length: 13 }, (_, i) => String(60 + i * 5))]);
    expect(values('mode-high')[1]).toBe('140');
    expect(values('mode-high').at(-1)).toBe('350');
    expect(values('mode-snooze')).toEqual(['', '5', '10', '15', '20', '25', '30']);
    expect(values('mode-kind')).toEqual(['day', 'illness', 'activity']);
  });

  it('a "low alarm switched off" in Notifications is said plainly: a mode will not switch it on', async () => {
    const { api, sub, user } = await setup('pl');
    await api.updateAlerts({ rules: [{ rule: 'low', enabled: false, telegram: true, email: false }, { rule: 'high', enabled: false, telegram: true, email: false }] }, sub);
    renderApp('/dashboard/modes', api);
    await user.click(await screen.findByTestId('mode-add-custom'));
    const form = await screen.findByTestId('mode-form');
    expect(within(form).getByTestId('mode-low-note')).toHaveTextContent('Alarm „Niski cukier” jest wyłączony w Powiadomieniach: tryb go nie włączy.');
    expect(within(form).getByTestId('mode-high-note')).toHaveTextContent('Alarm „Wysoki cukier” jest wyłączony w Powiadomieniach: tryb go nie włączy.');
  });

  it('switching on: a time to choose (default by kind), the effect and the end are shown first, and the call carries only the duration', async () => {
    const { api, sub, user } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90, snoozeMin: 10 }), sub);
    const activate = vi.spyOn(api, 'activateMode');
    renderApp('/dashboard/modes', api);
    const row = await screen.findByTestId('mode-row-Sport');
    await user.click(within(row).getByRole('button', { name: 'Włącz tryb Sport' }));
    const dlg = await screen.findByTestId('mode-activate-dialog');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Włączyć tryb „Sport”?');
    expect(within(dlg).getByTestId('mode-duration')).toHaveValue('120'); // an activity: 2 h
    expect(within(dlg).getByTestId('mode-activate-effect')).toHaveTextContent('Efekt: Niski cukier: od 90 mg/dL (zwykle 70 mg/dL); Wysoki cukier: bez zmiany (250 mg/dL); drzemka 10 min.');
    expect(within(dlg).getByTestId('mode-activate-end')).toHaveTextContent(/^Koniec: .+ \(czas osoby: Europe\/Warsaw\)$/);
    expect(within(dlg).queryByTestId('mode-activate-warn')).not.toBeInTheDocument();
    await user.selectOptions(within(dlg).getByTestId('mode-duration'), '240');
    await user.click(within(dlg).getByTestId('mode-activate-go'));
    await waitFor(() => expect(activate).toHaveBeenCalledWith(idOf(made, 'Sport'), { durationMin: 240 }, sub));
    const active = await screen.findByTestId('mode-active');
    expect(active).toHaveTextContent('Teraz działa');
    expect(active).toHaveTextContent('Sport');
    expect(within(active).getByTestId('mode-active-until')).toHaveTextContent(/^Aktywność · do /);
    const eff = within(active).getByTestId('mode-active-effective');
    expect(eff).toHaveTextContent('Niski cukier: od 90 mg/dL (zwykle 70 mg/dL)');
    expect(eff).toHaveTextContent('Wysoki cukier: bez zmiany (250 mg/dL)');
    expect(eff).toHaveTextContent('Drzemka niskiego i wysokiego: 10 min');
    expect(eff).toHaveTextContent('Bardzo niski cukier i brak danych: bez zmian.');
    expect(screen.getByTestId('mode-row-Sport')).toHaveTextContent('Działa');
    expect(screen.queryByTestId('mode-dialog')).not.toBeInTheDocument();
  });

  it('without a chosen end the server gives at most 7 days and the screen says so; a mode that makes the high alarm later warns before and after', async () => {
    const { api, sub, user } = await setup('pl');
    await api.createMode(mode('Wyjazd', { kind: 'day', highThreshold: 300 }), sub);
    const activate = vi.spyOn(api, 'activateMode');
    renderApp('/dashboard/modes', api);
    await user.click(within(await screen.findByTestId('mode-row-Wyjazd')).getByTestId('mode-activate'));
    const dlg = await screen.findByTestId('mode-activate-dialog');
    expect(within(dlg).getByTestId('mode-duration')).toHaveValue('480'); // a plain day: 8 h
    expect(within(dlg).getByTestId('mode-activate-warn')).toHaveTextContent('Uwaga: wyżej niż Twoje 250 mg/dL');
    await user.selectOptions(within(dlg).getByTestId('mode-duration'), 'open');
    await user.click(within(dlg).getByTestId('mode-activate-go'));
    await waitFor(() => expect(activate).toHaveBeenCalledWith(expect.any(String), {}, sub));
    const active = await screen.findByTestId('mode-active');
    expect(active).toHaveTextContent('Bez wybranego końca: wyłączy się najpóźniej o tej porze.');
    expect(within(active).getByTestId('mode-active-warn')).toHaveTextContent('odezwie się później niż zwykle');
    expect(((await api.getModes(sub)).active!.openEnded)).toBe(true);
  });

  it('only one mode at a time: switching on another says it replaces the running one, the replaced one lands in the history', async () => {
    const { api, sub, user } = await setup('pl');
    await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.createMode(mode('Choroba', { kind: 'illness', lowThreshold: 80, highThreshold: 200 }), sub);
    renderApp('/dashboard/modes', api);
    await user.click(within(await screen.findByTestId('mode-row-Sport')).getByTestId('mode-activate'));
    await user.click(within(await screen.findByTestId('mode-activate-dialog')).getByTestId('mode-activate-go'));
    await screen.findByTestId('mode-active');
    // the same one again
    await user.click(within(screen.getByTestId('mode-row-Sport')).getByTestId('mode-activate'));
    expect(await screen.findByTestId('mode-activate-same')).toHaveTextContent('Ten tryb już działa');
    await user.click(within(screen.getByTestId('mode-activate-dialog')).getByRole('button', { name: 'Anuluj' }));
    // another one
    await user.click(within(screen.getByTestId('mode-row-Choroba')).getByTestId('mode-activate'));
    const dlg = await screen.findByTestId('mode-activate-dialog');
    expect(within(dlg).getByTestId('mode-duration')).toHaveValue('4320'); // an illness: 3 days
    expect(within(dlg).getByTestId('mode-activate-replace')).toHaveTextContent('Zastąpi działający teraz tryb „Sport”.');
    await user.click(within(dlg).getByTestId('mode-activate-go'));
    await waitFor(() => expect(screen.getByTestId('mode-active')).toHaveTextContent('Choroba'));
    expect(screen.getByTestId('mode-row-Choroba')).toHaveTextContent('Działa');
    expect(screen.getByTestId('mode-row-Sport')).not.toHaveTextContent('Działa');
    const history = screen.getAllByTestId('mode-history-item');
    expect(history).toHaveLength(1);
    expect(history[0]).toHaveTextContent('Sport');
    expect(history[0]).toHaveTextContent('zastąpiony innym trybem');
  });

  it('switching off ends the mode at once and the history says it was by hand', async () => {
    const { api, sub, user } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 60 }, sub);
    const off = vi.spyOn(api, 'deactivateMode');
    renderApp('/dashboard/modes', api);
    await user.click(await screen.findByTestId('mode-deactivate'));
    await waitFor(() => expect(off).toHaveBeenCalledWith(sub));
    await waitFor(() => expect(screen.queryByTestId('mode-active')).not.toBeInTheDocument());
    expect(screen.getByTestId('mode-row-Sport')).not.toHaveTextContent('Działa');
    expect(screen.getByTestId('mode-history-item')).toHaveTextContent('wyłączony ręcznie');
    expect((await api.getModes(sub)).active).toBeNull();
  });

  it('deleting asks first; a mode that is running ends at once and the history keeps it', async () => {
    const { api, sub, user } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.createMode(mode('Noc', { kind: 'day', lowThreshold: 80 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 60 }, sub);
    const del = vi.spyOn(api, 'deleteMode');
    renderApp('/dashboard/modes', api);
    // not running: a plain confirmation, "Cancel" changes nothing
    await user.click(within(await screen.findByTestId('mode-row-Noc')).getByRole('button', { name: 'Usuń tryb Noc' }));
    expect(await screen.findByTestId('mode-delete-dialog')).toHaveTextContent('Tryb zniknie z listy. Historia włączeń zostanie.');
    await user.click(within(screen.getByTestId('mode-delete-dialog')).getByRole('button', { name: 'Anuluj' }));
    expect(del).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode-row-Noc')).toBeInTheDocument();
    // running
    await user.click(within(screen.getByTestId('mode-row-Sport')).getByRole('button', { name: 'Usuń tryb Sport' }));
    const dlg = await screen.findByTestId('mode-delete-dialog');
    expect(dlg).toHaveTextContent('Ten tryb właśnie działa: skończy się od razu i wrócą Twoje zwykłe progi.');
    await user.click(within(dlg).getByTestId('mode-delete-go'));
    await waitFor(() => expect(del).toHaveBeenCalledWith(idOf(made, 'Sport'), sub));
    await waitFor(() => expect(screen.queryByTestId('mode-row-Sport')).not.toBeInTheDocument());
    expect(screen.queryByTestId('mode-active')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-history-item')).toHaveTextContent('usunięty');
    expect(screen.getByTestId('mode-row-Noc')).toBeInTheDocument();
  });

  it('editing keeps a mode in force on its own snapshot: new values apply from the next switch-on', async () => {
    const { api, sub, user } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 60 }, sub);
    renderApp('/dashboard/modes', api);
    await user.click(within(await screen.findByTestId('mode-row-Sport')).getByRole('button', { name: 'Edytuj tryb Sport' }));
    const form = await screen.findByTestId('mode-form');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Edytuj tryb');
    await user.selectOptions(within(form).getByTestId('mode-low'), '100');
    await user.click(within(form).getByTestId('mode-form-save'));
    await waitFor(() => expect(screen.queryByTestId('mode-form')).not.toBeInTheDocument());
    expect(screen.getByTestId('mode-row-Sport')).toHaveTextContent('niski od 100 mg/dL');
    expect(screen.getByTestId('mode-active-effective')).toHaveTextContent('Niski cukier: od 90 mg/dL (zwykle 70 mg/dL)'); // the snapshot
  });

  it('at 12 modes the add buttons stop and the limit is explained', async () => {
    const { api, sub } = await setup('pl');
    for (let i = 1; i <= 12; i++) await api.createMode(mode(`Tryb ${i}`), sub);
    renderApp('/dashboard/modes', api);
    expect(await screen.findByTestId('modes-limit')).toHaveTextContent('Masz już 12 trybów. Usuń któryś, żeby dodać nowy.');
    expect(screen.getByTestId('mode-add-custom')).toBeDisabled();
    for (const k of ['sport', 'illness', 'night']) expect(screen.getByTestId(`mode-preset-${k}`)).toBeDisabled();
  });

  it('thresholds are shown in the person’s unit: mmol/L with the language separator, values still sent in mg/dL', async () => {
    const { api, sub, user } = await setup('pl');
    Object.assign(api.getDb().instance!.settings!, { units: 'mmol' });
    await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    const create = vi.spyOn(api, 'createMode');
    renderApp('/dashboard/modes', api);
    expect(await screen.findByTestId('mode-row-Sport')).toHaveTextContent('niski od 5,0 mmol/L');
    await user.click(screen.getByTestId('mode-preset-illness'));
    const form = await screen.findByTestId('mode-form');
    expect(within(form).getByTestId('mode-low-hint')).toHaveTextContent('Twoje ustawienie w Powiadomieniach: 3,9 mmol/L.');
    expect(within(form).getByTestId('mode-low')).toHaveDisplayValue('4,4 mmol/L');
    await user.click(within(form).getByTestId('mode-form-save'));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Choroba', lowThreshold: 80, highThreshold: 200 }), sub));
  });

  it('a server refusal stays in the dialog with the values kept; the person never sees the raw server text', async () => {
    const { api, user } = await setup('pl');
    vi.spyOn(api, 'createMode').mockRejectedValue(new ApiError(makeProblem('mode_name_taken', 409, 'x', { detail: 'raw server text' })));
    renderApp('/dashboard/modes', api);
    await user.click(await screen.findByTestId('mode-preset-night'));
    const form = await screen.findByTestId('mode-form');
    await user.click(within(form).getByTestId('mode-form-save'));
    const alert = await within(form).findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'mode_name_taken');
    expect(alert).toHaveTextContent('Ta osoba ma już tryb o takiej nazwie. Wybierz inną nazwę.');
    expect(alert).not.toHaveTextContent('raw server text');
    expect(within(form).getByTestId('mode-name')).toHaveValue('Noc');
    expect(within(form).getByTestId('mode-form-save')).toBeEnabled();
  });

  it('a failing load shows the problem with a retry that works', async () => {
    const { api, user } = await setup('pl');
    const get = vi.spyOn(api, 'getModes').mockRejectedValueOnce(new ApiError(makeProblem('network_error', 0, 'offline')));
    renderApp('/dashboard/modes', api);
    expect(await screen.findByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'network_error');
    await user.click(within(screen.getByTestId('problem-alert')).getByRole('button'));
    expect(await screen.findByTestId('modes-list-empty')).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('without the screen feature the page is the upgrade prompt and the API itself refuses (403 screen_not_entitled) on every route', async () => {
    const { api, sub } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    const sb = api.getDb().subscription!;
    sb.entitlements = sb.entitlements.filter((e) => e.key !== 'screen_modes');
    const id = idOf(made, 'Sport');
    for (const call of [
      () => api.getModes(sub), () => api.createMode(mode('X'), sub), () => api.updateMode(id, mode('Sport'), sub), () => api.deleteMode(id, sub),
      () => api.activateMode(id, { durationMin: 60 }, sub), () => api.deactivateMode(sub),
    ]) {
      const p = await problemOf(call());
      expect(p).toMatchObject({ status: 403, code: 'screen_not_entitled', feature: 'screen_modes' });
    }
    renderApp('/dashboard/modes', api);
    expect(await screen.findByTestId('plan-upgrade-prompt')).toBeInTheDocument();
    expect(screen.queryByTestId('modes')).not.toBeInTheDocument();
  });

  it('the people of the account never mix: switching the person shows only that person’s modes and acts on that person', async () => {
    const { api, sub: first, user } = await setup('pl');
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'modes-multi-0001');
    const second = api.getDb().subscription!.id;
    expect(second).not.toBe(first);
    await api.createMode(mode('Pierwsza'), first);
    await api.createMode(mode('Druga'), second);
    const dto = await api.getModes(first);
    await api.activateMode(idOf(dto, 'Pierwsza'), { durationMin: 60 }, first);
    renderApp(`/dashboard/modes?i=${first}`, api);
    expect(await screen.findByTestId('mode-row-Pierwsza')).toBeInTheDocument();
    expect(screen.queryByTestId('mode-row-Druga')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-active')).toHaveTextContent('Pierwsza');
    await user.click(within(screen.getByTestId('person-picker')).getByRole('button', { name: /second/i }));
    expect(await screen.findByTestId('mode-row-Druga')).toBeInTheDocument();
    expect(screen.queryByTestId('mode-row-Pierwsza')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mode-active')).not.toBeInTheDocument(); // the first person's mode does not leak
    const del = vi.spyOn(api, 'deleteMode');
    await user.click(within(screen.getByTestId('mode-row-Druga')).getByTestId('mode-delete'));
    await user.click(within(await screen.findByTestId('mode-delete-dialog')).getByTestId('mode-delete-go'));
    await waitFor(() => expect(del).toHaveBeenCalledWith(expect.any(String), second));
    expect((await api.getModes(first)).modes.map((m) => m.name)).toEqual(['Pierwsza']);
  });

  it('English and German: the heading, the safety note and the presets are translated', async () => {
    for (const [lang, title, snippet, preset] of [['en', 'Modes', 'It never touches the “Very low glucose” and “Missing data” alarms', 'Illness'], ['de', 'Modi', 'Er berührt die Alarme „Sehr niedriger Zucker“ und „Keine Daten“ nie', 'Krankheit']] as const) {
      await setupI18n(lang);
      const { unmount } = renderApp('/dashboard/modes', makeApi((db) => seedCustomer(db)));
      expect(await screen.findByTestId('modes')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title);
      expect(screen.getByTestId('modes-safety')).toHaveTextContent(snippet);
      expect(await screen.findByTestId('mode-preset-illness')).toHaveAccessibleName(new RegExp(preset));
      unmount();
    }
  });
});

describe('time passes: the server ends a mode, the screen only follows', () => {
  it('the modes screen asks the server again when the end passes and then shows the mode as ended on time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api, sub } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 5 }, sub);
    renderApp('/dashboard/modes', api);
    expect(await screen.findByTestId('mode-active')).toHaveTextContent('Sport');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60_000);
    });
    await waitFor(() => expect(screen.queryByTestId('mode-active')).not.toBeInTheDocument());
    expect(screen.getByTestId('mode-history-item')).toHaveTextContent('skończył się o czasie');
    expect(screen.getByTestId('mode-row-Sport')).not.toHaveTextContent('Działa');
  });
});

describe('banner on Today (/dashboard/today)', () => {
  it('"Tryb: Sport do …" while a mode is in force, with a link to the screen; no banner without one', async () => {
    const { api, sub, user } = await setup('pl');
    renderApp('/dashboard/today', api);
    await screen.findByTestId('today-value');
    expect(screen.queryByTestId('mode-banner')).not.toBeInTheDocument();
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    const on = await api.activateMode(idOf(made, 'Sport'), { durationMin: 90 }, sub);
    renderApp('/dashboard/today', api);
    const banner = await screen.findByTestId('mode-banner');
    expect(banner).toHaveTextContent(`Tryb: Sport do ${fmtUntil(on.active!.endsAt, 'Europe/Warsaw', Date.now(), 'pl')}`);
    expect(banner).toHaveAttribute('role', 'status');
    const link = within(banner).getByRole('link', { name: 'Zarządzaj' });
    expect(link).toHaveAttribute('href', `/dashboard/modes?i=${sub}`);
    await user.click(link);
    expect(await screen.findByTestId('mode-active')).toHaveTextContent('Sport');
  });

  it('any problem hides it quietly: no screen feature (403), an unknown person, a failing call; Today itself keeps working', async () => {
    const { api, sub } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 90 }, sub);
    const sb = api.getDb().subscription!;
    const kept = sb.entitlements;
    sb.entitlements = kept.filter((e) => e.key !== 'screen_modes');
    const first = renderApp('/dashboard/today', api);
    expect(await screen.findByTestId('today-value')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('mode-banner')).not.toBeInTheDocument());
    first.unmount();
    sb.entitlements = kept;
    vi.spyOn(api, 'getModes').mockRejectedValue(new ApiError(makeProblem('internal_error', 500, 'boom')));
    renderApp('/dashboard/today', api);
    expect(await screen.findByTestId('today-value')).toBeInTheDocument();
    expect(screen.queryByTestId('mode-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
  });

  it('disappears when the end passes (the server is asked again, not the browser clock alone)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api, sub } = await setup('pl');
    const made = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    await api.activateMode(idOf(made, 'Sport'), { durationMin: 5 }, sub);
    renderApp('/dashboard/today', api);
    expect(await screen.findByTestId('mode-banner')).toHaveTextContent('Tryb: Sport do');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60_000);
    });
    await waitFor(() => expect(screen.queryByTestId('mode-banner')).not.toBeInTheDocument());
  });
});

describe('the mock API follows the backend (same bounds, rules and errors)', () => {
  it('validation: a value outside a bound is an error with the field and the range, never clipped; null means no change', async () => {
    const { api, sub } = await setup('en');
    const bad: [Partial<ModeInput>, string, string][] = [
      [{ lowThreshold: 59 }, 'lowThreshold', '60–120'], [{ lowThreshold: 121 }, 'lowThreshold', '60–120'],
      [{ highThreshold: 139 }, 'highThreshold', '140–350'], [{ highThreshold: 351 }, 'highThreshold', '140–350'],
      [{ snoozeMin: 4 }, 'snoozeMin', '5–30'], [{ snoozeMin: 31 }, 'snoozeMin', '5–30'], [{ lowThreshold: 90.5 }, 'lowThreshold', '60–120'],
    ];
    for (const [extra, field, range] of bad) {
      const p = await problemOf(api.createMode(mode('Z', extra), sub));
      expect(p, JSON.stringify(extra)).toMatchObject({ status: 422, code: 'validation_error', errors: [{ field, code: 'out_of_range', message: range }] });
    }
    for (const name of ['', ' ', 'x'.repeat(41), '<b>x</b>', 'a&b', 'a"b']) expect((await problemOf(api.createMode(mode(name), sub)))?.status, name).toBe(422);
    expect((await problemOf(api.createMode({ ...mode('Z'), kind: 'bogus' as never }, sub)))?.status).toBe(422);
    expect((await api.getModes(sub)).modes).toEqual([]);
    const ok = await api.createMode(mode('  Brzeg  ', { lowThreshold: 60, highThreshold: 350, snoozeMin: 30 }), sub);
    expect(ok.modes[0]).toMatchObject({ name: 'Brzeg', lowThreshold: 60, highThreshold: 350, snoozeMin: 30 });
    const min = await api.createMode(mode('Min', { lowThreshold: 120, highThreshold: 140, snoozeMin: 5 }), sub);
    expect(min.modes.map((m) => m.name)).toEqual(['Brzeg', 'Min']);
  });

  it('names are unique whatever the case, 12 per person at most, an unknown mode is 404', async () => {
    const { api, sub } = await setup('en');
    await api.createMode(mode('Sport'), sub);
    expect(await problemOf(api.createMode(mode('sPORT'), sub))).toMatchObject({ status: 409, code: 'mode_name_taken' });
    for (let i = 2; i <= 12; i++) await api.createMode(mode(`Tryb ${i}`), sub);
    expect(await problemOf(api.createMode(mode('Trzynasty'), sub))).toMatchObject({ status: 409, code: 'mode_limit_reached' });
    const dto = await api.getModes(sub);
    expect(await problemOf(api.updateMode(idOf(dto, 'Sport'), mode('tryb 2'), sub))).toMatchObject({ status: 409, code: 'mode_name_taken' });
    expect((await api.updateMode(idOf(dto, 'Sport'), mode('SPORT', { lowThreshold: 95 }), sub)).modes.find((m) => m.lowThreshold === 95)?.name).toBe('SPORT');
    for (const call of [() => api.updateMode('nope', mode('X'), sub), () => api.deleteMode('nope', sub), () => api.activateMode('nope', {}, sub)]) {
      expect(await problemOf(call())).toMatchObject({ status: 404, code: 'mode_not_found' });
    }
  });

  it('activation: the end is a duration or a time (5 min to 7 days), both at once or out of range is 422, none gives 7 days', async () => {
    const { api, sub } = await setup('en');
    const dto = await api.createMode(mode('Sport', { lowThreshold: 90 }), sub);
    const id = idOf(dto, 'Sport');
    const now = Date.now();
    const iso = (ms: number) => new Date(now + ms).toISOString();
    const MIN = 60_000;
    for (const [body, field] of [
      [{ durationMin: 4 }, 'durationMin'], [{ durationMin: 10_081 }, 'durationMin'], [{ durationMin: 0 }, 'durationMin'], [{ durationMin: 30.5 }, 'durationMin'],
      [{ endsAt: iso(4 * MIN) }, 'endsAt'], [{ endsAt: iso(7 * 86_400_000 + 5000) }, 'endsAt'], [{ endsAt: iso(-MIN) }, 'endsAt'], [{ endsAt: 'jutro' }, 'endsAt'],
      [{ durationMin: 60, endsAt: iso(60 * MIN) }, 'endsAt'],
    ] as const) {
      const p = await problemOf(api.activateMode(id, body, sub));
      expect(p, JSON.stringify(body)).toMatchObject({ status: 422, code: 'validation_error', errors: [{ field }] });
    }
    expect((await api.getModes(sub)).active).toBeNull();
    for (const body of [{ durationMin: 5 }, { durationMin: 10_080 }, { endsAt: iso(6 * MIN) }]) expect((await api.activateMode(id, body, sub)).active).not.toBeNull();
    const open = (await api.activateMode(id, {}, sub)).active!;
    expect(open.openEnded).toBe(true);
    expect(Date.parse(open.endsAt) - Date.parse(open.startedAt)).toBe(MODE_LIMITS.maxDurationMin * MIN);
  });

  it('the effective thresholds: the low one only rises above the person’s own, the high one is the mode’s, "very low" and "no data" are not in the answer at all', async () => {
    const { api, sub } = await setup('en');
    await api.updateAlerts({ rules: [{ rule: 'low', enabled: true, threshold: 100, telegram: true, email: false }] }, sub);
    const made = await api.createMode(mode('Sport', { lowThreshold: 90, highThreshold: 300, snoozeMin: 20 }), sub);
    const on = await api.activateMode(idOf(made, 'Sport'), { durationMin: 60 }, sub);
    expect(on.base.low).toEqual({ threshold: 100, enabled: true });
    expect(on.active!.effective).toEqual({ low: 100, high: 300, snoozeMin: 20 }); // 90 < 100: the person's own wins
    const keys = JSON.stringify(on.active);
    expect(keys).not.toMatch(/urgent|no_data/);
  });

  it('ending: replaced, manual, deleted and expired are told apart; a past activation counts as expired, not as the later reason', async () => {
    const { api, sub } = await setup('en');
    const a = await api.createMode(mode('A', { lowThreshold: 80 }), sub);
    const b = await api.createMode(mode('B', { lowThreshold: 90 }), sub);
    const idA = idOf(a, 'A');
    const idB = idOf(b, 'B');
    await api.activateMode(idA, { durationMin: 60 }, sub);
    await api.activateMode(idB, { durationMin: 60 }, sub); // replaces A
    await api.deactivateMode(sub); // B by hand
    await api.activateMode(idA, { durationMin: 60 }, sub);
    const afterDelete = await api.deleteMode(idA, sub); // running A deleted
    expect(afterDelete.active).toBeNull();
    expect(afterDelete.history.map((h) => [h.name, h.endedReason])).toEqual([['A', 'deleted'], ['B', 'manual'], ['A', 'replaced']]);
    // a mode that ran out while nobody looked
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await api.activateMode(idB, { durationMin: 5 }, sub);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const swap = await api.deactivateMode(sub);
    expect(swap.history[0]).toMatchObject({ name: 'B', endedReason: 'expired' });
    expect(Date.parse(swap.history[0]!.endedAt) - Date.parse(swap.history[0]!.startedAt)).toBe(5 * 60_000); // ended at its own end
  });

  it('activations that start in the same millisecond are listed newest first (two calls need not be a millisecond apart)', async () => {
    const { api, sub } = await setup('en');
    const a = await api.createMode(mode('A', { lowThreshold: 80 }), sub);
    const b = await api.createMode(mode('B', { lowThreshold: 90 }), sub);
    const idA = idOf(a, 'A');
    const idB = idOf(b, 'B');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now()); // the clock stands still: every step below starts at the same instant
    try {
      await api.activateMode(idA, { durationMin: 60 }, sub);
      await api.activateMode(idB, { durationMin: 60 }, sub); // replaces A
      await api.deactivateMode(sub); // B by hand
      await api.activateMode(idA, { durationMin: 60 }, sub);
      const afterDelete = await api.deleteMode(idA, sub); // running A deleted
      expect(afterDelete.active).toBeNull();
      expect(afterDelete.history.map((h) => [h.name, h.endedReason])).toEqual([['A', 'deleted'], ['B', 'manual'], ['A', 'replaced']]);
      expect(new Set(afterDelete.history.map((h) => h.startedAt)).size).toBe(1); // they really did start at the same instant
    } finally {
      clock.mockRestore();
    }
  });

  it('the history keeps 20 entries', async () => {
    const { api, sub } = await setup('en');
    const made = await api.createMode(mode('A'), sub);
    const id = idOf(made, 'A');
    for (let i = 0; i < 23; i++) {
      await api.activateMode(id, { durationMin: 60 }, sub);
      await api.deactivateMode(sub);
    }
    expect((await api.getModes(sub)).history).toHaveLength(MODE_LIMITS.historyLimit);
  });

  it('every error code of the modes (and the missing feature) has a message in Polish, English and German', () => {
    for (const code of ['mode_not_found', 'mode_name_taken', 'mode_limit_reached', 'mode_conflict', 'screen_not_entitled']) {
      for (const [lang, res] of [['pl', pl], ['en', en], ['de', de]] as const) {
        expect((res as Record<string, string>)[`problem_${code}`], `${lang}.problem_${code}`).toBeTruthy();
      }
    }
  });

  it('the three languages of the screen have the same shape and no empty text', () => {
    const shape = (o: unknown, path = ''): string[] => (typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => shape(v, `${path}.${k}`)) : typeof o === 'string' && o.trim() ? [path] : [`${path}:EMPTY`]);
    const plShape = shape(modesText('pl'));
    expect(plShape.filter((x) => x.endsWith(':EMPTY'))).toEqual([]);
    expect(shape(modesText('en'))).toEqual(plShape);
    expect(shape(modesText('de'))).toEqual(plShape);
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
    const flat = (o: unknown): string[] => (typeof o === 'string' ? [o] : typeof o === 'object' && o !== null ? Object.values(o).flatMap(flat) : []);
    const [a, b, c] = [flat(modesText('pl')), flat(modesText('en')), flat(modesText('de'))];
    a.forEach((s, i) => {
      expect(placeholders(b[i]!), `en ${s}`).toEqual(placeholders(s));
      expect(placeholders(c[i]!), `de ${s}`).toEqual(placeholders(s));
    });
  });
});
