import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_BRAND } from '../../src/config.js';
import type { Catalog } from '../../src/i18n/catalogs.js';
import type { Glossary } from '../../src/i18n/glossary.js';
import { resolveLocale } from '../../src/i18n/locale.js';
import { createMessenger, msg, msgCounters, resetMessenger, setMsgReporter, type MsgLocale, type MsgProblem } from '../../src/i18n/messages.js';

const loc = (tag: string) => resolveLocale([{ locale: tag }]);
const PL = loc('pl-PL');
const UK = loc('uk-UA');
const CS = loc('cs-CZ');
const SK = loc('sk-SK');
const DE = loc('de-DE');
const EN = loc('en-GB');
const FR = loc('fr-FR');

/** a small set of catalogs with everything msg() has to cope with, and a messenger that collects what it reports */
const en: Catalog = {
  'alert.escalated.body': 'Nobody took this over for {minutes} minutes. Next in line: {next}.',
  'alert.low.body': '<b>{name}</b>: {value} {unit}, reading from {minutes, plural, one {# minute} other {# minutes}} ago.',
  'alert.nodata.body': '{name}: no readings for {minutes, plural, one {# minute} other {# minutes}}.',
  'common.bold': 'Hello <b>{name}</b> and <i>you</i>',
  'common.broken': 'Broken {n, plural, one {# day}',
  'common.days': '{count, plural, one {# day} other {# days}}',
  'common.hint': '{market, select, PL {Polish hint} US {US hint} other {Default hint}} for {brand}',
  'common.noOther': '{kind, select, a {A} b {B}}',
  'common.onlyEn': 'English only for {name}',
  'common.quotes': "Don't {x}: it''s '{'literal'}' and <70",
  'common.term': 'Your {term_a1c} is {value}.',
  'common.unknownTag': 'Hello <u>{name}</u>',
};
const pl: Catalog = {
  'alert.escalated.body': 'Nikt nie przejął alarmu od {minutes} minut. Następny: {next}. Miejsce: {place}.',
  'alert.low.body': '<b>{name}</b>: {value} {unit}, odczyt sprzed {minutes, plural, one {# minuty} few {# minut} many {# minut} other {# minuty}}.',
  'alert.nodata.body': '{name}: brak odczytów od {minutes, plural, one {# minuty} few {# minut} many {# minut} other {# minuty}}.',
  'common.days': '{count, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}',
  'common.hint': '{market, select, PL {Podpowiedź dla PL} other {Podpowiedź domyślna}} dla {brand}',
};
const glossary: Glossary = {
  terms: { a1c: { note: 'Glycated haemoglobin', default: { en: 'HbA1c', pl: 'HbA1c' }, byMarket: { US: { en: 'A1C' }, CA: { en: 'A1C' } } } },
  lineups: {},
  docs: {},
};

function messenger(catalogs: Record<string, Catalog> = { en, pl }) {
  const problems: MsgProblem[] = [];
  const m = createMessenger({ catalogs, glossary, reporter: (p) => problems.push(p) });
  return { ...m, problems };
}

describe('the shipped catalogs through the bundled msg()', () => {
  beforeEach(() => {
    resetMessenger();
    setMsgReporter(() => {});
  });

  it('writes the plural of a day by the rules of the language, for every count a language has an opinion about', () => {
    const days = (l: MsgLocale, ...counts: number[]) => counts.map((count) => msg(l, 'common.days', { count }));
    expect(days(PL, 0, 1, 2, 5, 12, 21, 22, 25, 1.5)).toEqual(['0 dni', '1 dzień', '2 dni', '5 dni', '12 dni', '21 dni', '22 dni', '25 dni', '1,5 dnia']);
    expect(days(UK, 0, 1, 2, 5, 12, 21, 22, 25, 1.5)).toEqual(['0 днів', '1 день', '2 дні', '5 днів', '12 днів', '21 день', '22 дні', '25 днів', '1,5 дня']);
    expect(days(CS, 0, 1, 2, 5, 12, 21, 1.5)).toEqual(['0 dní', '1 den', '2 dny', '5 dní', '12 dní', '21 dní', '1,5 dne']);
    expect(days(SK, 0, 1, 2, 5, 12, 21, 1.5)).toEqual(['0 dní', '1 deň', '2 dni', '5 dní', '12 dní', '21 dní', '1,5 dňa']);
    expect(days(DE, 0, 1, 2)).toEqual(['0 Tage', '1 Tag', '2 Tage']);
    expect(days(EN, 0, 1, 2, 21, 1.5)).toEqual(['0 days', '1 day', '2 days', '21 days', '1.5 days']);
    expect(msgCounters()).toEqual({ fallbackEn: 0, formatError: 0, missingKey: 0, placeholder: 0 });
  });

  it('formats a number inside a message by the locale it was asked in', () => {
    expect(msg(PL, 'common.days', { count: 1.5 })).toBe('1,5 dnia');
    expect(msg(EN, 'common.days', { count: 1.5 })).toBe('1.5 days');
    expect(msg(PL, 'common.days', { count: 1234 })).toBe('1234 dni'); // pl does not group four digits
    expect(msg(PL, 'common.days', { count: 12345 })).toBe('12\u00a0345 dni');
  });

  it('falls back to English, silently for a language that is not complete, and counts it', () => {
    const reports: MsgProblem[] = [];
    setMsgReporter((p) => reports.push(p));
    expect(msg(loc('es-ES'), 'common.days', { count: 2 })).toBe('2 days'); // planned: no catalog at all
    expect(msg(loc('nl-NL'), 'common.days', { count: 1 })).toBe('1 day');
    expect(reports).toEqual([]);
    expect(msgCounters().fallbackEn).toBe(2);
  });

  it('keeps the shape of the bundled messenger: counters reset, a reporter can be set', () => {
    msg(PL, 'no.such.key');
    expect(msgCounters()).toEqual({ fallbackEn: 0, formatError: 0, missingKey: 1, placeholder: 1 });
    resetMessenger();
    expect(msgCounters()).toEqual({ fallbackEn: 0, formatError: 0, missingKey: 0, placeholder: 0 });
  });
});

describe('the language of a message', () => {
  it('uses the text of the recipient when it has one, in the recipient formats', () => {
    const m = messenger();
    expect(m.msg(PL, 'alert.low.body', { name: 'Ola', value: '4,1', unit: 'mmol/L', minutes: 3 })).toBe('Ola: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(m.msg(EN, 'alert.low.body', { name: 'Ola', value: '4.1', unit: 'mmol/L', minutes: 1 })).toBe('Ola: 4.1 mmol/L, reading from 1 minute ago.');
    expect(m.problems).toEqual([]);
    expect(m.counters()).toEqual({ fallbackEn: 0, formatError: 0, missingKey: 0, placeholder: 0 });
  });

  it('falls back to English for a key the language does not have, counted but not an error for a language that is not reviewed', () => {
    const m = messenger({ en, pl, de: {} });
    expect(m.msg(DE, 'common.onlyEn', { name: 'Ola' })).toBe('English only for Ola');
    expect(m.counters().fallbackEn).toBe(1);
    expect(m.problems).toEqual([]);
  });

  it('reports a missing translation once when the language is reviewed (it is meant to be complete), and still sends the English text', () => {
    const m = messenger();
    for (let i = 0; i < 5; i++) expect(m.msg(PL, 'common.onlyEn', { name: 'Ola' })).toBe('English only for Ola');
    expect(m.problems).toEqual([{ kind: 'missing-translation', key: 'common.onlyEn', lang: 'pl', tag: 'pl-PL' }]);
    expect(m.counters()).toEqual({ fallbackEn: 5, formatError: 0, missingKey: 0, placeholder: 0 });
  });

  it('takes a blank translation for a missing one: an alarm with an empty body is worse than the English one', () => {
    const m = messenger({ en, pl: { 'common.onlyEn': '   ', 'common.days': '' } });
    expect(m.msg(PL, 'common.onlyEn', { name: 'Ola' })).toBe('English only for Ola');
    expect(m.msg(PL, 'common.days', { count: 2 })).toBe('2 days');
    expect(m.problems.map((p) => [p.kind, p.key])).toEqual([['missing-translation', 'common.onlyEn'], ['missing-translation', 'common.days']]);
  });

  it('formats the English fallback by the rules of ENGLISH, not of the language that was asked for ("21 day" would be wrong English)', () => {
    const m = messenger({ en, uk: {}, fr: {} });
    expect([0, 1, 2, 5, 21, 22, 1.5].map((count) => m.msg(UK, 'common.days', { count }))).toEqual(['0 days', '1 day', '2 days', '5 days', '21 days', '22 days', '1.5 days']);
    expect([0, 1, 1.5].map((count) => m.msg(FR, 'common.days', { count }))).toEqual(['0 days', '1 day', '1.5 days']);
  });

  it('falls back to English when the translation fails to format (a placeholder the translator dropped or added), and reports it', () => {
    const m = messenger();
    // the Polish text wants {place}, the English one does not use it
    expect(m.msg(PL, 'alert.escalated.body', { minutes: 7, next: 'Basia' })).toBe('Nobody took this over for 7 minutes. Next in line: Basia.');
    expect(m.problems).toHaveLength(1);
    expect(m.problems[0]).toMatchObject({ kind: 'format-error', key: 'alert.escalated.body', lang: 'pl', tag: 'pl-PL' });
    expect(m.problems[0]!.error).toMatch(/MissingValueError.*"place"/);
    expect(m.counters()).toEqual({ fallbackEn: 1, formatError: 1, missingKey: 0, placeholder: 0 });
  });

  it('treats an unknown language as English, repairs a tag of another language, and survives an empty or missing locale', () => {
    const m = messenger();
    const count = { count: 2 };
    expect(m.msg({ tag: 'zz-ZZ', lang: 'zz' }, 'common.days', count)).toBe('2 days');
    expect(m.msg({ tag: 'en-GB', lang: 'pl' }, 'common.days', count)).toBe('2 dni'); // the language decides the text, the tag was of another language
    expect(m.msg({ tag: 'xx-INVALID-!!', lang: 'pl' }, 'common.days', count)).toBe('2 dni');
    expect(m.msg({ tag: '', lang: 'pl' }, 'common.days', count)).toBe('2 dni');
    expect(m.msg({ tag: 'pl_PL', lang: 'pl' }, 'common.days', count)).toBe('2 dni');
    expect(m.msg(null, 'common.days', count)).toBe('2 days');
    expect(m.msg(undefined, 'common.days', count)).toBe('2 days');
    expect(m.msg({} as never, 'common.days', count)).toBe('2 days');
    expect(m.problems).toEqual([]);
  });
});

describe('a message that cannot be rendered', () => {
  it('is a placeholder that is plainly an error and carries the plain values, when the key is in no catalog', () => {
    const m = messenger();
    expect(m.msg(PL, 'no.such.key', { name: 'Ola', n: 3, flag: true, when: new Date(0), nothing: null })).toBe('[i18n:no.such.key] Ola 3');
    expect(m.msg(PL, 'no.such.key')).toBe('[i18n:no.such.key]');
    expect(m.msg(PL, 'no.such.key', { name: 'Ola <3' }, { channel: 'telegram' })).toBe('[i18n:no.such.key] Ola &lt;3');
    expect(m.counters()).toEqual({ fallbackEn: 0, formatError: 0, missingKey: 3, placeholder: 3 });
    expect(m.problems).toEqual([{ kind: 'missing-key', key: 'no.such.key', lang: 'pl', tag: 'pl-PL' }]); // once, however often it was asked
  });

  it('is a placeholder too when English fails as well, and each failure is reported', () => {
    const m = messenger();
    // the English alert needs {name} {value} {unit} {minutes}
    expect(m.msg(PL, 'alert.low.body', { name: 'Ola' }, { channel: 'telegram' })).toBe('[i18n:alert.low.body] Ola');
    expect(m.problems.map((p) => [p.kind, p.lang])).toEqual([['format-error', 'pl'], ['format-error', 'en']]);
    expect(m.counters()).toEqual({ fallbackEn: 0, formatError: 2, missingKey: 0, placeholder: 1 });
  });

  it('survives a catalog that is broken: a syntax error, a select without other, a tag nobody can format', () => {
    const m = messenger();
    expect(m.msg(EN, 'common.broken', { n: 1 })).toBe('[i18n:common.broken] 1');
    expect(m.msg(EN, 'common.noOther', { kind: 'a' })).toBe('[i18n:common.noOther] a');
    expect(m.msg(EN, 'common.unknownTag', { name: 'Ola' })).toBe('[i18n:common.unknownTag] Ola');
    expect(m.problems.map((p) => [p.kind, p.key, p.error?.split(':')[0]])).toEqual([
      ['format-error', 'common.broken', 'SyntaxError'],
      ['format-error', 'common.noOther', 'SyntaxError'],
      ['format-error', 'common.unknownTag', 'MissingValueError'],
    ]);
  });

  it('does not parse a broken message again on every call, and reports it once', () => {
    const m = messenger();
    for (let i = 0; i < 20; i++) m.msg(EN, 'common.broken', { n: i });
    expect(m.problems).toHaveLength(1);
    expect(m.counters().formatError).toBe(20);
    expect(m.cacheSize()).toBe(1);
  });

  it('is a placeholder, not "NaN days", when a count is not a finite number', () => {
    const m = messenger();
    const table: [unknown, string][] = [
      [Number.NaN, '[i18n:common.days] NaN'],
      [Number.POSITIVE_INFINITY, '[i18n:common.days] Infinity'],
      [undefined, '[i18n:common.days]'],
      [null, '[i18n:common.days]'],
      ['3', '[i18n:common.days] 3'],
      [{}, '[i18n:common.days]'],
    ];
    for (const [bad, expected] of table) expect(m.msg(EN, 'common.days', { count: bad as never }), String(bad)).toBe(expected);
    expect(m.counters().placeholder).toBe(table.length);
    expect(m.problems).toHaveLength(1); // reported once: it is the same message
    expect(m.problems[0]).toMatchObject({ kind: 'format-error', key: 'common.days', lang: 'en' });
    expect(m.problems[0]!.error).toMatch(/plural argument "count" is not a finite number/);
  });

  it('is a placeholder for a key that is not a string, a metadata key, or a name that exists on every object', () => {
    const m = messenger();
    for (const key of ['', '@common.days', '__proto__', 'constructor', 'toString', 'hasOwnProperty', null as never, undefined as never, 7 as never, {} as never, Symbol('x') as never]) {
      const out = m.msg(PL, key, { count: 2 });
      expect(out, String(typeof key === 'symbol' ? 'symbol' : key)).toMatch(/^\[i18n:.*\]( 2)?$/);
    }
  });

  it('never throws, whatever it is given', () => {
    const m = messenger();
    const evil = { get count(): number { throw new Error('getter'); } };
    const nasty: (() => string)[] = [
      () => m.msg(PL, 'common.days', undefined),
      () => m.msg(PL, 'common.days', null as never),
      () => m.msg(PL, 'common.days', 'abc' as never),
      () => m.msg(PL, 'common.days', 5 as never),
      () => m.msg(PL, 'common.days', { count: Number.NaN }),
      () => m.msg(PL, 'common.days', { count: 1e308 }),
      () => m.msg(PL, 'common.days', { count: Symbol('x') as never }),
      () => m.msg(PL, 'common.days', { count: 10n as never }),
      () => m.msg(PL, 'common.days', { count: { evil: true } as never }),
      () => m.msg(PL, 'common.days', { count: () => 3 } as never),
      () => m.msg(PL, 'common.days', { count: new Date(Number.NaN) as never }),
      () => m.msg(PL, 'common.days', evil as never),
      () => m.msg(PL, 'common.days', { count: 2 }, { channel: 'weird' as never }),
      () => m.msg(PL, 'common.days', { count: 2 }, { market: 5 as never, brand: {} as never }),
      () => m.msg(PL, 'common.days', { count: 2 }, evil as never),
      () => m.msg(PL, 'common.days', { count: 2 }, null as never),
      () => m.msg({ tag: 'pl-PL', lang: {} } as never, 'common.days', { count: 2 }),
      () => m.msg({ get tag(): string { throw new Error('getter'); }, lang: 'pl' }, 'common.days', { count: 2 }),
    ];
    for (const run of nasty) {
      let out: unknown;
      expect(() => { out = run(); }).not.toThrow();
      expect(typeof out).toBe('string');
    }
  });

  it('does not let a throwing reporter break a message', () => {
    const m = createMessenger({ catalogs: { en, pl }, reporter: () => { throw new Error('logger down'); } });
    expect(m.msg(PL, 'alert.escalated.body', { minutes: 7, next: 'Basia' })).toBe('Nobody took this over for 7 minutes. Next in line: Basia.');
    expect(m.msg(PL, 'no.such.key', { x: 1 })).toBe('[i18n:no.such.key] 1');
  });

  it('puts what it reports on stderr as one JSON line when nobody set a reporter, and only once per message', () => {
    const lines: string[] = [];
    const real = { error: console.error, warn: console.warn };
    console.error = (line: string) => void lines.push(line);
    console.warn = (line: string) => void lines.push(line);
    try {
      const m = createMessenger({ catalogs: { en, pl } });
      for (let i = 0; i < 3; i++) m.msg(PL, 'no.such.key');
      for (let i = 0; i < 3; i++) m.msg(PL, 'common.onlyEn', { name: 'x' });
    } finally {
      console.error = real.error;
      console.warn = real.warn;
    }
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { level: 'error', msg: 'i18n message problem', kind: 'missing-key', key: 'no.such.key', lang: 'pl', tag: 'pl-PL' },
      { level: 'warn', msg: 'i18n message problem', kind: 'missing-translation', key: 'common.onlyEn', lang: 'pl', tag: 'pl-PL' },
    ]);
  });
});

describe('channels: text, telegram, email', () => {
  const values = { name: 'Ola <3 & co', value: '4,1', unit: 'mmol/L', minutes: 3 };

  it('drops the tags in text, keeps <b> and <i> in the HTML channels, and escapes every value and every piece of text', () => {
    const m = messenger();
    expect(m.msg(PL, 'alert.low.body', values)).toBe('Ola <3 & co: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(m.msg(PL, 'alert.low.body', values, { channel: 'telegram' })).toBe('<b>Ola &lt;3 &amp; co</b>: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(m.msg(PL, 'alert.low.body', values, { channel: 'email' })).toBe('<b>Ola &lt;3 &amp; co</b>: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(m.msg(EN, 'common.bold', { name: 'Ola' })).toBe('Hello Ola and you');
    expect(m.msg(EN, 'common.bold', { name: 'Ola' }, { channel: 'telegram' })).toBe('Hello <b>Ola</b> and <i>you</i>');
  });

  it('escapes the same characters as the code it replaces: Telegram & < > (like alerts.ts), e-mail also quotes (like mail-templates.ts)', () => {
    const m = messenger();
    const tricky = { name: `Tom & "Jerry" <it's>` };
    expect(m.msg(EN, 'common.bold', tricky, { channel: 'telegram' })).toBe(`Hello <b>Tom &amp; "Jerry" &lt;it's&gt;</b> and <i>you</i>`);
    expect(m.msg(EN, 'common.bold', tricky, { channel: 'email' })).toBe('Hello <b>Tom &amp; &quot;Jerry&quot; &lt;it&#39;s&gt;</b> and <i>you</i>');
    expect(m.msg(EN, 'common.bold', tricky)).toBe(`Hello Tom & "Jerry" <it's> and you`);
  });

  it('escapes the text of a message as well, not only its values', () => {
    const m = messenger({ en: { 'common.raw': 'a & b < c > d "e" \'f\'' } });
    expect(m.msg(EN, 'common.raw', {}, { channel: 'telegram' })).toBe(`a &amp; b &lt; c &gt; d "e" 'f'`);
    expect(m.msg(EN, 'common.raw', {}, { channel: 'email' })).toBe('a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;');
  });

  it('writes the ICU quoting rules as ICU defines them: \'\' is an apostrophe, \'{\'…\'}\' are braces, a < before a digit is text', () => {
    const m = messenger();
    expect(m.msg(EN, 'common.quotes', { x: 'go' })).toBe("Don't go: it's {literal} and <70");
  });

  it('treats a value that looks like ICU or markup as data: written as it is (text) or escaped, never evaluated, never reaching another argument', () => {
    const m = messenger();
    const evil = "{minutes, plural, other {PWNED}} <b>x</b> {name} ' '' #";
    expect(m.msg(PL, 'alert.nodata.body', { name: evil, minutes: 5 })).toBe(`${evil}: brak odczytów od 5 minut.`);
    expect(m.msg(PL, 'alert.nodata.body', { name: evil, minutes: 5 }, { channel: 'telegram' })).toBe(
      "{minutes, plural, other {PWNED}} &lt;b&gt;x&lt;/b&gt; {name} ' '' #: brak odczytów od 5 minut.",
    );
    expect(m.problems).toEqual([]);
  });

  it('does not let a parameter pass for markup, or overwrite the prototype of the bag it is put in', () => {
    const m = messenger();
    expect(m.msg(EN, 'common.bold', { name: { html: '<script>' } as never }, { channel: 'telegram' })).toBe('Hello <b></b> and <i>you</i>');
    const hostile = JSON.parse('{"__proto__": {"polluted": 1}, "name": "Ola", "count": 2}') as never;
    expect(m.msg(EN, 'common.bold', hostile)).toBe('Hello Ola and you');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('brand, market and terms', () => {
  it('adds the brand (the brand of the product by default) and the market (the region of the locale by default) to every message', () => {
    const m = messenger();
    expect(m.msg(PL, 'common.hint')).toBe(`Podpowiedź dla PL dla ${DEFAULT_BRAND}`);
    expect(m.msg(loc('en-US'), 'common.hint')).toBe(`US hint for ${DEFAULT_BRAND}`);
    expect(m.msg(DE, 'common.hint')).toBe(`Default hint for ${DEFAULT_BRAND}`); // no German text: English, and Germany has no branch of its own
    expect(m.msg(PL, 'common.hint', {}, { market: 'US', brand: 'Acme' })).toBe('Podpowiedź domyślna dla Acme');
    expect(m.msg({ tag: 'pl-PL', lang: 'pl' }, 'common.hint')).toBe(`Podpowiedź domyślna dla ${DEFAULT_BRAND}`); // no region: market "default"
  });

  it('takes a market that is null (an account with no country) for no market: the region of the locale answers', () => {
    const m = messenger();
    expect(m.msg(PL, 'common.hint', {}, { market: null })).toBe(`Podpowiedź dla PL dla ${DEFAULT_BRAND}`);
    expect(m.msg(PL, 'common.hint', {}, { market: undefined })).toBe(`Podpowiedź dla PL dla ${DEFAULT_BRAND}`);
  });

  it('lets a parameter of the same name win', () => {
    const m = messenger();
    expect(m.msg(PL, 'common.hint', { brand: 'Param', market: 'US' })).toBe('Podpowiedź domyślna dla Param');
  });

  it('resolves the terms of the glossary for the market and the language of the text: HbA1c, and A1C in the US and Canada', () => {
    const m = messenger();
    expect(m.msg(EN, 'common.term', { value: '7.1%' })).toBe('Your HbA1c is 7.1%.');
    expect(m.msg(loc('en-US'), 'common.term', { value: '7.1%' })).toBe('Your A1C is 7.1%.');
    expect(m.msg(loc('en-CA'), 'common.term', { value: '7.1%' })).toBe('Your A1C is 7.1%.');
    expect(m.msg(PL, 'common.term', { value: '7,1%' })).toBe('Your HbA1c is 7,1%.'); // no Polish text: the English one, with the English term
    expect(m.msg(EN, 'common.term', { value: '7.1%' }, { market: 'US' })).toBe('Your A1C is 7.1%.');
    expect(m.problems).toHaveLength(1); // the one missing translation of the reviewed language
  });
});

describe('the cache', () => {
  it('parses a message once per locale tag, language and key, however often it is rendered', () => {
    const m = messenger();
    for (let i = 0; i < 1000; i++) m.msg(PL, 'common.days', { count: i });
    expect(m.cacheSize()).toBe(1);
    m.msg(PL, 'alert.low.body', { name: 'a', value: 'b', unit: 'c', minutes: 1 });
    m.msg(EN, 'common.days', { count: 1 });
    m.msg(loc('en-US'), 'common.days', { count: 1 });
    expect(m.cacheSize()).toBe(4); // pl-PL days + pl-PL low + en-GB days + en-US days
    m.reset();
    expect(m.cacheSize()).toBe(0);
  });

  it('shares the English text of every language that falls back to it', () => {
    const m = messenger({ en, uk: {}, cs: {}, sk: {} });
    for (const l of [UK, CS, SK]) m.msg(l, 'common.days', { count: 3 });
    expect(m.cacheSize()).toBe(1);
  });

  it('makes a render cost the formatting only: 10 000 renders of a plural message with three values stay far from the cost of parsing them', () => {
    const m = messenger();
    const started = performance.now();
    for (let i = 0; i < 10_000; i++) m.msg(PL, 'alert.low.body', { name: 'Ola', value: '4,1', unit: 'mmol/L', minutes: i % 120 }, { channel: 'telegram' });
    expect(performance.now() - started).toBeLessThan(5000); // about 200 ms on a quiet machine; parsing every time is 20 to 50 times that
    expect(m.cacheSize()).toBe(1);
  });
});
