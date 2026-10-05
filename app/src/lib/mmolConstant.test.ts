import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MGDL_PER_MMOL } from '@/api/medsRules';
import { MMOL } from '@/features/account/live/model';
import { MGDL_PER_MMOL as MARKET_MGDL_PER_MMOL } from '@/features/landing/market';
import { MMOL_TO_MGDL, MMOL_TO_MGDL_LEGACY } from './instanceSettings';

/*
 * The older constant of the panel screens, 18.016, is written once: MMOL_TO_MGDL_LEGACY in lib/instanceSettings.ts, until the owner decides the
 * switch to the Nightscout one (18.01559). A new copy of 18.016 in the app fails here. Where 18.01559 may be written is not this file's rule: the
 * units plan moves it to its own layer, whose counter (lib/glucose, UF1) keeps every raw factor in one place.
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
/** a test or a test helper (src/test): not the app's code, and free to quote the numbers */
const isTest = (path: string) => /\.test\.tsx?$/.test(path) || relative(SRC, path).split(sep)[0] === 'test';

/** every line of the app's code (tests aside) that writes 18.016, as `file: line` */
function legacyLiterals(): string[] {
  return sources(SRC)
    .filter((path) => !isTest(path))
    .flatMap((path) =>
      code(readFileSync(path, 'utf8'))
        .split('\n')
        .filter((line) => /\b18\.016(?!\d)/.test(line))
        .map((line) => `${relative(SRC, path)}: ${line.trim()}`),
    );
}

describe('the mmol/L constant', () => {
  it('the legacy 18.016 is written in lib/instanceSettings.ts only (MMOL_TO_MGDL_LEGACY)', () => {
    expect(legacyLiterals()).toEqual(['lib/instanceSettings.ts: export const MMOL_TO_MGDL_LEGACY = 18.016;']);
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
