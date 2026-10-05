import { describe, expect, it } from 'vitest';
import type { ProfileInput, TherapyDto, TherapyProfileDto } from '@/api/types';
import { MMOL } from './model';
import { draftOf, validate, type Draft } from './therapyDraft';
import { therapyText } from './therapyText';

/*
 * The editor's draft is text (mmol/L with one decimal, mg/dL as whole numbers). The canonical profile (mg/dL for
 * sensitivity and targets) must never be rebuilt from that text unless the person changed the field.
 */

const S = therapyText('en');
const LANGS = ['en', 'pl'] as const;
const r1 = (v: number) => Math.round(v * 10) / 10;

const dto = (units: TherapyDto['units'], profile: TherapyProfileDto | null): TherapyDto => ({
  subscriptionId: 'sub', units, timeZone: 'Europe/Warsaw', readTherapy: true, profile, profileAt: null, loop: null, loopSeenAt: null,
  profileEditable: true, profileEdit: null, days: [], avg: null, basalSource: null,
});

/** what a profile left as it is has to become in the request */
const bodyOf = (p: TherapyProfileDto): ProfileInput => structuredClone({
  name: p.name,
  dia: p.dia!,
  basal: p.basal,
  carbRatio: p.carbRatio,
  sens: p.sens,
  targets: p.targetLow.map((l, i) => ({ min: l.min, low: l.value, high: p.targetHigh[i]!.value })),
});

/** the Save button: the draft the editor opened with (after `edit`), validated */
function save(units: TherapyDto['units'], p: TherapyProfileDto | null, lang: string, edit?: (d: Draft) => void) {
  const d = draftOf(dto(units, p), lang);
  edit?.(d);
  return { d, ...validate(d, units === 'mmol', S, lang) };
}

/** values that the text of the editor does not carry back: 100 → 5.6 → 101, 120 → 6.7 → 121, 50 → 2.8 → 50.4, 10.25 → 10.3 */
const MMOL_SIMPLE: TherapyProfileDto = {
  name: 'Dzień', units: 'mmol', timezone: 'Europe/Warsaw', dia: 5.5, startDate: null,
  basal: [{ min: 0, value: 0.125 }],
  carbRatio: [{ min: 0, value: 10.25 }],
  sens: [{ min: 0, value: 50 }],
  targetLow: [{ min: 0, value: 100 }],
  targetHigh: [{ min: 0, value: 120 }],
};

/** several blocks and numbers with more digits than the editor shows (DIA 5.25 → 5.3, basal 0.0625 → 0.063, ISF 45.55 → 2.5) */
const MMOL_RICH: TherapyProfileDto = {
  name: 'Noc', units: 'mmol', timezone: 'Europe/Warsaw', dia: 5.25, startDate: null,
  basal: [{ min: 0, value: 0.125 }, { min: 360, value: 0.0625 }, { min: 720, value: 0.8125 }, { min: 1320, value: 0.55 }],
  carbRatio: [{ min: 0, value: 10.25 }, { min: 660, value: 8.75 }, { min: 1080, value: 12 }],
  sens: [{ min: 0, value: 50 }, { min: 420, value: 45.55 }, { min: 1080, value: 38 }],
  targetLow: [{ min: 0, value: 100 }, { min: 600, value: 85 }, { min: 1380, value: 110 }],
  targetHigh: [{ min: 0, value: 120 }, { min: 600, value: 95 }, { min: 1380, value: 130 }],
};

const MGDL_SIMPLE: TherapyProfileDto = {
  name: 'Dzień', units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5, startDate: null,
  basal: [{ min: 0, value: 0.6 }],
  carbRatio: [{ min: 0, value: 10 }],
  sens: [{ min: 0, value: 45.5 }],
  targetLow: [{ min: 0, value: 99 }],
  targetHigh: [{ min: 0, value: 120 }],
};

const MGDL_RICH: TherapyProfileDto = {
  name: 'Noc', units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5.25, startDate: null,
  basal: [{ min: 0, value: 0.125 }, { min: 360, value: 0.0625 }],
  carbRatio: [{ min: 0, value: 10.25 }, { min: 660, value: 8.75 }],
  sens: [{ min: 0, value: 45.5 }, { min: 420, value: 40.25 }, { min: 1080, value: 52.45 }],
  targetLow: [{ min: 0, value: 99 }, { min: 600, value: 85.5 }],
  targetHigh: [{ min: 0, value: 120 }, { min: 600, value: 99.5 }],
};

describe('therapy draft: Save without editing returns the profile exactly as it came', () => {
  it.each(LANGS)('mmol/L (%s): targets 100–120, ISF 50, carb ratio 10.25, basal 0.125, DIA 5.5', (lang) => {
    const r = save('mmol', MMOL_SIMPLE, lang);
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(bodyOf(MMOL_SIMPLE));
  });

  it.each(LANGS)('mmol/L (%s): several blocks, numbers with more digits than the editor shows', (lang) => {
    const r = save('mmol', MMOL_RICH, lang);
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(bodyOf(MMOL_RICH));
  });

  it.each(LANGS)('mg/dL (%s): ISF 45.5 and target 99 stay as they are', (lang) => {
    const r = save('mg/dl', MGDL_SIMPLE, lang);
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(bodyOf(MGDL_SIMPLE));
  });

  it.each(LANGS)('mg/dL (%s): fractions of ISF, targets, carb ratio, basal and DIA stay as they are', (lang) => {
    const r = save('mg/dl', MGDL_RICH, lang);
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(bodyOf(MGDL_RICH));
  });

  it('what the person sees is still the rounded number', () => {
    const d = draftOf(dto('mmol', MMOL_SIMPLE), 'pl');
    expect([d.targets[0]!.lo, d.targets[0]!.hi, d.sens[0]!.v, d.ratio[0]!.v, d.basal[0]!.v, d.dia]).toEqual(['5,6', '6,7', '2,8', '10,3', '0,125', '5,5']);
    const g = draftOf(dto('mg/dl', MGDL_SIMPLE), 'en');
    expect([g.targets[0]!.lo, g.sens[0]!.v]).toEqual(['99', '46']);
  });
});

describe('therapy draft: a changed field changes only that field', () => {
  const cases: { name: string; units: TherapyDto['units']; p: TherapyProfileDto; edit: (d: Draft) => void; expected: (b: ProfileInput) => void }[] = [
    { name: 'mmol/L: lower target 5,5', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.targets[0]!.lo = '5,5'; }, expected: (b) => { b.targets[0]!.low = Math.round(5.5 * MMOL); } },
    { name: 'mmol/L: upper target 7', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.targets[1]!.hi = '7'; }, expected: (b) => { b.targets[1]!.high = Math.round(7 * MMOL); } },
    { name: 'mmol/L: ISF 2,5', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.sens[1]!.v = '2,5'; }, expected: (b) => { b.sens[1]!.value = r1(2.5 * MMOL); } },
    { name: 'mmol/L: carb ratio 9', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.ratio[0]!.v = '9'; }, expected: (b) => { b.carbRatio[0]!.value = 9; } },
    { name: 'mmol/L: basal 0,2', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.basal[2]!.v = '0,2'; }, expected: (b) => { b.basal[2]!.value = 0.2; } },
    { name: 'mmol/L: DIA 6', units: 'mmol', p: MMOL_RICH, edit: (d) => { d.dia = '6'; }, expected: (b) => { b.dia = 6; } },
    { name: 'mg/dL: lower target 95', units: 'mg/dl', p: MGDL_RICH, edit: (d) => { d.targets[1]!.lo = '95'; }, expected: (b) => { b.targets[1]!.low = 95; } },
    { name: 'mg/dL: ISF 48', units: 'mg/dl', p: MGDL_RICH, edit: (d) => { d.sens[0]!.v = '48'; }, expected: (b) => { b.sens[0]!.value = 48; } },
    { name: 'mg/dL: ISF typed with a fraction is rounded to one decimal as before', units: 'mg/dl', p: MGDL_RICH, edit: (d) => { d.sens[1]!.v = '41,26'; }, expected: (b) => { b.sens[1]!.value = 41.3; } },
  ];

  it.each(cases)('$name', ({ units, p, edit, expected }) => {
    const r = save(units, p, 'en', edit);
    expect(r.errors).toEqual({});
    const want = bodyOf(p);
    expected(want);
    expect(r.body).toEqual(want);
  });

  it('a field edited back to the text it was shown with is untouched again', () => {
    const d = draftOf(dto('mmol', MMOL_SIMPLE), 'en');
    const shown = d.targets[0]!.lo;
    d.targets[0]!.lo = '5.5';
    d.targets[0]!.lo = shown;
    const r = validate(d, true, S, 'en');
    expect(r.body).toEqual(bodyOf(MMOL_SIMPLE));
  });

  it('moving a row to another time keeps the exact value of that row', () => {
    const r = save('mmol', MMOL_RICH, 'en', (d) => {
      d.sens[1] = { ...d.sens[1]!, min: 480 };
      d.targets[1] = { ...d.targets[1]!, min: 540 };
    });
    const want = bodyOf(MMOL_RICH);
    want.sens[1]!.min = 480;
    want.targets[1]!.min = 540;
    expect(r.body).toEqual(want);
  });

  it('removing a row leaves the others with their exact values', () => {
    const r = save('mmol', MMOL_RICH, 'en', (d) => {
      d.sens.splice(1, 1);
      d.targets.splice(1, 1);
    });
    const want = bodyOf(MMOL_RICH);
    want.sens.splice(1, 1);
    want.targets.splice(1, 1);
    expect(r.body).toEqual(want);
  });
});

describe('therapy draft: a row without origin (typed from scratch, or no profile yet) is parsed like before', () => {
  it('mmol/L', () => {
    const r = save('mmol', MMOL_SIMPLE, 'pl', (d) => {
      d.basal.push({ min: 1380, v: '0,4' });
      d.ratio.push({ min: 1380, v: '9' });
      d.sens.push({ min: 1380, v: '2,8' });
      d.targets.push({ min: 1380, lo: '5,5', hi: '6,7' });
    });
    const want = bodyOf(MMOL_SIMPLE);
    want.basal.push({ min: 1380, value: 0.4 });
    want.carbRatio.push({ min: 1380, value: 9 });
    want.sens.push({ min: 1380, value: r1(2.8 * MMOL) });
    want.targets.push({ min: 1380, low: Math.round(5.5 * MMOL), high: Math.round(6.7 * MMOL) });
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(want);
  });

  it('mg/dL', () => {
    const r = save('mg/dl', MGDL_SIMPLE, 'en', (d) => {
      d.sens.push({ min: 1380, v: '46' });
      d.targets.push({ min: 1380, lo: '100', hi: '130' });
    });
    const want = bodyOf(MGDL_SIMPLE);
    want.sens.push({ min: 1380, value: 46 });
    want.targets.push({ min: 1380, low: 100, high: 130 });
    expect(r.body).toEqual(want);
  });

  it('without a profile the editor starts from defaults that are parsed like any typed text', () => {
    const r = save('mmol', null, 'en');
    expect(r.errors).toEqual({});
    expect(r.body).toEqual({
      name: expect.any(String), dia: 5,
      basal: [{ min: 0, value: 0.5 }], carbRatio: [{ min: 0, value: 10 }], sens: [{ min: 0, value: r1(2.8 * MMOL) }],
      targets: [{ min: 0, low: Math.round(5.5 * MMOL), high: Math.round(6.7 * MMOL) }],
    });
  });
});

describe('therapy draft: a row copied with "Add a time" is a copy – the same values as the row it copies', () => {
  it('two rows with the same text have the same value in the body (a re-parse of the text would differ)', () => {
    // the copies are made as the editor does: { ...row, min }
    const r = save('mg/dl', MGDL_RICH, 'en', (d) => {
      d.basal.push({ ...d.basal[1]!, min: 720 }); // 0.0625, shown 0.063
      d.ratio.push({ ...d.ratio[1]!, min: 1080 }); // 8.75, shown 8.8
      d.sens.push({ ...d.sens[2]!, min: 1140 }); // 52.45, shown 52
      d.targets.push({ ...d.targets[1]!, min: 1380 }); // 85.5–99.5, shown 86–100
    });
    const want = bodyOf(MGDL_RICH);
    want.basal.push({ min: 720, value: 0.0625 });
    want.carbRatio.push({ min: 1080, value: 8.75 });
    want.sens.push({ min: 1140, value: 52.45 });
    want.targets.push({ min: 1380, low: 85.5, high: 99.5 });
    expect(r.errors).toEqual({});
    expect(r.body).toEqual(want);
  });

  it('a copy whose text is changed is parsed, the row it was copied from keeps its exact value', () => {
    const r = save('mmol', MMOL_RICH, 'en', (d) => {
      d.sens.push({ ...d.sens[1]!, min: 1140 });
      d.sens[3]!.v = '2,6';
    });
    const want = bodyOf(MMOL_RICH);
    want.sens.push({ min: 1140, value: r1(2.6 * MMOL) });
    expect(r.body).toEqual(want);
  });
});

describe('therapy draft: validation stays as it was', () => {
  it('text that is not a number, out of range, in the wrong order or an upper target below the lower one is refused', () => {
    const r = save('mmol', MMOL_RICH, 'en', (d) => {
      d.dia = 'abc';
      d.basal[1]!.v = '16';
      d.sens[1] = { ...d.sens[1]!, min: 0 };
      d.targets[0]!.hi = '5,0';
    });
    expect(r.body).toBeNull();
    expect(r.errors).toMatchObject({
      dia: S.errNumber,
      'basal.1': 'Allowed 0–15',
      'sens.1.min': S.errOrder,
      'targets.0.hi': S.errTarget,
    });
  });

  it('an untouched value that the text puts out of range is refused, as before', () => {
    const p: TherapyProfileDto = { ...MGDL_SIMPLE, targetLow: [{ min: 0, value: 55 }] };
    const r = save('mg/dl', p, 'en');
    expect(r.body).toBeNull();
    expect(r.errors['targets.0.lo']).toBe('Allowed 60–270');
  });

  it('a lower target kept as it came cannot end up above an upper one typed with the same text', () => {
    // 98 mg/dL is shown as 5.4 mmol/L; typing 5,4 as the upper target means 97 mg/dL, below the 98 that would be sent
    const p: TherapyProfileDto = { ...MMOL_SIMPLE, targetLow: [{ min: 0, value: 98 }], targetHigh: [{ min: 0, value: 125 }] };
    const r = save('mmol', p, 'en', (d) => { d.targets[0]!.hi = '5,4'; });
    expect(r.body).toBeNull();
    expect(r.errors).toEqual({ 'targets.0.hi': S.errTarget });
  });
});

/*
 * What the server accepts (canonical units): basal 0–15, carb ratio 1–150, ISF 5–600, targets 60–270, DIA 2–10.
 * The text of the editor is rounded, so a value just outside can be shown as a text just inside. No new refusals:
 * the text check decides as before, and such an exact value is not sent as it came – the parsed text goes.
 */
type Units = TherapyDto['units'];
type Field = 'basal' | 'ratio' | 'sens' | 'low' | 'high' | 'dia';
const LIMITS: Record<Field, [number, number]> = { basal: [0, 15], ratio: [1, 150], sens: [5, 600], low: [60, 270], high: [60, 270], dia: [2, 10] };

/** the one-block profile of the unit with one field set */
function withField(units: Units, field: Field, v: number): TherapyProfileDto {
  const p = structuredClone(units === 'mmol' ? MMOL_SIMPLE : MGDL_SIMPLE);
  if (field === 'basal') p.basal[0]!.value = v;
  else if (field === 'ratio') p.carbRatio[0]!.value = v;
  else if (field === 'sens') p.sens[0]!.value = v;
  else if (field === 'low') p.targetLow[0]!.value = v;
  else if (field === 'high') p.targetHigh[0]!.value = v;
  else p.dia = v;
  return p;
}
const shownOf = (d: Draft, field: Field) => ({ basal: d.basal[0]!.v, ratio: d.ratio[0]!.v, sens: d.sens[0]!.v, low: d.targets[0]!.lo, high: d.targets[0]!.hi, dia: d.dia })[field];
const sentOf = (b: ProfileInput, field: Field) => ({ basal: b.basal[0]!.value, ratio: b.carbRatio[0]!.value, sens: b.sens[0]!.value, low: b.targets[0]!.low, high: b.targets[0]!.high, dia: b.dia })[field];

describe('therapy draft: values at the edge of what the server accepts', () => {
  const edges: { units: Units; field: Field; value: number; shown: string; sent: number }[] = [
    // the exact value is outside, its text is inside: the parsed text goes (as before)
    { units: 'mg/dl', field: 'sens', value: 4.8, shown: '5', sent: 5 },
    { units: 'mg/dl', field: 'sens', value: 600.4, shown: '600', sent: 600 },
    { units: 'mg/dl', field: 'low', value: 59.5, shown: '60', sent: 60 },
    { units: 'mg/dl', field: 'high', value: 270.4, shown: '270', sent: 270 },
    { units: 'mg/dl', field: 'basal', value: 15.0004, shown: '15', sent: 15 },
    { units: 'mg/dl', field: 'ratio', value: 0.96, shown: '1', sent: 1 },
    { units: 'mg/dl', field: 'ratio', value: 150.04, shown: '150', sent: 150 },
    { units: 'mg/dl', field: 'dia', value: 1.96, shown: '2', sent: 2 },
    { units: 'mg/dl', field: 'dia', value: 10.04, shown: '10', sent: 10 },
    { units: 'mmol', field: 'sens', value: 4.8, shown: '0.3', sent: r1(0.3 * MMOL) },
    { units: 'mmol', field: 'sens', value: 600.4, shown: '33.3', sent: r1(33.3 * MMOL) },
    // the exact value is inside (same text): it goes exactly
    { units: 'mg/dl', field: 'sens', value: 5.4, shown: '5', sent: 5.4 },
    { units: 'mg/dl', field: 'sens', value: 599.6, shown: '600', sent: 599.6 },
    { units: 'mg/dl', field: 'low', value: 60.4, shown: '60', sent: 60.4 },
    { units: 'mg/dl', field: 'high', value: 269.6, shown: '270', sent: 269.6 },
    { units: 'mg/dl', field: 'basal', value: 14.9996, shown: '15', sent: 14.9996 },
    { units: 'mg/dl', field: 'ratio', value: 1.04, shown: '1', sent: 1.04 },
    { units: 'mg/dl', field: 'ratio', value: 149.96, shown: '150', sent: 149.96 },
    { units: 'mg/dl', field: 'dia', value: 2.04, shown: '2', sent: 2.04 },
    { units: 'mg/dl', field: 'dia', value: 9.96, shown: '10', sent: 9.96 },
    { units: 'mmol', field: 'sens', value: 5, shown: '0.3', sent: 5 },
    { units: 'mmol', field: 'sens', value: 600, shown: '33.3', sent: 600 },
  ];

  it.each(edges)('$units $field $value is shown as "$shown" and sent as $sent', ({ units, field, value, shown, sent }) => {
    const d = draftOf(dto(units, withField(units, field, value)), 'en');
    expect(shownOf(d, field)).toBe(shown);
    const r = validate(d, units === 'mmol', S, 'en');
    expect(r.errors).toEqual({});
    expect(sentOf(r.body!, field)).toBe(sent);
  });

  it.each(['mg/dl', 'mmol'] as const)('%s: the refusals are exactly those of the text check, and nothing outside the server range is ever sent', (units) => {
    const f = (field: Field) => (units === 'mmol' && (field === 'sens' || field === 'low' || field === 'high') ? MMOL : 1);
    const around = (b: number) => [-0.6, -0.4, -0.04, -0.0004, 0, 0.0004, 0.04, 0.4, 0.6].map((x) => b + x).filter((x) => x >= 0);
    for (const field of Object.keys(LIMITS) as Field[]) {
      const [lo, hi] = LIMITS[field];
      // a lower target is probed at the lower edge only and an upper one at the upper edge (the other end would only test the order of the two)
      const values = field === 'low' ? around(lo) : field === 'high' ? around(hi) : [...around(lo), ...around(hi)];
      for (const v of values) {
        const label = `${units} ${field} ${v}`;
        const d = draftOf(dto(units, withField(units, field, v)), 'en');
        const text = Number(shownOf(d, field));
        const textInside = text >= lo / f(field) && text <= hi / f(field);
        const r = validate(d, units === 'mmol', S, 'en');
        expect(r.body === null, label).toBe(!textInside);
        if (!r.body) continue;
        const sent = sentOf(r.body, field);
        const parsed = field === 'sens' ? r1(text * f(field)) : field === 'low' || field === 'high' ? Math.round(text * f(field)) : text;
        expect(sent, label).toBe(v >= lo && v <= hi ? v : parsed);
        expect(sent >= lo && sent <= hi, label).toBe(true);
      }
    }
  });
});
