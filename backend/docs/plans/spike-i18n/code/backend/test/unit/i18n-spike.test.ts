// SPIKE B1/B3/B4 (throw-away): intl-messageformat 12 + JSON catalogs imported with `with { type: 'json' }`, under the backend's own vitest 5 + TS 7.
import { IntlMessageFormat } from 'intl-messageformat';
import { describe, expect, it } from 'vitest';
import en from '../../src/i18n/catalog/en.json' with { type: 'json' };
import { __test, msg, setMsgErrorSink, type Loc, type MsgError } from '../../src/i18n/messages.js';

const PL: Loc = { tag: 'pl-PL', lang: 'pl', region: 'PL' };
const UK: Loc = { tag: 'uk-UA', lang: 'uk', region: 'UA' };
const CS: Loc = { tag: 'cs-CZ', lang: 'cs', region: 'CZ' };
const DE: Loc = { tag: 'de-DE', lang: 'de', region: 'DE' };
const EN: Loc = { tag: 'en-GB', lang: 'en', region: 'GB' };

function collect(): { errors: MsgError[]; restore: () => void } {
  const errors: MsgError[] = [];
  setMsgErrorSink((e) => errors.push(e));
  return { errors, restore: () => setMsgErrorSink(() => {}) };
}

describe('B3 JSON catalog imported with an import attribute (tsc emits it, vitest loads it)', () => {
  it('the default import is a flat key -> ICU string map', () => {
    expect(typeof en['common.days']).toBe('string');
    expect(Object.keys(en).length).toBeGreaterThan(5);
  });
});

describe('B1/B4 msg(): plural, formatting, channels', () => {
  it('pl/uk/cs/de/en plurals through msg() with the recipient locale tag', () => {
    expect([0, 1, 2, 5, 12, 21, 22, 25, 1.5].map((n) => msg(PL, 'common.days', { count: n }))).toEqual(['0 dni', '1 dzień', '2 dni', '5 dni', '12 dni', '21 dni', '22 dni', '25 dni', '1,5 dnia']);
    expect([1, 21, 22, 25].map((n) => msg(UK, 'common.days', { count: n }))).toEqual(['1 день', '21 день', '22 дні', '25 днів']);
    expect([1, 3, 5, 1.5].map((n) => msg(CS, 'common.days', { count: n }))).toEqual(['1 den', '3 dny', '5 dní', '1,5 dne']);
    expect([1, 2].map((n) => msg(DE, 'common.days', { count: n }))).toEqual(['1 Tag', '2 Tage']);
    expect([1, 2].map((n) => msg(EN, 'common.days', { count: n }))).toEqual(['1 day', '2 days']);
  });

  it('tags: telegram = HTML subset with escaped values, text = tags dropped, email = same as telegram', () => {
    const p = { name: 'Ola <3 & co', value: '4,1', unit: 'mmol/L', minutes: 3 };
    expect(msg(PL, 'alert.low.body', p, { channel: 'telegram' })).toBe('<b>Ola &lt;3 &amp; co</b>: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(msg(PL, 'alert.low.body', p, { channel: 'text' })).toBe('Ola <3 & co: 4,1 mmol/L, odczyt sprzed 3 minut.');
    expect(msg(PL, 'alert.low.body', p, { channel: 'email' })).toBe(msg(PL, 'alert.low.body', p, { channel: 'telegram' }));
  });

  it('select on the injected market / brand, with brand and market defaults supplied by msg() itself', () => {
    expect(msg(PL, 'market.hint')).toBe('Podpowiedź dla PL dla GlucareHub'); // market from loc.region
    expect(msg(DE, 'market.hint')).toBe('Default hint for GlucareHub'); // no DE text: EN text, DE region -> other
    expect(msg(PL, 'market.hint', {}, { market: 'US', brand: 'Acme' })).toBe('Podpowiedź domyślna dla Acme');
  });

  it('escaping: \' and \'{\'…\'}\' and a bare < before a digit are literal text in tag mode', () => {
    const out = msg(EN, 'alert.range.body', { name: 'Ola' });
    expect(out).toBe("Range is below 70 mg/dL (<70) for Ola; threshold {low} stays literal. It's a test: don't panic.");
  });
});

describe('B4 msg() never throws: language -> EN -> emergency text, plus a report for every failure', () => {
  it('missing argument in the recipient language: falls back to EN text and reports it', () => {
    const { errors, restore } = collect();
    // PL text needs {place}, EN text does not
    expect(msg(PL, 'alert.escalated.body', { minutes: 7, next: 'Basia' })).toBe('No one has taken this over for 7 minutes. Next in line: Basia.');
    expect(errors.map((e) => [e.key, e.lang, e.tag])).toEqual([['alert.escalated.body', 'pl', 'pl-PL']]);
    expect(String((errors[0]!.error as Error).message)).toMatch(/"place" was not provided/);
    restore();
  });

  it('a message that fails in EN as well ends in the emergency text (key + the plain params), never an exception', () => {
    const { errors, restore } = collect();
    // EN 'alert.low.body' needs {name} {value} {unit} {minutes}: nothing given
    expect(msg(EN, 'alert.low.body', { name: 'Ola' })).toBe('alert.low.body: Ola');
    expect(msg(PL, 'alert.low.body', { name: 'Ola' }, { channel: 'telegram' })).toBe('alert.low.body: Ola');
    expect(errors.length).toBe(3); // EN once, then PL + EN
    restore();
  });

  it('broken ICU in the catalog (syntax error, select without other) is reported and survives', () => {
    const { errors, restore } = collect();
    expect(msg(EN, 'broken.syntax', { n: 1 })).toBe('broken.syntax: 1');
    expect(msg(EN, 'broken.noother', { kind: 'a' })).toBe('broken.noother: a');
    expect(errors.map((e) => (e.error as Error).constructor.name)).toEqual(['SyntaxError', 'SyntaxError']);
    restore();
  });

  it('table of nasty inputs: none throws, every result is a string', () => {
    const { restore } = collect();
    const cases: Array<() => string> = [
      () => msg(PL, 'no.such.key'),
      () => msg({ tag: 'xx-INVALID-!!', lang: 'pl' }, 'common.days', { count: 2 }), // invalid BCP 47 tag: RangeError -> EN
      () => msg({ tag: '', lang: 'pl' }, 'common.days', { count: 2 }),
      () => msg({ tag: 'pl_PL', lang: 'pl' }, 'common.days', { count: 2 }),
      () => msg({ tag: 'zz', lang: 'zz' }, 'common.days', { count: 2 }),
      () => msg(PL, 'common.days', undefined),
      () => msg(PL, 'common.days', null as never),
      () => msg(PL, 'common.days', { count: undefined }),
      () => msg(PL, 'common.days', { count: null }),
      () => msg(PL, 'common.days', { count: Number.NaN }),
      () => msg(PL, 'common.days', { count: Number.POSITIVE_INFINITY }),
      () => msg(PL, 'common.days', { count: 1e308 }),
      () => msg(PL, 'common.days', { count: '7' as never }),
      () => msg(PL, 'common.days', { count: { evil: true } as never }),
      () => msg(PL, 'common.days', { count: Symbol('x') as never }),
      () => msg(PL, 'common.days', { count: 10n as never }),
      () => msg(PL, '' as never),
      () => msg(PL, '__proto__'),
      () => msg(PL, 'constructor'),
      () => msg(null as never, 'common.days'),
      () => msg(PL, 'common.days', { get count(): number { throw new Error('getter'); } } as never),
    ];
    for (const c of cases) {
      let out: unknown;
      expect(() => { out = c(); }).not.toThrow();
      expect(typeof out).toBe('string');
    }
    restore();
  });

  it('a throwing log sink must not break an alarm', () => {
    setMsgErrorSink(() => { throw new Error('logger down'); });
    expect(() => msg(PL, 'alert.escalated.body', { minutes: 7, next: 'Basia' })).not.toThrow();
    expect(msg(PL, 'alert.escalated.body', { minutes: 7, next: 'Basia' })).toMatch(/Next in line: Basia/);
    setMsgErrorSink(() => {});
  });

  it('absent translation is not an error: skeleton language falls back to EN silently', () => {
    const { errors, restore } = collect();
    expect(msg(DE, 'alert.nodata.body', { name: 'Ola', minutes: 5 })).toBe('Ola: no readings for 5 minutes. Check the sensor and the phone.');
    expect(errors).toEqual([]);
    restore();
  });
});

describe('B4 security: variable values are data, never ICU or markup', () => {
  it('values that look like ICU, tags or placeholders are inserted verbatim (text channel) / escaped (html channels), and cannot reach other arguments', () => {
    const evil = "{minutes, plural, other {PWNED}} <b>x</b> {name} ' '' #";
    const text = msg(PL, 'alert.nodata.body', { name: evil, minutes: 5 });
    expect(text).toBe(`${evil}: brak odczytów od 5 minut. Sprawdź sensor i telefon.`);
    const html = msg(PL, 'alert.nodata.body', { name: evil, minutes: 5 }, { channel: 'telegram' });
    expect(html).toBe("{minutes, plural, other {PWNED}} &lt;b&gt;x&lt;/b&gt; {name} &#39; &#39;&#39; #: brak odczytów od 5 minut. Sprawdź sensor i telefon.");
    expect(html).not.toContain('<b>'); // the markup in the value is neutralised
    expect(html).toContain('{minutes, plural, other {PWNED}}'); // the ICU inside the value was NOT evaluated
  });
});

describe('B4 intl-messageformat 12 behaviour used by msg() (direct)', () => {
  // FormatError subclasses carry .code (MISSING_VALUE); parser SyntaxErrors carry the reason in .message (MISSING_OTHER_CLAUSE, INVALID_TAG, ...)
  const run = (m: string, v?: Record<string, unknown>, loc = 'en') => {
    try { return JSON.stringify(new IntlMessageFormat(m, loc).format(v as never)); } catch (e) {
      const err = e as Error & { code?: string };
      return `THROWS ${err.constructor.name}/${err.code ?? err.message.split('\n')[0]}`;
    }
  };
  it('missing argument throws MissingValueError; present-but-undefined renders empty', () => {
    expect(run('Hi {name}', {})).toBe('THROWS MissingValueError/MISSING_VALUE');
    expect(run('Hi {name}!', { name: undefined })).toBe('"Hi !"');
  });
  it('select/plural without other is a SyntaxError at parse time; unknown select value goes to other', () => {
    expect(run('{g, select, a {A} b {B}}', { g: 'a' })).toBe('THROWS SyntaxError/MISSING_OTHER_CLAUSE');
    expect(run('{n, plural, one {# d}}', { n: 1 })).toBe('THROWS SyntaxError/MISSING_OTHER_CLAUSE');
    expect(run('{g, select, a {A} other {O}}', { g: 'zzz' })).toBe('"O"');
  });
  it('# is the number only inside plural, \'#\' is literal, apostrophe rules', () => {
    expect(run('Position: #{pos}', { pos: 5 })).toBe('"Position: #5"');
    expect(run("{n, plural, other {# of '#'}}", { n: 2 })).toBe('"2 of #"');
    expect(run("don't {x}", { x: 1 })).toBe('"don\'t 1"');
    expect(run("it''s {x}", { x: 1 })).toBe('"it\'s 1"');
    expect(run("l'{x}", { x: 1 })).toBe('"l{x}"'); // an apostrophe before { swallows it: French/Italian elision needs ''
  });
  it('a bare < before a letter is a tag in tag mode (SyntaxError), before a space or digit it is literal', () => {
    expect(run('x <low y', {})).toBe('THROWS SyntaxError/INVALID_TAG');
    expect(run('x < low y', {})).toBe('"x < low y"');
    expect(run('x <70 y', {})).toBe('"x <70 y"');
  });
});

describe('B4 performance and cache', () => {
  it('parsed messages are cached per (tag, lang, key); 10 000 renders of a plural message with 3 variables', () => {
    __test.clear();
    const t0 = performance.now();
    for (let i = 0; i < 10_000; i++) msg(PL, 'alert.low.body', { name: 'Ola', value: '4,1', unit: 'mmol/L', minutes: i % 120 }, { channel: 'telegram' });
    const warm = performance.now() - t0;
    expect(__test.parsedSize()).toBe(1);

    const t1 = performance.now();
    for (let i = 0; i < 10_000; i++) { __test.clear(); msg(PL, 'alert.low.body', { name: 'Ola', value: '4,1', unit: 'mmol/L', minutes: i % 120 }, { channel: 'telegram' }); }
    const cold = performance.now() - t1;
    // eslint-disable-next-line no-console
    console.log(`[B4 perf] 10k renders: cached ${warm.toFixed(0)} ms (${((warm / 10_000) * 1000).toFixed(1)} us each), re-parse every time ${cold.toFixed(0)} ms (${((cold / 10_000) * 1000).toFixed(1)} us each)`);
    expect(warm).toBeLessThan(2000);
    expect(cold).toBeLessThan(15000);
  });
});
