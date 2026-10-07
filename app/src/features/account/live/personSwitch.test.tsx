import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MockApi } from '@/api/mock/mockApi';
import type { TherapyProfileDto } from '@/api/types';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/*
 * AUD-022 and AUD-168: switching the person in the header never leaves the previous person's data or draft on the screen. One child's therapy
 * profile never goes to the other child's Nightscout (nor past that child's loop confirmation), and the Journal, Reports and Meal cards never show
 * the previous person's entries and statistics under the new name. Mock: the first person of the account (kasia-cgm) has a loop, the second (second-kid) not.
 */
const SLOW = { timeout: 30_000 };
const TEST_TIMEOUT = 60_000;

const profile = (name: string, basal: number): TherapyProfileDto => ({
  name, units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5, startDate: null,
  basal: [{ min: 0, value: basal }],
  carbRatio: [{ min: 0, value: 10 }],
  sens: [{ min: 0, value: 45 }],
  targetLow: [{ min: 0, value: 100 }],
  targetHigh: [{ min: 0, value: 120 }],
});

/** an account with two people: `loopy` (kasia-cgm, with a loop) and `plain` (second-kid, no loop), each with a profile of their own */
async function twoPeople() {
  await setupI18n('en');
  const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
  const loopy = api.getDb().subscription!.id;
  await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'person-switch-0001');
  const plain = api.getDb().subscription!.id;
  // the trial of the second person has no Reports and Meal cards screens: the same entitlements as the first (this is about switching, not plans)
  const firstSub = api.getDb().others!.find((o) => o.subscription.id === loopy)!.subscription;
  api.getDb().subscription!.entitlements = structuredClone(firstSub.entitlements);
  const at = new Date().toISOString();
  api.getDb().profiles = { [loopy]: { profile: profile('Kasia profile', 0.9), at }, [plain]: { profile: profile('Second profile', 0.35), at } };
  return { api, loopy, plain, user: userEvent.setup() };
}
const pickPerson = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => user.click(within(screen.getByTestId('person-picker')).getByRole('button', { name }));

/** the answer of `method` for person `sub` waits until the test releases it (a slow network for the new person only) */
function holdFor<K extends 'getTherapy' | 'getJournal' | 'getReport' | 'listMealCards'>(api: MockApi, method: K, sub: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const orig = api[method].bind(api) as (q: { subscriptionId?: string }, o?: unknown) => Promise<unknown>;
  // spyOn loses the mock's method types here; the (query, options) signature is the same for all four methods
  vi.spyOn(api, method).mockImplementation((async (q: { subscriptionId?: string }, o?: unknown) => {
    if (q.subscriptionId === sub) await gate;
    return orig(q, o);
  }) as never);
  return () => release();
}

describe('Therapy: switching the person with the profile editor open (AUD-022)', () => {
  it('editing at a person without a loop, switching to a person with a loop: the editor closes, and the save carries that person’s profile and confirmation', async () => {
    const { api, loopy, plain, user } = await twoPeople();
    const put = vi.spyOn(api, 'updateTherapyProfile');
    renderApp(`/dashboard/therapy?i=${plain}`, api);
    await user.click(await screen.findByTestId('profile-edit', undefined, SLOW));
    const ed = screen.getByTestId('profile-editor');
    const basal = within(within(ed).getByTestId('profile-basal')).getAllByRole('textbox')[0]!;
    await user.clear(basal);
    await user.type(basal, '0.4');

    await pickPerson(user, /kasia/i);
    await waitFor(() => expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument(), SLOW);
    expect(await screen.findByTestId('profile-loop', undefined, SLOW)).toBeInTheDocument();
    // editing at the person with a loop starts with THAT person’s confirmation, and the draft is that person’s profile
    await user.click(screen.getByTestId('profile-edit'));
    const dialog = await screen.findByTestId('profile-loop-confirm');
    await user.click(within(dialog).getByTestId('profile-loop-ack'));
    await user.click(within(dialog).getByTestId('profile-loop-yes'));
    const ed2 = await screen.findByTestId('profile-editor');
    expect(within(ed2).getByTestId('profile-name')).toHaveValue('Kasia profile');
    await user.click(within(ed2).getByTestId('profile-save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1), SLOW);
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ name: 'Kasia profile', basal: [{ min: 0, value: 0.9 }], confirmLoop: true }), loopy);
    expect(api.getDb().profiles![plain]!.profile.basal).toEqual([{ min: 0, value: 0.35 }]);
  }, TEST_TIMEOUT);

  it('a loop confirmation belongs to one person: after switching away and back, editing asks again', async () => {
    const { api, plain, user } = await twoPeople();
    renderApp('/dashboard/therapy', api);
    await user.click(await screen.findByTestId('profile-edit', undefined, SLOW));
    const dialog = await screen.findByTestId('profile-loop-confirm');
    await user.click(within(dialog).getByTestId('profile-loop-ack'));
    await user.click(within(dialog).getByTestId('profile-loop-yes'));
    expect(await screen.findByTestId('profile-editor')).toBeInTheDocument();

    await pickPerson(user, /second/i);
    expect(await screen.findByText(/Second profile/, undefined, SLOW)).toBeInTheDocument();
    expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument();
    // the person without a loop: the editor opens without asking, the save carries no loop confirmation
    const put = vi.spyOn(api, 'updateTherapyProfile');
    await user.click(screen.getByTestId('profile-edit'));
    await user.click(within(await screen.findByTestId('profile-editor')).getByTestId('profile-save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1), SLOW);
    expect(put.mock.calls[0]![0]).not.toHaveProperty('confirmLoop');
    expect(put.mock.calls[0]![1]).toBe(plain);

    await pickPerson(user, /kasia/i);
    await user.click(await screen.findByTestId('profile-edit', undefined, SLOW));
    expect(await screen.findByTestId('profile-loop-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument();
  }, TEST_TIMEOUT);

  it('while the new person loads the screen shows a skeleton, not the previous person’s profile (which cannot be edited either)', async () => {
    const { api, plain, user } = await twoPeople();
    renderApp('/dashboard/therapy', api);
    expect(await screen.findByText(/Kasia profile/, undefined, SLOW)).toBeInTheDocument();
    const release = holdFor(api, 'getTherapy', plain);
    await pickPerson(user, /second/i);
    await waitFor(() => expect(screen.queryByText(/Kasia profile/)).not.toBeInTheDocument());
    expect(screen.queryByTestId('profile-edit')).not.toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    release();
    expect(await screen.findByText(/Second profile/, undefined, SLOW)).toBeInTheDocument();
  }, TEST_TIMEOUT);
});

describe('Journal, Reports and Meal cards: the previous person’s data never stays under the new name (AUD-168)', () => {
  it('Journal: after switching, a skeleton instead of the previous person’s entries', async () => {
    const { api, plain, loopy, user } = await twoPeople();
    await api.createJournalEntry({ kind: 'note', at: new Date(Date.now() - 3_600_000).toISOString(), note: 'only-kasia-note' }, 'person-switch-j001', loopy);
    renderApp(`/dashboard/journal?i=${loopy}`, api);
    expect(await screen.findByText(/only-kasia-note/, undefined, SLOW)).toBeInTheDocument();
    const release = holdFor(api, 'getJournal', plain);
    await pickPerson(user, /second/i);
    await waitFor(() => expect(screen.queryByText(/only-kasia-note/)).not.toBeInTheDocument());
    expect(within(screen.getByTestId('journal')).queryByTestId('journal-list')).not.toBeInTheDocument();
    release();
    expect(await screen.findByTestId('journal-filters', undefined, SLOW)).toBeInTheDocument();
    expect(screen.queryByText(/only-kasia-note/)).not.toBeInTheDocument();
  }, TEST_TIMEOUT);

  it('Reports: until the new person’s data arrives there are no tiles and no Print button with the previous person’s report', async () => {
    const { api, plain, user } = await twoPeople();
    renderApp('/dashboard/reports', api);
    expect(await screen.findByTestId('reports-print', undefined, SLOW)).toBeInTheDocument();
    const release = holdFor(api, 'getReport', plain);
    await pickPerson(user, /second/i);
    await waitFor(() => expect(screen.queryByTestId('reports-print')).not.toBeInTheDocument());
    expect(screen.queryByTestId('reports-tiles')).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.queryByTestId('reports-tiles') ?? screen.queryByTestId('reports-empty')).toBeInTheDocument(), SLOW);
  }, TEST_TIMEOUT);

  it('Meal cards: until the new person’s data arrives there is no comparison of the previous person’s meals', async () => {
    const { api, plain, user } = await twoPeople();
    renderApp('/dashboard/meals', api);
    await waitFor(() => expect(screen.queryByTestId('meals-compare') ?? screen.queryByTestId('meals-empty')).toBeInTheDocument(), SLOW);
    const before = screen.queryByTestId('meals-compare') ? 'meals-compare' : 'meals-empty';
    const release = holdFor(api, 'listMealCards', plain);
    await pickPerson(user, /second/i);
    await waitFor(() => expect(screen.queryByTestId(before)).not.toBeInTheDocument());
    release();
    await waitFor(() => expect(screen.queryByTestId('meals-compare') ?? screen.queryByTestId('meals-empty')).toBeInTheDocument(), SLOW);
  }, TEST_TIMEOUT);
});
