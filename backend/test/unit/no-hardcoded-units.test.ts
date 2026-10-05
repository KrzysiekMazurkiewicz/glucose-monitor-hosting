import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findHits, type Hit, type UnitRule } from '../helpers/units-scan.js';

/*
 * Static ratchet for the glycemia units: the places in backend/src that still carry what belongs to src/domain/glucose-units.ts
 * (the conversion factor, the unit of a person read from settings) or to the i18n layer (the labels "mg/dL" and "mmol/L").
 * Comments are not counted. A file may not get more of them (a new one fails), and the table below must follow every drop, so each
 * later step of the units plan moves the counter towards zero. The counter starts at 30; a step lowers the numbers it cleans.
 */

const BACKEND = new URL('../..', import.meta.url).pathname;
const SRC = join(BACKEND, 'src');
const RULES: UnitRule[] = ['rawFactor', 'factorSymbol', 'unitLabel', 'unitsRead'];

/** Where a rule is allowed for good (paths relative to backend/; a trailing slash is a directory). */
const PERMANENT: Record<UnitRule, string[]> = {
  rawFactor: ['src/domain/glucose-units.ts'],
  factorSymbol: ['src/domain/glucose-units.ts'],
  unitLabel: ['src/domain/glucose-units.ts', 'src/domain/glycemia-defs.ts', 'src/i18n/', 'src/services/ns-settings.ts'], // ns-settings: the Nightscout protocol and its 422 texts
  unitsRead: ['src/domain/glucose-units.ts'],
};

/** What is left to clean up, per file and rule. Only ever lower these numbers. */
const TO_CLEAN: Record<string, Partial<Record<UnitRule, number>>> = {
  'src/services/alerts.ts': { unitLabel: 6, unitsRead: 2 },
  'src/services/customer.ts': { unitsRead: 4 },
  'src/services/glucose.ts': { factorSymbol: 2, unitsRead: 2 },
  'src/services/journal.ts': { unitsRead: 2 },
  'src/services/meds.ts': { factorSymbol: 2 },
  'src/services/school.ts': { unitsRead: 2 },
  'src/services/share.ts': { unitsRead: 2 },
  'src/services/shifts.ts': { unitLabel: 2, unitsRead: 2 },
  'src/services/therapy.ts': { unitsRead: 2 },
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const permanent = (file: string, rule: UnitRule) => PERMANENT[rule].some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

function scanSrc() {
  const files = new Map<string, { hits: Hit[]; clean: boolean }>();
  for (const path of walk(SRC)) files.set(relative(BACKEND, path).split(sep).join('/'), findHits(readFileSync(path, 'utf8')));
  return files;
}

describe('glycemia units are not hardcoded outside their layers', () => {
  const files = scanSrc();

  it('every file stays within its allowance, and the allowances only go down', () => {
    const problems: string[] = [];
    for (const file of new Set([...files.keys(), ...Object.keys(TO_CLEAN)])) {
      for (const rule of RULES) {
        if (permanent(file, rule)) continue;
        const hits = (files.get(file)?.hits ?? []).filter((h) => h.rule === rule);
        const allowed = TO_CLEAN[file]?.[rule] ?? 0;
        if (hits.length > allowed) problems.push(`${file}: ${rule} ${hits.length} > ${allowed} allowed; new: ${hits.map((h) => `line ${h.line} "${h.text}"`).join(' | ')}`);
        if (hits.length < allowed) problems.push(`${file}: ${rule} is down to ${hits.length}; lower its allowance in TO_CLEAN (was ${allowed})`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the conversion factor is held by glucose-units.ts alone', () => {
    const holders = [...files].filter(([, f]) => f.hits.some((h) => h.rule === 'rawFactor')).map(([file]) => file);
    expect(holders).toEqual(['src/domain/glucose-units.ts']);
  });

  it('the scanner keeps track of every file (an unterminated string, template or comment means it is lost)', () => {
    expect([...files].filter(([, f]) => !f.clean).map(([file]) => file)).toEqual([]);
  });
});

describe('the scanner itself (planted violations)', () => {
  const count = (src: string) => {
    const { hits, clean } = findHits(src);
    const n = Object.fromEntries(RULES.map((r) => [r, hits.filter((h) => h.rule === r).length])) as Record<UnitRule, number>;
    return { ...n, clean };
  };
  const only = (rule: UnitRule, n: number) => ({ rawFactor: 0, factorSymbol: 0, unitLabel: 0, unitsRead: 0, [rule]: n, clean: true });

  it('finds a raw factor: as a divisor or multiplier, and as any 18.0x literal', () => {
    expect(count('const a = mgdl / 18;')).toEqual(only('rawFactor', 1));
    expect(count('const a = 18 * v;')).toEqual(only('rawFactor', 1));
    expect(count('const a = x / 18.016, b = 18.0182, c = 18.01559, d = 18.0;')).toEqual(only('rawFactor', 4));
    expect(count('const a = [mgdl, v] / 2 / 18;')).toEqual(only('rawFactor', 1));
  });

  it('does not take other 18s for the factor', () => {
    expect(count('const a = x.slice(0, 18), id18 = 1, v18 = 2, b = 118 / 2, c = 1.18, d = 18.5, e = pad(18);')).toEqual(only('rawFactor', 0));
  });

  it('finds the factor by name', () => {
    expect(count('import { MGDL_PER_MMOL } from "x"; const a = MMOL_TO_MGDL;')).toEqual(only('factorSymbol', 2));
    expect(count('const a = MGDL_PER_MMOLS + X_MGDL_PER_MMOL;')).toEqual(only('factorSymbol', 0));
  });

  it('finds a display label in a string or a template, exact case only', () => {
    expect(count(`const a = 'mg/dL', b = "mmol/L", c = \`\${v} mmol/L\`;`)).toEqual(only('unitLabel', 3));
    expect(count('const a = `${ok ? `a mg/dL` : ""} and ${x}`;')).toEqual(only('unitLabel', 1));
    expect(count(`const a = 'mg/dl', b = 'mmol', c = 'mmol/l', d = 'MG/DL';`)).toEqual(only('unitLabel', 0));
  });

  it('finds the factor and the label inside the same template', () => {
    expect(count('const t = `${(x / 18).toFixed(1)} mmol/L`;')).toEqual({ ...only('rawFactor', 1), unitLabel: 1 });
  });

  it('finds a copy of the person-units rule', () => {
    expect(count('const u = s.instanceSettings?.units ?? s.settings?.units;')).toEqual(only('unitsRead', 2));
    expect(count('const u = settings.units;')).toEqual(only('unitsRead', 1));
    expect(count('const a = p.units, b = s.units, c = cfg.settings, d = unitsOf(s);')).toEqual(only('unitsRead', 0));
  });

  it('ignores comments of every kind', () => {
    const src = ['// mgdl / 18 and mg/dL and MGDL_PER_MMOL', '/* 18.016', '   settings.units mmol/L */', 'const a = 1; // 18.0182 mmol/L', 'const b = 2;'].join('\n');
    expect(count(src)).toEqual(only('rawFactor', 0));
  });

  it('is not fooled by // in a string, by quotes in a regex, or by a division after ), ] and !', () => {
    expect(count(`const u = 'http://x'; const k = 18.016;`)).toEqual(only('rawFactor', 1));
    expect(count(`const r = /["']/; const s = 'mg/dL';`)).toEqual(only('unitLabel', 1));
    expect(count(`if (!/^a'b/.test(x)) y = 18.016;`)).toEqual(only('rawFactor', 1));
    expect(count('const r = (a + b) / 2; const q = arr[0] / 18;')).toEqual(only('rawFactor', 1));
    expect(count('const a = x! / 18, b = y![0]! / 2;')).toEqual(only('rawFactor', 1)); // a non-null assertion before a division
    expect(count('const r = x.replace(/\\/$/, ""); const z = v / 18;')).toEqual(only('rawFactor', 1));
  });

  it('reports the line of a hit, comments and templates before it included', () => {
    const src = ['/* a', ' b */', 'const t = `x', 'y`;', 'const a = v / 18;'].join('\n');
    expect(findHits(src).hits).toEqual([{ rule: 'rawFactor', line: 5, text: 'const a = v / 18;' }]);
  });

  it('says so when it loses track', () => {
    expect(findHits("const s = 'abc").clean).toBe(false);
    expect(findHits('const t = `abc').clean).toBe(false);
    expect(findHits('/* never closed').clean).toBe(false);
    expect(findHits('const t = `${a ? `b` : "c"}`; // fine').clean).toBe(true);
  });
});
