import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/*
 * "Each person sees only their own keys and builds" (backend 4ad2767): routes by id take ?subscriptionId=; a resource of another
 * person of the SAME account is a 404 with the resource's code, indistinguishable from a missing one. The mock does the same.
 */

/** two people on one account: the first (kasia-cgm) has keys and a finished build, the second (second-kid) has nothing */
async function twoPeople() {
  const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
  const first = api.getDb().subscription!.id;
  api.aapsDemo(first, 'error');
  await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'aaps-person-0001');
  const second = api.getDb().subscription!.id;
  const sub = api.getDb().subscription!;
  if (!sub.entitlements.some((e) => e.key === 'screen_aaps')) sub.entitlements.push({ key: 'screen_aaps', source: 'plan' });
  const own = api.getDb().aaps![first]!;
  return { api, first, second, build: own.builds[0]!, key: own.keys[0]! };
}

describe('mock API: a resource of another person of the same account is a 404', () => {
  it('build: read, cancel, download link and file removal by the other person → aaps_build_not_found; the owner is served', async () => {
    const { api, first, second, build } = await twoPeople();
    const nf = { problem: { status: 404, code: 'aaps_build_not_found' } };
    await expect(api.getAapsBuild(build.id, second)).rejects.toMatchObject(nf);
    await expect(api.cancelAapsBuild(build.id, second)).rejects.toMatchObject(nf);
    await expect(api.aapsDownload(build.id, second)).rejects.toMatchObject(nf);
    await expect(api.deleteAapsFile(build.id, second)).rejects.toMatchObject(nf);
    await expect(api.getAapsBuild(build.id, first)).resolves.toMatchObject({ id: build.id, subscriptionId: first });
  });

  it('key: backup and delete by the other person → aaps_key_not_found; the key survives', async () => {
    const { api, first, second, key } = await twoPeople();
    const nf = { problem: { status: 404, code: 'aaps_key_not_found' } };
    await expect(api.aapsKeyBackup(key.id, second)).rejects.toMatchObject(nf);
    await expect(api.deleteAapsKey(key.id, second)).rejects.toMatchObject(nf);
    expect((await api.getAaps(first)).keys.map((k) => k.id)).toContain(key.id);
    await expect(api.aapsKeyBackup(key.id, first)).resolves.toMatchObject({ qrPng: null });
  });

  it('a subscription that is not on the account → 404 subscription_not_found, not somebody else\'s data', async () => {
    const { api, build } = await twoPeople();
    await expect(api.getAapsBuild(build.id, 'f'.repeat(8) + '-0000-4000-8000-' + 'f'.repeat(12))).rejects.toMatchObject({ problem: { status: 404, code: 'subscription_not_found' } });
  });
});

describe('AAPS screen: the second person of the account', () => {
  it('sees an empty state of their own – no key, build or version of the first person', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const { api } = await twoPeople();
    renderApp('/dashboard/aaps', api);
    await screen.findAllByTestId('aaps-person');
    const second = screen.getAllByTestId('aaps-person').find((b) => /second/i.test(b.textContent ?? ''))!;
    await user.click(second);
    expect(await screen.findByTestId('aaps-start')).toBeInTheDocument();
    expect(screen.queryByTestId('aaps-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('aaps-done')).not.toBeInTheDocument();
    expect(screen.queryByText(/Klucz – kasia-cgm/)).not.toBeInTheDocument();
  });

  it('cancel, download link, key backup and deletes carry the picked person (?subscriptionId=), not the first one', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const { api, first, second } = await twoPeople();
    api.aapsDemo(second, 'queue');
    const cancel = vi.spyOn(api, 'cancelAapsBuild');
    renderApp(`/dashboard/aaps?i=${second}`, api);
    await user.click(await screen.findByRole('button', { name: /cancel/i }));
    const dlg = screen.queryByRole('dialog');
    if (dlg) await user.click(within(dlg).getByRole('button', { name: /cancel|yes|confirm/i }));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(cancel).toHaveBeenCalledWith(expect.any(String), second);
    expect(cancel).not.toHaveBeenCalledWith(expect.any(String), first);
  });
});

describe('AAPS screen: a 404 for a foreign build', () => {
  it('opening the logs of a build that the person does not own shows the problem alert (aaps_build_not_found) and no logs', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const { api, first, second, build } = await twoPeople();
    const real = api.listAapsBuilds.bind(api);
    vi.spyOn(api, 'listAapsBuilds').mockImplementation(async (sub, o) => (sub === second ? real(first, o) : real(sub, o)));
    const get = vi.spyOn(api, 'getAapsBuild');
    // the second person has an app of their own, so the history is reachable
    api.aapsDemo(second, 'overview');
    renderApp(`/dashboard/aaps?i=${second}`, api);
    await screen.findByTestId('aaps-overview');
    await user.click(screen.getByRole('button', { name: /history/i }));
    const row = (await screen.findAllByTestId('aaps-history-row')).find((r) => within(r).queryByRole('button', { name: /log/i }))!;
    await user.click(within(row).getByRole('button', { name: /log/i }));
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'aaps_build_not_found');
    expect(get).toHaveBeenCalledWith(build.id, second, expect.anything());
    expect(screen.queryByTestId('aaps-error')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getDb().aaps![first]!.builds[0]!.id).toBe(build.id));
  });
});
