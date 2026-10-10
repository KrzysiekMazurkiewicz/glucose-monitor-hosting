import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import en from './en.json';
import pl from './pl.json';

type Tree = { [k: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[key] = v;
    else Object.assign(out, flatten(v, key));
  }
  return out;
}

const PL = flatten(pl as Tree);
const EN = flatten(en as Tree);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe('translations', () => {
  it('Polish and English have the same keys', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(PL).sort());
  });

  it('every key used in the code exists', () => {
    const used = new Set<string>();
    for (const file of sources(join(__dirname, '..'))) {
      const code = readFileSync(file, 'utf8');
      for (const m of code.matchAll(/\b(?:tr|t)\(\s*'([a-zA-Z0-9_.]+)'/g)) used.add(m[1]!);
      for (const m of code.matchAll(/'([a-z]+\.[a-zA-Z0-9_.]+)'\s*:\s*'([a-z]+\.[a-zA-Z0-9_.]+)'/g)) {
        used.add(m[1]!);
        used.add(m[2]!);
      }
    }
    const missing = [...used].filter((k) => !(k in PL) && k.includes('.'));
    expect(missing).toEqual([]);
  });

  it('placeholders match between languages', () => {
    const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const diff = Object.keys(PL).filter((k) => JSON.stringify(vars(PL[k]!)) !== JSON.stringify(vars(EN[k] ?? '')));
    expect(diff).toEqual([]);
  });
});
