import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MGDL_PER_MMOL } from '@/api/medsRules';
import { MMOL } from '@/features/account/live/model';
import { MGDL_PER_MMOL as MARKET_MGDL_PER_MMOL } from '@/features/landing/market';
import { MMOL_TO_MGDL, MMOL_TO_MGDL_LEGACY } from './instanceSettings';

/*
 * The mg/dL ↔ mmol/L constant is defined in lib/instanceSettings.ts and nowhere else: MMOL_TO_MGDL (18.01559, Nightscout and the backend) and,
 * until the owner decides the switch, MMOL_TO_MGDL_LEGACY (18.016) of the panel screens. A new copy of either number fails here.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && path !== SELF) out.push(path);
  }
  return out;
}

/** the code without its comments (good enough here: a `//` inside a string only hides that string from the search) */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const isTest = (path: string) => /\.test\.tsx?$/.test(path);

/** every number 18.0… written in the code, as `file: line` */
function literals(paths: string[]): string[] {
  return paths.flatMap((path) =>
    code(readFileSync(path, 'utf8'))
      .split('\n')
      .filter((line) => /\b18\.0\d+/.test(line))
      .map((line) => `${relative(SRC, path)}: ${line.trim()}`),
  );
}

describe('the mmol/L constant', () => {
  it('is written in lib/instanceSettings.ts only, once per value: 18.01559 and the legacy 18.016', () => {
    expect(literals(sources(SRC).filter((p) => !isTest(p)))).toEqual([
      'lib/instanceSettings.ts: export const MMOL_TO_MGDL = 18.01559;',
      'lib/instanceSettings.ts: export const MMOL_TO_MGDL_LEGACY = 18.016;',
    ]);
  });

  it('18.016 is not written in any test either (they convert with the constants)', () => {
    expect(sources(SRC).filter(isTest).filter((p) => /\b18\.016\b/.test(code(readFileSync(p, 'utf8'))))).toEqual([]);
  });

  it('the screens take it from there', () => {
    expect(MARKET_MGDL_PER_MMOL).toBe(MMOL_TO_MGDL);
    expect(MMOL).toBe(MMOL_TO_MGDL_LEGACY);
    expect(MGDL_PER_MMOL).toBe(MMOL_TO_MGDL_LEGACY);
  });

  it('dividing by a rounded 18 is left only where it was before the owner\'s decision (teacher view and shared view, alarms, modes)', () => {
    const rounded = sources(SRC)
      .filter((p) => !isTest(p))
      .filter((p) => /[/*]\s*18\b(?!\.)/.test(code(readFileSync(p, 'utf8'))))
      .map((p) => relative(SRC, p))
      .sort();
    expect(rounded).toEqual(['features/account/live/AlertsPage.tsx', 'features/account/live/TeacherPage.tsx', 'features/account/live/modesModel.ts']);
  });
});
