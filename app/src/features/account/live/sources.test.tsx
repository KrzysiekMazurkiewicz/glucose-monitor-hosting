import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Konfiguracja › Źródła danych: list, failing source with what to do, "Change" with the vendor check, phone config */

describe('Data sources (/dashboard/sources)', () => {
  it('a person on the phone by default: last reading, the phone config is behind "Show" (QR only after reveal)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const reveal = vi.spyOn(api, 'getUploaderConfig');
    renderApp('/dashboard/sources', api);
    const row = await screen.findByTestId('source-kasia-cgm');
    expect(row).toHaveTextContent('Telefon (xDrip+, AAPS, Loop)');
    expect(within(row).getByTestId('source-health')).toHaveTextContent(/Ostatni odczyt/);
    expect(screen.queryByTestId('source-alert')).not.toBeInTheDocument();
    const up = screen.getByTestId('source-uploader');
    expect(within(up).getByTestId('source-url')).toHaveTextContent('https://');
    expect(within(up).queryByTestId('source-qr')).not.toBeInTheDocument();
    expect(reveal).not.toHaveBeenCalled();
    await user.click(within(up).getByTestId('source-reveal'));
    expect(await within(up).findByTestId('source-secret')).toHaveTextContent('demo-secret-kasia-cgm');
    expect(within(up).getByTestId('source-xdrip')).toHaveTextContent(/^https:\/\/demo-secret-kasia-cgm@.+\/api\/v1\/$/);
    expect(within(up).getByTestId('source-qr')).toBeInTheDocument();
    await user.click(within(up).getByRole('tab', { name: 'AAPS' }));
    expect(within(up).getByTestId('source-how')).toHaveTextContent('NSClient');
  });

  it('LibreLinkUp asks for new terms: the alert says why, the three steps, "Check again" clears it', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.dataSources = { [db.subscription!.id]: { kind: 'linkup', region: 'EU', username: 'rodzina@example.com', hasPassword: true, status: 'error', errorCode: 'terms', errorRegion: null, checkedAt: new Date(Date.now() - 5 * 60_000).toISOString(), changedAt: null, staleMin: 47 } };
    });
    renderApp('/dashboard/sources', api);
    const alert = await screen.findByTestId('source-alert');
    expect(alert).toHaveTextContent('Kasia-cgm · LibreLinkUp przestał wysyłać dane 47 min temu');
    expect(within(alert).getByTestId('source-why')).toHaveTextContent('Abbott wymaga zaakceptowania nowego regulaminu');
    expect(within(alert).getAllByRole('listitem')).toHaveLength(3);
    expect(within(screen.getByTestId('source-kasia-cgm')).getByTestId('source-health')).toHaveTextContent('Błąd: nowy regulamin');
    await user.click(within(alert).getByTestId('source-check'));
    await waitFor(() => expect(screen.queryByTestId('source-alert')).not.toBeInTheDocument());
    expect(screen.getByTestId('live-region')).toHaveTextContent('Logowanie działa');
  });

  it('"Change" to LibreLinkUp: a wrong password and another region are explained at the field, the region can be switched, then saved', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const set = vi.spyOn(api, 'setDataSource');
    renderApp('/dashboard/sources', api);
    await user.click(within(await screen.findByTestId('source-kasia-cgm')).getByTestId('source-change'));
    const dlg = await screen.findByTestId('source-dialog');
    await user.click(within(dlg).getByTestId('source-kind-linkup'));
    await user.type(within(dlg).getByLabelText('E-mail konta LibreLinkUp'), 'de@example.com');
    await user.type(within(dlg).getByLabelText('Hasło'), 'secret');
    await user.click(within(dlg).getByTestId('source-save'));
    expect(await within(dlg).findByText(/To konto należy do regionu Niemcy \(DE\)/)).toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: 'Zmień na Niemcy (DE)' }));
    expect(within(dlg).getByLabelText('Region')).toHaveValue('DE');

    await user.clear(within(dlg).getByLabelText('E-mail konta LibreLinkUp'));
    await user.type(within(dlg).getByLabelText('E-mail konta LibreLinkUp'), 'mama@example.com');
    await user.clear(within(dlg).getByLabelText('Hasło'));
    await user.type(within(dlg).getByLabelText('Hasło'), 'wrong');
    await user.click(within(dlg).getByTestId('source-save'));
    expect(await within(dlg).findByText('Login lub hasło nie zostały przyjęte.')).toBeInTheDocument();
    expect(within(dlg).getByLabelText('Hasło')).toHaveAttribute('aria-invalid', 'true');

    await user.clear(within(dlg).getByLabelText('Hasło'));
    await user.type(within(dlg).getByLabelText('Hasło'), 'right-one');
    await user.click(within(dlg).getByTestId('source-save'));
    await waitFor(() => expect(screen.queryByTestId('source-dialog')).not.toBeInTheDocument());
    expect(set).toHaveBeenLastCalledWith({ kind: 'linkup', region: 'DE', username: 'mama@example.com', password: 'right-one' }, expect.any(String));
    const row = await screen.findByTestId('source-kasia-cgm');
    await waitFor(() => expect(row).toHaveTextContent('mama@example.com · Niemcy (DE)'));
  });

  it('while the orchestrator checks the login in the background the row says so and the list refreshes by itself', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    const real = api.listDataSources.bind(api);
    let calls = 0;
    api.listDataSources = async (o) => {
      const r = await real(o);
      calls++;
      return calls === 1 ? { ...r, items: r.items.map((i) => ({ ...i, kind: 'linkup' as const, verifying: true })) } : r;
    };
    renderApp('/dashboard/sources', api);
    expect(await screen.findByText('Sprawdzamy logowanie…')).toBeInTheDocument();
    expect(screen.queryByTestId('source-alert')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Sprawdzamy logowanie…')).not.toBeInTheDocument(), { timeout: 6000 });
    expect(calls).toBeGreaterThanOrEqual(2);
  }, 10_000);

  it('GET /v1/me error shows ProblemAlert, like billing', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    api.getMe = () => Promise.reject(new ApiError(makeProblem('internal_error', 500, 'Internal Server Error')));
    renderApp('/dashboard/sources', api);
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'internal_error');
  });

  it('is translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/sources', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByRole('heading', { level: 1, name: 'Data sources' })).toBeInTheDocument();
    expect(await screen.findByTestId('source-uploader')).toHaveTextContent('Set up xDrip+, AAPS, Loop or Juggluco');
  });
});
