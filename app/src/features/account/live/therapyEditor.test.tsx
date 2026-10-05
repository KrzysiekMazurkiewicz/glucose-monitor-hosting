import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProfileInput, TherapyProfileDto } from '@/api/types';
import { DEMO_SUB_ID, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { MMOL } from './model';

afterEach(() => vi.restoreAllMocks());

/*
 * The profile editor shows rounded numbers (mmol/L with one decimal, mg/dL as whole numbers), but a profile saved
 * without touching a field must reach the API exactly as the API gave it – the profile goes on to Nightscout.
 * The first render of a lazy route is slow on a busy machine, hence the generous timeouts.
 */

const SLOW = { timeout: 30_000 };
const TEST_TIMEOUT = 60_000;

/** values that the editor's text does not carry back: 100 → 5.6 → 101, 120 → 6.7 → 121, 50 → 2.8 → 50.4, 40 → 2.2 → 39.6, 10.25 → 10.3 */
const MMOL_PROFILE: TherapyProfileDto = {
  name: 'Dzień', units: 'mmol', timezone: 'Europe/Warsaw', dia: 5.5, startDate: null,
  basal: [{ min: 0, value: 0.125 }, { min: 360, value: 0.85 }],
  carbRatio: [{ min: 0, value: 10.25 }, { min: 660, value: 8 }],
  sens: [{ min: 0, value: 50 }, { min: 420, value: 40 }],
  targetLow: [{ min: 0, value: 100 }, { min: 1380, value: 110 }],
  targetHigh: [{ min: 0, value: 120 }, { min: 1380, value: 130 }],
};

/** 45.5 → 46 and 99.5 → 100 when read back from whole numbers */
const MGDL_PROFILE: TherapyProfileDto = {
  name: 'Dzień', units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5, startDate: null,
  basal: [{ min: 0, value: 0.6 }],
  carbRatio: [{ min: 0, value: 10 }],
  sens: [{ min: 0, value: 45.5 }, { min: 420, value: 40.25 }],
  targetLow: [{ min: 0, value: 99 }, { min: 1380, value: 99.5 }],
  targetHigh: [{ min: 0, value: 120 }, { min: 1380, value: 120 }],
};

/** what PUT /v1/me/therapy/profile has to carry for a profile left as it is (a copy: the tests edit what they expect) */
const bodyOf = (p: TherapyProfileDto): ProfileInput => structuredClone({
  name: p.name,
  dia: p.dia!,
  basal: p.basal,
  carbRatio: p.carbRatio,
  sens: p.sens,
  targets: p.targetLow.map((l, i) => ({ min: l.min, low: l.value, high: p.targetHigh[i]!.value })),
});

async function openEditor(profile: TherapyProfileDto) {
  await setupI18n('en');
  const user = userEvent.setup();
  const api = makeApi((db) => {
    seedCustomer(db, { menu: 'all' });
    db.instance!.settings = { ...db.instance!.settings, units: profile.units };
    db.profiles = { [DEMO_SUB_ID]: { profile: structuredClone(profile), at: new Date().toISOString() } };
  });
  vi.spyOn(api as unknown as { hasLoop: () => boolean }, 'hasLoop').mockReturnValue(false);
  const put = vi.spyOn(api, 'updateTherapyProfile');
  renderApp('/dashboard/therapy', api);
  await user.click(await screen.findByTestId('profile-edit', undefined, SLOW));
  const ed = screen.getByTestId('profile-editor');
  const save = async () => {
    await user.click(within(ed).getByTestId('profile-save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1), SLOW);
    return put.mock.calls[0]![0];
  };
  return { user, ed, save };
}

const inputs = (ed: HTMLElement, testId: string) => within(within(ed).getByTestId(testId)).getAllByRole('textbox');

describe('Therapy profile editor: values that were not touched are saved as they came', () => {
  it('the screen says it is not a medical device, also with the editor open', async () => {
    await openEditor(MMOL_PROFILE);
    expect(screen.getByTestId('medical-notice')).toHaveTextContent('Not a medical device.');
  }, TEST_TIMEOUT);

  it('mmol/L: Save without editing sends the profile exactly as the API gave it (100 stays 100, ISF 50 stays 50)', async () => {
    const { ed, save } = await openEditor(MMOL_PROFILE);
    // what the person sees is rounded
    expect(inputs(ed, 'profile-targets').map((i) => (i as HTMLInputElement).value)).toEqual(['5.6', '6.7', '6.1', '7.2']);
    expect(inputs(ed, 'profile-sens').map((i) => (i as HTMLInputElement).value)).toEqual(['2.8', '2.2']);
    expect(await save()).toEqual(bodyOf(MMOL_PROFILE));
  }, TEST_TIMEOUT);

  it('mg/dL: Save without editing sends the profile exactly as the API gave it (ISF 45.5 stays 45.5, target 99.5 stays 99.5)', async () => {
    const { ed, save } = await openEditor(MGDL_PROFILE);
    expect(inputs(ed, 'profile-sens').map((i) => (i as HTMLInputElement).value)).toEqual(['46', '40']);
    expect(await save()).toEqual(bodyOf(MGDL_PROFILE));
  }, TEST_TIMEOUT);

  it('mmol/L: changing one field changes only that field', async () => {
    const { user, ed, save } = await openEditor(MMOL_PROFILE);
    const low = inputs(ed, 'profile-targets')[0]!;
    await user.clear(low);
    await user.type(low, '5,5');
    const expected = bodyOf(MMOL_PROFILE);
    expected.targets[0] = { min: 0, low: Math.round(5.5 * MMOL), high: 120 };
    expect(await save()).toEqual(expected);
  }, TEST_TIMEOUT);

  it('mmol/L: moving a row to another time keeps the exact value of that row', async () => {
    const { user, ed, save } = await openEditor(MMOL_PROFILE);
    await user.selectOptions(within(within(ed).getByTestId('profile-sens')).getByLabelText('From (2)'), '08:00');
    const expected = bodyOf(MMOL_PROFILE);
    expected.sens[1] = { min: 480, value: 40 };
    expect(await save()).toEqual(expected);
  }, TEST_TIMEOUT);

  it('mmol/L: a row added with "Add a time" is a copy – two rows with the same text have the same value', async () => {
    const { user, ed, save } = await openEditor(MMOL_PROFILE);
    await user.click(within(within(ed).getByTestId('profile-sens')).getByRole('button', { name: /Add a time/ }));
    // both rows show "2.2": the copy is the exact 40 mg/dL of the row it copies, not 39.6 from its text
    expect(inputs(ed, 'profile-sens').map((i) => (i as HTMLInputElement).value)).toEqual(['2.8', '2.2', '2.2']);
    const expected = bodyOf(MMOL_PROFILE);
    expected.sens = [...expected.sens, { min: 480, value: 40 }];
    expect(await save()).toEqual(expected);
  }, TEST_TIMEOUT);

  it('mmol/L: a copied row can be changed like any other – its new text is parsed', async () => {
    const { user, ed, save } = await openEditor(MMOL_PROFILE);
    await user.click(within(within(ed).getByTestId('profile-sens')).getByRole('button', { name: /Add a time/ }));
    const copy = inputs(ed, 'profile-sens')[2]!;
    await user.clear(copy);
    await user.type(copy, '2,5');
    const expected = bodyOf(MMOL_PROFILE);
    expected.sens = [...expected.sens, { min: 480, value: Math.round(2.5 * MMOL * 10) / 10 }];
    expect(await save()).toEqual(expected);
  }, TEST_TIMEOUT);
});
