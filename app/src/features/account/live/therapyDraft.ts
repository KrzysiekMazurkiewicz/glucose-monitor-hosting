import type { ProfileBlockDto, ProfileInput, TherapyDto } from '@/api/types';
import { config } from '@/config';
import { MMOL } from './model';
import { fill } from './text';
import type { therapyText } from './therapyText';

/*
 * The therapy profile editor shows rounded text (mmol/L with one decimal, mg/dL as whole numbers) and the profile goes
 * on to Nightscout, so a number the person did not change must not be rebuilt from that text (100 mg/dL is "5,6"
 * mmol/L, which would come back as 101). Every field keeps the exact value from the API and the text it was shown with:
 * a field still showing that text is sent as that exact value (when the server accepts it), a changed one is parsed
 * and converted. A row copied with "Add a time" is a copy of the row and of its origin.
 */

/** the exact value that came from the API (mg/dL for sensitivity and targets) and the text the editor showed for it */
export interface Origin { value: number; shown: string }
export type Row = { min: number; v: string; origin?: Origin };
export type TRow = { min: number; lo: string; hi: string; loOrigin?: Origin; hiOrigin?: Origin };
export interface Draft { name: string; dia: string; diaOrigin?: Origin; basal: Row[]; ratio: Row[]; sens: Row[]; targets: TRow[] }

export const parse = (s: string): number | null => {
  const v = s.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
};

export function draftOf(t: TherapyDto, lang: string): Draft {
  const p = t.profile;
  const mmol = t.units === 'mmol';
  const nf = (n: number, d: number) => new Intl.NumberFormat(lang, { maximumFractionDigits: d, useGrouping: false }).format(n);
  const g = (v: number) => (mmol ? nf(v / MMOL, 1) : nf(Math.round(v), 0));
  const originOf = (value: number, f: (v: number) => string): Origin => ({ value, shown: f(value) });
  const rows = (b: ProfileBlockDto[] | undefined, def: string, f: (v: number) => string) => (b?.length ? b.map((x) => { const origin = originOf(x.value, f); return { min: x.min, v: origin.shown, origin }; }) : [{ min: 0, v: def }]);
  const highAt = (min: number) => [...(p?.targetHigh ?? [])].reverse().find((h) => h.min <= min) ?? p?.targetHigh[0];
  const diaOrigin = typeof p?.dia === 'number' ? originOf(p.dia, (v) => nf(v, 1)) : undefined;
  return {
    name: p?.name ?? config.brand,
    dia: diaOrigin?.shown ?? nf(5, 1),
    diaOrigin,
    basal: rows(p?.basal, nf(0.5, 2), (v) => nf(v, 3)),
    ratio: rows(p?.carbRatio, '10', (v) => nf(v, 1)),
    sens: rows(p?.sens, mmol ? nf(2.8, 1) : '50', g),
    targets: p?.targetLow.length
      ? p.targetLow.map((l) => {
        const loOrigin = originOf(l.value, g);
        const hiOrigin = originOf(highAt(l.min)?.value ?? l.value, g);
        return { min: l.min, lo: loOrigin.shown, hi: hiOrigin.shown, loOrigin, hiOrigin };
      })
      : [{ min: 0, lo: mmol ? nf(5.5, 1) : '100', hi: mmol ? nf(6.7, 1) : '120' }],
  };
}

export type Errors = Record<string, string>;

export function validate(d: Draft, mmol: boolean, S: ReturnType<typeof therapyText>, lang: string): { errors: Errors; body: ProfileInput | null } {
  const errors: Errors = {};
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const k = mmol ? MMOL : 1;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  /**
   * a field still showing the text it was opened with is the exact value from the API, a changed one is the parsed text;
   * an exact value outside what the server accepts (lo..hi, canonical units) is not sent as it came: no new refusals
   */
  const keep = (text: string, o: Origin | undefined, parsed: number, lo: number, hi: number) => (o && text === o.shown && o.value >= lo && o.value <= hi ? o.value : parsed);
  const range = (key: string, s: string, lo: number, hi: number): number | null => {
    const v = parse(s);
    if (v === null) errors[key] = S.errNumber;
    else if (v < lo || v > hi) errors[key] = fill(S.errRange, { min: nf.format(lo), max: nf.format(hi) });
    else return v;
    return null;
  };
  const order = (key: string, list: { min: number }[]) => list.forEach((r, i) => { if (i && r.min <= list[i - 1]!.min) errors[`${key}.${i}.min`] = S.errOrder; });
  const dia = range('dia', d.dia, 2, 10);
  // lo..hi in canonical units (what the server accepts); the typed text is in the person's units, `f` converts
  const blocks = (key: string, list: Row[], lo: number, hi: number, f = 1, round = (v: number) => v) => {
    order(key, list);
    return list.map((r, i) => ({ min: r.min, value: keep(r.v, r.origin, round((range(`${key}.${i}`, r.v, lo / f, hi / f) ?? 0) * f), lo, hi) }));
  };
  const basal = blocks('basal', d.basal, 0, 15);
  const carbRatio = blocks('ratio', d.ratio, 1, 150);
  const sens = blocks('sens', d.sens, 5, 600, k, r1);
  order('targets', d.targets);
  const targets = d.targets.map((r, i) => {
    const low = range(`targets.${i}.lo`, r.lo, 60 / k, 270 / k);
    const high = range(`targets.${i}.hi`, r.hi, 60 / k, 270 / k);
    const lowV = keep(r.lo, r.loOrigin, Math.round((low ?? 0) * k), 60, 270);
    const highV = keep(r.hi, r.hiOrigin, Math.round((high ?? 0) * k), 60, 270);
    // also as they are sent: one kept as it came and one typed with the same text can end up the other way round
    if (low !== null && high !== null && (high < low || highV < lowV)) errors[`targets.${i}.hi`] = S.errTarget;
    return { min: r.min, low: lowV, high: highV };
  });
  if (Object.keys(errors).length) return { errors, body: null };
  return { errors, body: { name: d.name.trim() || config.brand, dia: keep(d.dia, d.diaOrigin, dia!, 2, 10), basal, carbRatio, sens, targets } };
}
