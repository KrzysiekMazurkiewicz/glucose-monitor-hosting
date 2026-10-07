import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { CheckoutRequest } from '@/api/types';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, renderApp, setupI18n } from '@/test/render';

type User = ReturnType<typeof userEvent.setup>;
const SECRET = 'correct-horse-battery';
const submitBtn = () => screen.getAllByRole('button').find((b) => (b as HTMLButtonElement).type === 'submit')!;
const el = (id: string) => document.getElementById(id) as HTMLInputElement;
const setLang = (lang: 'en' | 'pl' | 'de') => act(() => void i18n.changeLanguage(lang));

/** Standard plan (EUR) → account → step 3 */
async function toStep3(user: User, sub: string) {
  const utils = renderApp('/order/1');
  await user.click(await screen.findByRole('radio', { name: /Standard/ }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await user.type(await screen.findByLabelText('E-mail'), 'new.user@example.com');
  await user.type(screen.getByLabelText('Password'), SECRET);
  await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
  await user.click(screen.getByRole('checkbox', { name: /health data/i }));
  await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Set up your Nightscout' });
  await user.type(screen.getByLabelText('Your address'), sub);
  await user.type(screen.getByLabelText('API_SECRET'), SECRET);
  await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
  return utils;
}

async function openSettings(user: User) {
  await user.click(screen.getByRole('checkbox', { name: /instance settings/i }));
  return screen.getByTestId('is-panel');
}

async function setField(user: User, id: string, value: string) {
  await user.clear(el(id));
  if (value) await user.type(el(id), value);
}

/** the text of the error that is wired to the control with aria-describedby (what a screen reader reads with the field) */
function errorOf(id: string): string {
  const input = el(id);
  expect(input, `#${id} exists`).toBeTruthy();
  expect(input).toHaveAttribute('aria-invalid', 'true');
  const errId = (input.getAttribute('aria-describedby') ?? '').split(' ').find((x) => x.endsWith('-err'));
  expect(errId, `#${id} has an error in aria-describedby`).toBeTruthy();
  return document.getElementById(errId!)?.textContent ?? '';
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('instance settings (step 3)', () => {
  it('is optional: off by default, nothing is sent, and step 4 is reachable', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-is-off');
    expect(screen.queryByTestId('is-panel')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /instance settings/i })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
  });

  it('converts EVERY threshold field when the unit changes and always sends one unit: the one in `units`', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api } = await toStep3(user, 'unit-is-units');
    const seen: CheckoutRequest[] = [];
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => (seen.push(req), orig(req, key));
    await openSettings(user);
    expect(['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'].map((k) => el(`f-th-${k}`).value)).toEqual(['55', '80', '180', '260']);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    expect(['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'].map((k) => el(`f-th-${k}`).value)).toEqual(['3.1', '4.4', '10.0', '14.4']);
    expect(screen.getByTestId('th-units-note')).toHaveTextContent('mmol/L');
    // back and forth does not drift
    await user.click(screen.getByRole('radio', { name: /mg\/dL/ }));
    expect(['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'].map((k) => el(`f-th-${k}`).value)).toEqual(['55', '80', '180', '260']);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    await setField(user, 'f-th-bgHigh', '13,5'); // decimal comma
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Payment' });
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(seen.length).toBe(1));
    const is = seen[0]!.instanceSettings!;
    expect(seen[0]!.settings?.units).toBe('mmol');
    expect(is.units).toBe('mmol');
    expect(is).toMatchObject({ bgLow: 3.1, bgTargetBottom: 4.4, bgTargetTop: 10, bgHigh: 13.5 });
    // never a value from the other unit next to units=mmol
    for (const k of ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'] as const) expect(is[k]!).toBeLessThan(50);
  });

  describe('disabling the low-glucose alarm needs an explicit confirmation', () => {
    it.each([['alarmLow', 'f-al-low'], ['alarmUrgentLow', 'f-al-urgentLow']])('%s=false → warning (alert) + required checkbox; Continue is blocked until it is ticked', async (_k, id) => {
      const user = userEvent.setup();
      await toStep3(user, `unit-low-${id}`.slice(0, 30));
      await openSettings(user);
      expect(screen.queryByTestId('low-alarm-warning')).not.toBeInTheDocument();
      await user.click(el(id));
      const warning = await screen.findByTestId('low-alarm-warning');
      expect(warning).toHaveAttribute('role', 'alert');
      expect(warning).toHaveTextContent(/turning off a low-glucose alarm/i);
      const ack = within(warning).getByRole('checkbox', { name: /I understand the risk/i });
      expect(ack).not.toBeChecked();

      await user.click(screen.getByRole('button', { name: /continue/i }));
      expect(screen.queryByRole('heading', { name: 'Payment' })).not.toBeInTheDocument();
      expect(await screen.findByTestId('error-summary')).toHaveTextContent(/Confirm that you want to turn the low-glucose alarm off/);
      await waitFor(() => expect(ack).toHaveFocus());
      expect(ack).toHaveAttribute('aria-invalid', 'true');
      expect(ack).toHaveAccessibleDescription(/Confirm that you want to turn the low-glucose alarm off/);

      // keyboard only: Space ticks the checkbox, Enter in the form goes on
      await user.keyboard(' ');
      expect(ack).toBeChecked();
      await user.click(screen.getByRole('button', { name: /continue/i }));
      expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
    });

    it('sends alarmLow:false only after the confirmation, and turning the alarm back on drops the warning and the confirmation', async () => {
      const user = userEvent.setup();
      await toStep3(user, 'unit-low-back');
      await openSettings(user);
      await user.click(el('f-al-low'));
      await user.click(screen.getByRole('checkbox', { name: /I understand the risk/i }));
      await user.click(el('f-al-low')); // back on
      expect(screen.queryByTestId('low-alarm-warning')).not.toBeInTheDocument();
      await user.click(el('f-al-low')); // off again → asked again
      expect(screen.getByRole('checkbox', { name: /I understand the risk/i })).not.toBeChecked();
    });

    it('turning off a HIGH alarm needs no confirmation', async () => {
      const user = userEvent.setup();
      await toStep3(user, 'unit-high-off');
      await openSettings(user);
      await user.click(el('f-al-high'));
      expect(screen.queryByTestId('low-alarm-warning')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /continue/i }));
      expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
    });
  });

  it('client-side timeago rule: warn < urgent, with the Nightscout defaults 15 / 30 for an empty value', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-timeago');
    await openSettings(user);
    await setField(user, 'f-ta-warn-mins', '60'); // urgent is empty → default 30
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(errorOf('f-ta-warn-mins')).toMatch(/\(60 min\) must come before the urgent alarm \(30 min\)/);
    await waitFor(() => expect(el('f-ta-warn-mins')).toHaveFocus());
    await setField(user, 'f-ta-urgent-mins', '90');
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
  });

  it('client-side timeago rule: minutes outside 5–720 are rejected, a switched-off alarm is not compared', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-timeago-2');
    await openSettings(user);
    await setField(user, 'f-ta-warn-mins', '4');
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(errorOf('f-ta-warn-mins')).toMatch(/5 to 720/);
    await setField(user, 'f-ta-warn-mins', '60');
    await user.click(screen.getByRole('checkbox', { name: /Urgent alarm when data is stale/i })); // urgent off → no comparison
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
  });
});

/** the four `errors[].code` of 422 invalid_instance_settings, each in PL / EN / DE, shown at the right field */
const TEXT = {
  en: {
    out_of_range: /Urgent high must be between 6\.7 and 33\.3 mmol\/L/,
    wrong_units: /"High" looks like mg\/dL, but mmol\/L is selected/,
    threshold_order: /Thresholds must increase/,
    timeago_order: (w: number) => new RegExp(`stale-data warning \\(${w} min\\) must come before the urgent alarm \\(30 min\\)`),
  },
  pl: {
    out_of_range: /Wartość „Pilnie wysoko” musi mieścić się w przedziale 6\.7–33\.3 mmol\/L/,
    wrong_units: /Wartość „Wysoko” wygląda na mg\/dL, a wybrano mmol\/L/,
    threshold_order: /Progi muszą rosnąć/,
    timeago_order: (w: number) => new RegExp(`Ostrzeżenie o braku danych \\(${w} min\\) musi być wcześniej niż alarm pilny \\(30 min\\)`),
  },
  de: {
    out_of_range: /„Dringend hoch“ muss zwischen 6\.7 und 33\.3 mmol\/L liegen/,
    wrong_units: /„Hoch“ sieht nach mg\/dL aus, gewählt ist aber mmol\/L/,
    threshold_order: /Die Grenzwerte müssen aufsteigen/,
    timeago_order: (w: number) => new RegExp(`Die Warnung bei fehlenden Daten \\(${w} Min\\.\\) muss vor dem dringenden Alarm \\(30 Min\\.\\) kommen`),
  },
} as const;
const LANGS = ['en', 'pl', 'de'] as const;

describe.each(LANGS)('the four invalid_instance_settings codes – %s', (lang) => {
  it('client side: out_of_range + wrong_units + timeago_order each at its own field (mmol/L)', async () => {
    const user = userEvent.setup();
    await toStep3(user, `unit-codes-${lang}-a`);
    await openSettings(user);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    await setField(user, 'f-th-bgHigh', '40'); // 33.4–49 mmol/L: neither in the range nor a mg/dL value
    await setField(user, 'f-th-bgTargetTop', '180'); // ≥ 50 in mmol/L: that is mg/dL
    await setField(user, 'f-ta-warn-mins', '60');
    await setLang(lang);
    await user.click(submitBtn());
    expect(errorOf('f-th-bgHigh')).toMatch(TEXT[lang].out_of_range);
    expect(errorOf('f-th-bgTargetTop')).toMatch(TEXT[lang].wrong_units);
    expect(errorOf('f-ta-warn-mins')).toMatch(TEXT[lang].timeago_order(60));
    expect(screen.getByTestId('error-summary')).toBeInTheDocument();
    // the other thresholds stay clean
    expect(el('f-th-bgLow')).not.toHaveAttribute('aria-invalid');
  });

  it('client side: threshold_order at the first threshold (mg/dL)', async () => {
    const user = userEvent.setup();
    await toStep3(user, `unit-codes-${lang}-b`);
    await openSettings(user);
    await setField(user, 'f-th-bgLow', '90'); // ≥ "Low" 80
    await setLang(lang);
    await user.click(submitBtn());
    expect(errorOf('f-th-bgLow')).toMatch(TEXT[lang].threshold_order);
  });

  it('server side: 422 errors[].code → back to step 3, every message at the field named in errors[].field', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, router } = await toStep3(user, `unit-codes-${lang}-c`);
    await openSettings(user);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ })); // the messages quote the range of the selected unit
    await user.click(submitBtn());
    await screen.findByRole('heading', { name: 'Payment' });
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    let calls = 0;
    // the backend judges the request differently from the client: it answers 422 with all four codes
    api.checkout = () => {
      calls += 1;
      throw new ApiError(
        makeProblem('invalid_instance_settings', 422, 'Instance settings are not valid', {
          errors: [
            { field: 'instanceSettings.bgHigh', code: 'out_of_range', message: 'server text, never shown' },
            { field: 'instanceSettings.bgTargetTop', code: 'wrong_units', message: 'server text, never shown' },
            { field: 'instanceSettings.bgLow', code: 'threshold_order', message: 'server text, never shown' },
            { field: 'instanceSettings.alarmTimeagoWarn', code: 'timeago_order', message: 'server text, never shown' },
          ],
        }),
      );
    };
    await setLang(lang);
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    await screen.findByTestId('is-panel');
    expect(calls).toBe(1);
    expect(errorOf('f-th-bgHigh')).toMatch(TEXT[lang].out_of_range);
    expect(errorOf('f-th-bgTargetTop')).toMatch(TEXT[lang].wrong_units);
    expect(errorOf('f-th-bgLow')).toMatch(TEXT[lang].threshold_order);
    expect(errorOf('f-ta-warn-mins')).toMatch(TEXT[lang].timeago_order(15));
    expect(screen.getByTestId('error-summary')).toHaveTextContent(TEXT[lang].threshold_order);
    expect(document.body).not.toHaveTextContent('server text, never shown');
    await waitFor(() => expect(el('f-th-bgHigh')).toHaveFocus());
  });

  it('server side: an unknown code (or a field the UI has no control for) → generic translated alert on step 4, no redirect to step 3', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, router } = await toStep3(user, `unit-codes-${lang}-d`);
    await openSettings(user);
    await user.click(submitBtn());
    await screen.findByRole('heading', { name: 'Payment' });
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    api.checkout = () => {
      throw new ApiError(makeProblem('invalid_instance_settings', 422, 'x', { errors: [{ field: 'instanceSettings.language', code: 'something_new' }] }));
    };
    await setLang(lang);
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'invalid_instance_settings');
    expect(router.state.location.pathname).toBe('/order/4');
    expect(alert).not.toHaveTextContent(/problem_invalid|undefined/);
  });
});

describe('instance settings – a threshold left empty takes the Nightscout default (bgHigh 260 mg/dL = 14.4 mmol/L)', () => {
  it('empty fields show the default as placeholder AND as a visible hint (in the current unit, also after a unit switch)', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-def-hint');
    await openSettings(user);
    await setField(user, 'f-th-bgHigh', '');
    expect(el('f-th-bgHigh')).toHaveAttribute('placeholder', '260');
    expect(screen.getByTestId('th-default-bgHigh')).toHaveTextContent('Empty = Nightscout default: 260 mg/dL.');
    expect(el('f-th-bgHigh').getAttribute('aria-describedby')).toContain('f-th-bgHigh-default');
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    await setField(user, 'f-th-bgHigh', '');
    expect(el('f-th-bgHigh')).toHaveAttribute('placeholder', '14.4');
    expect(screen.getByTestId('th-default-bgHigh')).toHaveTextContent('Empty = Nightscout default: 14.4 mmol/L.');
    await user.type(el('f-th-bgHigh'), '20');
    expect(screen.queryByTestId('th-default-bgHigh')).not.toBeInTheDocument();
  });

  it('bgTargetTop = 16.6 mmol/L with bgHigh empty: threshold_order at bgHigh BEFORE any request (no 422), naming the default; typing bgHigh clears it', async () => {
    const user = userEvent.setup();
    const { api } = await toStep3(user, 'unit-def-order');
    let checkouts = 0;
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => (checkouts++, orig(req, key));
    await openSettings(user);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    await setField(user, 'f-th-bgHigh', '');
    await setField(user, 'f-th-bgTargetTop', '16.6');
    // visible at once (before pressing Continue), at the EMPTY field
    expect(errorOf('f-th-bgHigh')).toMatch(/Thresholds must increase, but High is 16\.6 mmol\/L and “Urgent high” is empty, so Nightscout would use its default 14\.4 mmol\/L\. Enter your own value for “Urgent high”/);
    await user.click(submitBtn());
    expect(screen.getByTestId('error-summary')).toHaveTextContent(/default 14\.4 mmol\/L/);
    expect(screen.getByRole('heading', { name: 'Set up your Nightscout' })).toBeInTheDocument();
    expect(checkouts).toBe(0);
    await waitFor(() => expect(el('f-th-bgHigh')).toHaveFocus());
    expect(el('f-th-bgLow')).not.toHaveAttribute('aria-invalid');
    await user.type(el('f-th-bgHigh'), '20');
    expect(el('f-th-bgHigh')).not.toHaveAttribute('aria-invalid');
    await user.click(submitBtn());
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
  });

  it('the same in mg/dL, and for bgLow / bgTargetBottom raised above a default that stays empty', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-def-mg');
    await openSettings(user);
    await setField(user, 'f-th-bgHigh', '');
    await setField(user, 'f-th-bgTargetTop', '280'); // default bgHigh 260 < 280
    expect(errorOf('f-th-bgHigh')).toMatch(/default 260 mg\/dL/);
    await setField(user, 'f-th-bgTargetTop', '180');
    expect(el('f-th-bgHigh')).not.toHaveAttribute('aria-invalid');
    await setField(user, 'f-th-bgTargetBottom', '');
    await setField(user, 'f-th-bgLow', '90'); // default bottom 80 < 90 → the empty one is "Low"
    expect(errorOf('f-th-bgTargetBottom')).toMatch(/Low” is empty.*default 80 mg\/dL/);
  });

  it('both fields typed (no default involved) keep the generic message at bgLow', async () => {
    const user = userEvent.setup();
    await toStep3(user, 'unit-def-both');
    await openSettings(user);
    await setField(user, 'f-th-bgLow', '90');
    await setField(user, 'f-th-bgTargetBottom', '80');
    await user.click(submitBtn());
    expect(errorOf('f-th-bgLow')).toMatch(/Thresholds must increase: urgent low/);
  });

  it.each([
    ['pl', /Progi muszą rosnąć, ale Wysoko wynosi 16\.6 mmol\/L, a pole „Pilnie wysoko” jest puste, więc Nightscout użyje swojej domyślnej wartości 14\.4 mmol\/L/],
    ['de', /Die Grenzwerte müssen aufsteigen, aber Hoch ist 16\.6 mmol\/L und „Dringend hoch“ ist leer, sodass Nightscout den Standardwert 14\.4 mmol\/L nutzen würde/],
  ] as const)('%s is translated', async (lang, text) => {
    const user = userEvent.setup();
    await toStep3(user, `unit-def-${lang}`);
    await openSettings(user);
    await user.click(screen.getByRole('radio', { name: /mmol\/L/ }));
    await setField(user, 'f-th-bgHigh', '');
    await setField(user, 'f-th-bgTargetTop', '16.6');
    await setLang(lang);
    expect(errorOf('f-th-bgHigh')).toMatch(text);
    await setLang('en');
  });
});
