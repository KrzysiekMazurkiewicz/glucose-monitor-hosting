import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import de from './de.json';
import en from './en.json';
import pl from './pl.json';
import { LANGUAGES } from './languages';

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

const CATALOGS: Record<string, Record<string, string>> = { pl: flatten(pl as Tree), en: flatten(en as Tree), de: flatten(de as Tree) };
const EN = CATALOGS.en!;
const CODES = LANGUAGES.map((l) => l.code).sort();
const TRANSLATED = CODES.filter((c) => c !== 'en');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

/** nazwy napisów widżetu w res/values<sufiks>/strings.xml modułu natywnego */
function androidStrings(suffix: string): string[] {
  const xml = readFileSync(join(__dirname, '../../modules/glucose-live/android/src/main/res', `values${suffix}`, 'strings.xml'), 'utf8');
  return [...xml.matchAll(/<string name="([^"]+)"/g)].map((m) => m[1]!).sort();
}

describe('translations', () => {
  it('every language of the app has a catalog, and only those ship', () => {
    expect(Object.keys(CATALOGS).sort()).toEqual(CODES);
    const files = readdirSync(__dirname).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
    expect(files).toEqual(CODES);
  });

  it.each(TRANSLATED)('%s has the same keys as English', (lang) => {
    expect(Object.keys(CATALOGS[lang]!).sort()).toEqual(Object.keys(EN).sort());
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
    const missing = [...used].filter((k) => !(k in EN) && k.includes('.'));
    expect(missing).toEqual([]);
  });

  it.each(TRANSLATED)('%s: placeholders match English', (lang) => {
    const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const cat = CATALOGS[lang]!;
    const diff = Object.keys(EN).filter((k) => JSON.stringify(vars(EN[k]!)) !== JSON.stringify(vars(cat[k] ?? '')));
    expect(diff).toEqual([]);
  });

  it.each(TRANSLATED)('%s: no text left empty (only where English is empty on purpose)', (lang) => {
    const cat = CATALOGS[lang]!;
    const empty = Object.keys(EN).filter((k) => (cat[k] === '') !== (EN[k] === ''));
    expect(empty).toEqual([]);
  });

  it.each(CODES)('%s: a number never wraps away from its unit (non-breaking space)', (lang) => {
    const loose = Object.entries(CATALOGS[lang]!)
      .filter(([, v]) => /(\{\{\w+\}\}|\d) (%|min\b|Min\.|Std\.|h\b|g\b|IE|j\b|j\/h|U\b|U\/h|u\b|mg\/dl|\{\{unit\}\})|≤ \d/.test(v))
      .map(([k]) => k);
    expect(loose).toEqual([]);
  });

  it('the Android per-app language list (Settings › Apps › Language) offers exactly these languages', () => {
    const app = JSON.parse(readFileSync(join(__dirname, '../../app.json'), 'utf8')) as { expo: { plugins: unknown[] } };
    const plugin = app.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-localization') as [string, { supportedLocales: string[] }] | undefined;
    expect([...(plugin?.[1].supportedLocales ?? [])].sort()).toEqual(CODES);
  });

  it('the home-screen widget speaks every language too (English is the Android default)', () => {
    const names = androidStrings('');
    expect(names.length).toBeGreaterThan(0);
    for (const lang of TRANSLATED) expect(androidStrings(`-${lang}`)).toEqual(names);
  });
});
