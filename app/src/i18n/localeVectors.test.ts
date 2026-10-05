import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LANGUAGES } from './languages';

/*
 * qa/contract/vectors/locale.json is the locale contract the app and the backend share. This file keeps it honest from the app side: the language table
 * equals the registry, and every exact string in the file is what Intl produces under the rule the file states (so nobody has to trust a typed-in NBSP).
 * The formatters' own tests (they come with the code that implements them) check the implementation against the same file.
 */

type HourCycle = 'h23' | 'h12';

interface LocaleVectors {
  languageRegions: Record<string, string[]>;
  defaults: Record<string, { hourCycle: HourCycle; weekStart: number }>;
  time: { name: string; timeZone: string; at: string; h23: Record<string, string>; h12: Record<string, string> }[];
  number: { name: string; value: number; fractionDigits: number; expected: Record<string, string> }[];
}

const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'qa', 'contract', 'vectors', 'locale.json');
const vectors = JSON.parse(readFileSync(FILE, 'utf8')) as LocaleVectors;
const tags = Object.entries(vectors.languageRegions).flatMap(([language, regions]) => regions.map((region) => `${language}-${region}`));

/** a non-breaking space looks like a plain one in a failure message, so the message spells the exact characters out */
function same(label: string, actual: string, expected: string): void {
  const visible = (text: string) => text.replace(/(?! )\s/g, (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, '0')}`);
  expect(actual, `${label}: got ${visible(actual)}, the vector says ${visible(expected)}`).toBe(expected);
}

/** the rule the file states: 24 h is "HH:mm"; 12 h is "h:mm", a plain space and the locale's own day period – never a literal AM/PM */
function clock(tag: string, hourCycle: HourCycle, timeZone: string, at: string): string {
  const parts = new Intl.DateTimeFormat(`${tag}-u-nu-latn`, {
    timeZone,
    hourCycle,
    hour: hourCycle === 'h23' ? '2-digit' : 'numeric',
    minute: '2-digit',
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  const time = `${part('hour')}:${part('minute')}`;
  return hourCycle === 'h23' ? time : `${time} ${part('dayPeriod')}`;
}

/**
 * Intl.Locale info has two shapes: Node 22 (V8 12.4) has only the `hourCycles` and `weekInfo` properties, Node 24 both the properties and
 * getHourCycles() / getWeekInfo(), Node 26 only the methods. The TypeScript lib knows neither yet.
 */
interface LocaleInfo {
  getHourCycles?: () => string[];
  hourCycles?: string[];
  getWeekInfo?: () => { firstDay: number };
  weekInfo?: { firstDay: number };
}

/** the locale's default hour cycle: the locale info in either shape, else what a formatter of the locale resolves (no runtime here lacks all three) */
function defaultHourCycle(tag: string, locale: LocaleInfo): string | undefined {
  return (locale.getHourCycles?.() ?? locale.hourCycles)?.[0] ?? new Intl.DateTimeFormat(tag, { hour: 'numeric' }).resolvedOptions().hourCycle;
}

describe('qa/contract/vectors/locale.json', () => {
  it('lists exactly the registry languages with the same regions, the default region first', () => {
    expect(vectors.languageRegions).toEqual(Object.fromEntries(LANGUAGES.map((l) => [l.code, [...l.regions]])));
  });

  it('has defaults for every language-region pair and for nothing else', () => {
    expect(Object.keys(vectors.defaults).sort()).toEqual([...tags].sort());
  });

  it('uses only locale tags from the table, and the same ones for 24 h and 12 h', () => {
    for (const c of vectors.time) {
      expect(Object.keys(c.h12), c.name).toEqual(Object.keys(c.h23));
      for (const tag of Object.keys(c.h23)) expect(tags, `${c.name} ${tag}`).toContain(tag);
    }
    for (const c of vectors.number) for (const tag of Object.keys(c.expected)) expect(tags, `${c.name} ${tag}`).toContain(tag);
  });

  it('has defaults that are what Intl says about the locale', () => {
    for (const [tag, expected] of Object.entries(vectors.defaults)) {
      const locale = new Intl.Locale(tag) as unknown as LocaleInfo;
      const actual = { hourCycle: defaultHourCycle(tag, locale), weekStart: (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay };
      expect(actual, tag).toEqual(expected);
    }
  });

  for (const c of vectors.time) {
    it(`has ${c.name} (${c.timeZone}) times that are what Intl gives under the stated rule`, () => {
      for (const [tag, expected] of Object.entries(c.h23)) same(`${tag} 24 h`, clock(tag, 'h23', c.timeZone, c.at), expected);
      for (const [tag, expected] of Object.entries(c.h12)) same(`${tag} 12 h`, clock(tag, 'h12', c.timeZone, c.at), expected);
    });
  }

  for (const c of vectors.number) {
    it(`has ${c.name} strings (${c.fractionDigits} fraction digits) that are what Intl gives`, () => {
      for (const [tag, expected] of Object.entries(c.expected)) {
        const format = new Intl.NumberFormat(`${tag}-u-nu-latn`, { minimumFractionDigits: c.fractionDigits, maximumFractionDigits: c.fractionDigits });
        same(tag, format.format(c.value), expected);
      }
    });
  }
});
