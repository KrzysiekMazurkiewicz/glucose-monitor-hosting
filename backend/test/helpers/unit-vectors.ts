import { GLYCEMIA_DEFS, defaultThresholds, displayRange, reportBands, type GlucoseKey } from '../../src/domain/glycemia-defs.js';
import { MGDL_PER_MMOL, fromDisplay, toDisplay, type GlucoseUnit } from '../../src/domain/glucose-units.js';

const bounds = (key: GlucoseKey, units: GlucoseUnit) => {
  const r = displayRange(key, units);
  return [r.min, r.max];
};

/**
 * The shared vectors of the glycemia unit core (qa/contract/vectors/units.json), computed from the code. The file is generated, never edited
 * by hand; test/unit/glucose-units.test.ts fails when it differs from what this returns. The front reads the same file.
 */
export function buildUnitVectors() {
  const levels = Array.from({ length: 581 }, (_, i) => 20 + i);
  const grid = Array.from({ length: 434 }, (_, i) => (11 + i) / 10);
  const keys = (Object.keys(GLYCEMIA_DEFS) as (keyof typeof GLYCEMIA_DEFS)[]).filter((k): k is GlucoseKey => GLYCEMIA_DEFS[k].quantity === 'glucose');
  return {
    $comment: [
      'Shared vectors of the glycemia unit core. Canonical unit: whole mg/dL; a person sees mg/dL (whole) or mmol/L (one decimal).',
      'Generated from backend/src/domain/{glucose-units,glycemia-defs}.ts by backend/test/helpers/unit-vectors.ts; never edit by hand.',
      'backend/test/unit/glucose-units.test.ts fails when this file differs from the code; regenerate with',
      'UPDATE_UNIT_VECTORS=1 npx vitest run test/unit/glucose-units.test.ts (in backend/). The front tests read the same file.',
      'Rounding: canonical -> display round(x) (mg/dL) or round(x / mgdlPerMmol * 10) / 10 (mmol/L); display -> canonical round(x * mgdlPerMmol); ties away from zero.',
    ],
    mgdlPerMmol: MGDL_PER_MMOL,
    thresholds: { 'mg/dl': defaultThresholds('mg/dl'), mmol: defaultThresholds('mmol') },
    /** `toDisplay`: the mmol/L value of every whole mg/dL from `mgdlFrom` up (index 0 = mgdlFrom); the mg/dL display is the value itself */
    toDisplay: { mgdlFrom: levels[0], mmol: levels.map((v) => toDisplay(v, 'mmol')) },
    /** `fromDisplay`: the canonical mg/dL of every mmol/L value on the 0.1 grid from `mmolFrom` (index 0 = mmolFrom) */
    fromDisplay: { mmolFrom: grid[0], mmolStep: 0.1, mgdl: grid.map((m) => fromDisplay(m, 'mmol')) },
    /** a difference (delta, sensitivity) converts like a level, with the sign kept */
    deltas: [-100, -18, -9, -4, -1, 0, 1, 4, 9, 18, 100].map((mgdl) => ({ mgdl, mmol: toDisplay(mgdl, 'mmol') })),
    /** inclusive bounds of every glucose-valued field in both units (the display grid decides the mmol/L bounds) */
    ranges: Object.fromEntries(keys.map((k) => [k, { 'mg/dl': bounds(k, 'mg/dl'), mmol: bounds(k, 'mmol') }])),
    /** report bands as [from, to] on the display grid, null = open end */
    reportBands: Object.fromEntries((['mg/dl', 'mmol'] as const).map((u) => [u, reportBands(u).map((b) => ({ band: b.band, from: b.from, to: b.to }))])),
  };
}

/** Compact JSON: numbers in rows of 20, flat objects on one line. */
export function formatUnitVectors(v: unknown, ind = ''): string {
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'number' || x === null)) {
      const rows: string[] = [];
      for (let i = 0; i < v.length; i += 20) rows.push(v.slice(i, i + 20).map((x) => JSON.stringify(x)).join(', '));
      return rows.length <= 1 ? `[${rows[0] ?? ''}]` : `[\n${rows.map((r) => `${ind}  ${r}`).join(',\n')}\n${ind}]`;
    }
    const items = v.map((x) => (typeof x === 'string' ? JSON.stringify(x) : formatUnitVectors(x, `${ind}  `)));
    return `[\n${items.map((x) => `${ind}  ${x}`).join(',\n')}\n${ind}]`;
  }
  if (v && typeof v === 'object') {
    const e = Object.entries(v);
    const flat = (x: unknown) => x === null || typeof x !== 'object' || (Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number'));
    if (e.every(([, x]) => flat(x))) return `{ ${e.map(([k, x]) => `${JSON.stringify(k)}: ${JSON.stringify(x)}`).join(', ')} }`;
    return `{\n${e.map(([k, x]) => `${ind}  ${JSON.stringify(k)}: ${formatUnitVectors(x, `${ind}  `)}`).join(',\n')}\n${ind}}`;
  }
  return JSON.stringify(v);
}
