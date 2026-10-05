// @ts-nocheck - t() is typed against the global CustomTypeOptions (legacy catalog), these tests use ad-hoc keys on throw-away instances
// SPIKE A3 (a)-(h): behaviour of i18next 26.4 + i18next-icu 2.4.4 + intl-messageformat 11 in vitest 5 / jsdom 30.
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeI18n, rich } from './engine';

type Cat = 'one' | 'few' | 'many' | 'other';
const NUMS = [0, 1, 2, 3, 4, 5, 12, 21, 22, 25, 1.5] as const;

// CLDR plural categories (cardinal), written from the CLDR rules, NOT taken from Intl: a second, independent source.
const EXPECTED: Record<string, Cat[]> = {
  //        0       1      2      3      4      5       12      21      22     25      1.5
  pl: ['many', 'one', 'few', 'few', 'few', 'many', 'many', 'many', 'few', 'many', 'other'],
  cs: ['other', 'one', 'few', 'few', 'few', 'other', 'other', 'other', 'other', 'other', 'many'],
  sk: ['other', 'one', 'few', 'few', 'few', 'other', 'other', 'other', 'other', 'other', 'many'],
  uk: ['many', 'one', 'few', 'few', 'few', 'many', 'many', 'one', 'few', 'many', 'other'],
  de: ['other', 'one', 'other', 'other', 'other', 'other', 'other', 'other', 'other', 'other', 'other'],
  en: ['other', 'one', 'other', 'other', 'other', 'other', 'other', 'other', 'other', 'other', 'other'],
};
const CAT_MSG = '{n, plural, one {one} few {few} many {many} other {other}}';
const DAYS: Record<string, string> = {
  pl: '{n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}',
  cs: '{n, plural, one {# den} few {# dny} many {# dne} other {# dní}}',
  sk: '{n, plural, one {# deň} few {# dni} many {# dňa} other {# dní}}',
  uk: '{n, plural, one {# день} few {# дні} many {# днів} other {# дня}}',
  de: '{n, plural, one {# Tag} other {# Tage}}',
  en: '{n, plural, one {# day} other {# days}}',
};
const resources = Object.fromEntries(Object.keys(EXPECTED).map((l) => [l, { translation: { cat: CAT_MSG, days: DAYS[l]! } }]));

describe('A3(a) plural categories through ICU (i18next-icu) for pl, cs, sk, uk, de, en', () => {
  for (const lng of Object.keys(EXPECTED)) {
    it(`${lng}: Intl.PluralRules in this runtime and the ICU message agree with CLDR for ${NUMS.join(', ')}`, async () => {
      const i = await makeI18n(resources, { lng });
      const pr = new Intl.PluralRules(lng);
      NUMS.forEach((n, idx) => {
        expect(pr.select(n), `Intl ${lng} ${n}`).toBe(EXPECTED[lng]![idx]);
        expect(i.t('cat', { n }), `icu ${lng} ${n}`).toBe(EXPECTED[lng]![idx]);
      });
    });
  }

  it('formatted days: pl 0/1/2/5/12/21/22/25/1.5, uk 21 = one, cs/sk 1.5 = many', async () => {
    const pl = await makeI18n(resources, { lng: 'pl' });
    expect([0, 1, 2, 5, 12, 21, 22, 25, 1.5].map((n) => pl.t('days', { n }))).toEqual(['0 dni', '1 dzień', '2 dni', '5 dni', '12 dni', '21 dni', '22 dni', '25 dni', '1,5 dnia']);
    const uk = await makeI18n(resources, { lng: 'uk' });
    expect([1, 21, 22, 25, 101, 111].map((n) => uk.t('days', { n }))).toEqual(['1 день', '21 день', '22 дні', '25 днів', '101 день', '111 днів']);
    const cs = await makeI18n(resources, { lng: 'cs' });
    expect([1, 3, 5, 1.5].map((n) => cs.t('days', { n }))).toEqual(['1 den', '3 dny', '5 dní', '1,5 dne']);
    const sk = await makeI18n(resources, { lng: 'sk' });
    expect([1, 3, 5, 1.5].map((n) => sk.t('days', { n }))).toEqual(['1 deň', '3 dni', '5 dní', '1,5 dňa']);
    const de = await makeI18n(resources, { lng: 'de' });
    expect([0, 1, 2].map((n) => de.t('days', { n }))).toEqual(['0 Tage', '1 Tag', '2 Tage']);
  });

  it('a message missing the "few" branch silently falls back to "other" (no error): why checkCatalogs must require the full category set', async () => {
    const i = await makeI18n({ pl: { translation: { d: '{n, plural, one {# dzień} many {# dni} other {# dnia}}' } } }, { lng: 'pl' });
    expect(i.t('d', { n: 2 })).toBe('2 dnia'); // "few" absent -> other (grammatically wrong for 2), no throw, no log
  });

  it('English fallback text rendered with the TARGET locale: uk "one" covers 21 (EN "one" branch is wrong there), fr "one" covers 0 and 1.5', async () => {
    const en = '{n, plural, one {# day} other {# days}}';
    const uk = await makeI18n({ uk: { translation: { d: en } } }, { lng: 'uk' });
    const fr = await makeI18n({ fr: { translation: { d: en } } }, { lng: 'fr' });
    expect(uk.t('d', { n: 21 })).toBe('21 day');
    expect([0, 1.5].map((n) => fr.t('d', { n }))).toEqual(['0 day', '1,5 day']);
  });
});

describe('A3(b) select and several variables', () => {
  it('select with other, two plurals and a nested select inside one message (i18next native plural cannot do this)', async () => {
    const i = await makeI18n({
      en: { translation: {
        ride: '{market, select, PL {Ride in Poland} US {Ride in the US} other {Ride elsewhere}}',
        two: '{name} has {days, plural, one {# day} other {# days}} and {hours, plural, one {# hour} other {# hours}} left',
        nested: '{kind, select, sensor {{n, plural, one {# sensor} other {# sensors}}} pump {{n, plural, one {# pump} other {# pumps}}} other {# things}}',
      } },
    });
    expect(i.t('ride', { market: 'PL' })).toBe('Ride in Poland');
    expect(i.t('ride', { market: 'US' })).toBe('Ride in the US');
    expect(i.t('ride', { market: 'XX' })).toBe('Ride elsewhere');
    expect(i.t('two', { name: 'Ann', days: 1, hours: 5 })).toBe('Ann has 1 day and 5 hours left');
    expect(i.t('nested', { kind: 'pump', n: 3 })).toBe('3 pumps');
    expect(i.t('nested', { kind: 'sensor', n: 1 })).toBe('1 sensor');
  });
});

describe('A3(c) flat keys with dots, nsSeparator:false, keySeparator:false', () => {
  it('resolves account.alerts.rule.low.title and keys with a colon; legacy native plural suffix keys are NOT resolved under ICU', async () => {
    const i = await makeI18n({
      en: { translation: {
        'account.alerts.rule.low.title': 'Low glucose',
        'site.meta.title': 'Title: {brand}',
        'weird: key?': 'colon key',
        days_count_one: '{{count}} day', days_count_other: '{{count}} days',
      } },
    }, { defaultVariables: { brand: 'GlucareHub' } });
    expect(i.t('account.alerts.rule.low.title')).toBe('Low glucose');
    expect(i.t('site.meta.title')).toBe('Title: GlucareHub');
    expect(i.t('weird: key?')).toBe('colon key');
    // i18nFormat.addLookupKeys adds no plural suffixes: the old key is "missing" and t() returns the key itself
    expect(i.t('days_count', { count: 3 })).toBe('days_count');
  });

  it('a missing key returns the key; defaultValue still works through the ICU path (problemMessage() relies on defaultValue: "")', async () => {
    const i = await makeI18n({ en: { translation: {} } });
    expect(i.t('nope.key')).toBe('nope.key');
    expect(i.t('nope.key', { defaultValue: '' })).toBe('');
    expect(i.t('nope.key', { defaultValue: 'Hi {name}', name: 'Ann' })).toBe('Hi Ann');
    expect(i.exists('nope.key')).toBe(false);
  });
});

describe('A3(d) default variables (brand, market, term_a1c) in ICU mode', () => {
  it('i18next options.interpolation.defaultVariables ARE passed to the ICU formatter; call-site values override them', async () => {
    const i = await makeI18n({
      en: { translation: {
        hello: 'Welcome to {brand}',
        term: 'Your {term_a1c} is {value}',
        mkt: '{market, select, PL {PL variant} US {US variant} other {default variant}}',
      } },
    }, { defaultVariables: { brand: 'GlucareHub', term_a1c: 'HbA1c', market: 'PL' } });
    expect(i.t('hello')).toBe('Welcome to GlucareHub');
    expect(i.t('term', { value: '6.5%' })).toBe('Your HbA1c is 6.5%');
    expect(i.t('hello', { brand: 'Other' })).toBe('Welcome to Other');
    expect(i.t('mkt')).toBe('PL variant');
    expect(i.t('mkt', { market: 'US' })).toBe('US variant');
    // the same through getFixedT (what DeletionCountdown does today)
    expect(i.getFixedT('en')('hello')).toBe('Welcome to GlucareHub');
  });

  it('defaults can change after init (options object is read on every call), but React is not told: per-call injection (useT) is what re-renders', async () => {
    const i = await makeI18n({ en: { translation: { term: 'Your {term_a1c}' } } }, { defaultVariables: { term_a1c: 'HbA1c' } });
    expect(i.t('term')).toBe('Your HbA1c');
    (i.options.interpolation as { defaultVariables: Record<string, string> }).defaultVariables = { term_a1c: 'A1C' };
    expect(i.t('term')).toBe('Your A1C');
  });

  it('the legacy {{brand}} placeholder is NOT substituted in ICU mode (parse error -> raw text): the adapter must rewrite it', async () => {
    const i = await makeI18n({ en: { translation: { old: 'Hello {{brand}}' } } }, { defaultVariables: { brand: 'GlucareHub' } });
    expect(i.t('old')).toBe('Hello {{brand}}');
  });
});

describe('A3(e) getFixedT(lang)', () => {
  it('formats with the requested locale regardless of the active language, with plural rules and number formatting of that locale', async () => {
    const i = await makeI18n(resources, { lng: 'en' });
    expect(i.getFixedT('pl')('days', { n: 2 })).toBe('2 dni');
    expect(i.getFixedT('pl')('days', { n: 1.5 })).toBe('1,5 dnia');
    expect(i.getFixedT('uk')('days', { n: 21 })).toBe('21 день');
    expect(i.getFixedT('de')('days', { n: 1 })).toBe('1 Tag');
    expect(i.getFixedT('en')('days', { n: 2 })).toBe('2 days');
    expect(i.t('days', { n: 2 })).toBe('2 days'); // active language unchanged
    expect(i.t('days', { n: 2, lng: 'cs' })).toBe('2 dny'); // lng option, same effect
  });
});

describe('A3(f) $t(key) nesting with ICU', () => {
  it('does NOT work: i18next skips its own interpolation/nesting when i18nFormat.parse exists, the text stays literal', async () => {
    const i = await makeI18n({ en: { translation: { brand_name: 'GlucareHub X', nest: 'Name: $t(brand_name)' } } });
    expect(i.t('nest')).toBe('Name: $t(brand_name)');
  });
});

describe('A3(g) ICU tags -> React elements without <Trans>', () => {
  const res = { pl: { translation: {
    legal: 'Przeczytaj <b>regulamin</b> i <link>politykę prywatności</link>.',
    mail: 'Napisz na {mail}.',
    selfClosing: 'Napisz na <privacyLink/>.',
    paired: 'Napisz na <mailto>privacy@example.com</mailto>.',
    nestedTags: '<b>Uwaga: <i>glukoza</i></b> {n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}',
  } } };

  it('t() leaves tags as literal text (i18next-icu passes ignoreTag:true)', async () => {
    const i = await makeI18n(res, { lng: 'pl' });
    expect(i.t('legal')).toBe('Przeczytaj <b>regulamin</b> i <link>politykę prywatności</link>.');
  });

  it('rich() renders <b> and <link> as real elements, with plural inside, no <Trans>', async () => {
    const i = await makeI18n(res, { lng: 'pl' });
    const { container } = render(<p>{rich(i, 'legal', {}, { b: (c) => <b>{c}</b>, link: (c) => <a href="/privacy">{c}</a> })}</p>);
    expect(container.innerHTML).toBe('<p>Przeczytaj <b>regulamin</b> i <a href="/privacy">politykę prywatności</a>.</p>');
    const r2 = render(<p>{rich(i, 'nestedTags', { n: 3 }, { b: (c) => <b>{c}</b>, i: (c) => <i>{c}</i> })}</p>);
    expect(r2.container.innerHTML).toBe('<p><b>Uwaga: <i>glukoza</i></b> 3 dni</p>');
  });

  it('a React element can be passed as a plain argument {mail}; a self-closing <privacyLink/> is literal text in ICU (cannot be turned into an element), the paired form works', async () => {
    const i = await makeI18n(res, { lng: 'pl' });
    const a = render(<p>{rich(i, 'mail', { mail: <a href="mailto:x@y.z">x@y.z</a> })}</p>);
    expect(a.container.innerHTML).toBe('<p>Napisz na <a href="mailto:x@y.z">x@y.z</a>.</p>');
    const b = render(<p>{rich(i, 'selfClosing', {}, { privacyLink: () => <a>X</a> })}</p>);
    expect(b.container.innerHTML).toBe('<p>Napisz na &lt;privacyLink/&gt;.</p>');
    const c = render(<p>{rich(i, 'paired', {}, { mailto: (ch) => <a href="mailto:privacy@example.com">{ch}</a> })}</p>);
    expect(c.container.innerHTML).toBe('<p>Napisz na <a href="mailto:privacy@example.com">privacy@example.com</a>.</p>');
  });

  it('a missing tag function throws (MissingValueError): the helper must be called with every tag the message uses', async () => {
    const i = await makeI18n(res, { lng: 'pl' });
    expect(() => rich(i, 'legal', {}, { b: (c) => <b>{c}</b> })).toThrow(/link/);
  });
});

describe('A3(h) error handling', () => {
  const res = { en: { translation: { greet: 'Hi {name}, {n, plural, one {# day} other {# days}}', broken: 'Hi {n, plural, one {# day}', ok: 'Fine {x}' } },
    pl: { translation: { greet: 'Cześć {name}, {n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}', broken: 'Zepsute {n, plural, one {#}' } } };

  it('default handler: no throw, the raw unsubstituted ICU text is returned (both for a missing argument and for a syntax error)', async () => {
    const i = await makeI18n(res);
    expect(i.t('greet', { n: 1 })).toBe('Hi {name}, {n, plural, one {# day} other {# days}}');
    expect(i.t('broken', { n: 1 })).toBe('Hi {n, plural, one {# day}');
  });

  it('parseErrorHandler(err, key, res, options) receives the error, the key, the raw text and the merged options; it covers parse AND format errors', async () => {
    const calls: Array<{ name: string; code?: string; key: string; vars: unknown }> = [];
    const i = await makeI18n(res, { defaultVariables: { brand: 'GlucareHub' }, icu: { parseErrorHandler: (err, key, _res, options) => {
      calls.push({ name: err.constructor.name, code: (err as { code?: string }).code, key, vars: options });
      return `[${key}]`;
    } } });
    expect(i.t('greet', { n: 1 })).toBe('[greet]');
    expect(i.t('broken', { n: 1 })).toBe('[broken]');
    expect(calls.map((c) => [c.name, c.code ?? '', c.key])).toEqual([['MissingValueError', 'MISSING_VALUE', 'greet'], ['SyntaxError', '', 'broken']]);
    expect((calls[0]!.vars as Record<string, unknown>).brand).toBe('GlucareHub'); // default variables are part of options
  });

  it('plan behaviour: log + English text for other languages, throw in tests; the handler has no lng argument, so EN is fetched through getFixedT(en) with a re-entrancy guard', async () => {
    const log = vi.fn();
    let inHandler = false;
    let inst: Awaited<ReturnType<typeof makeI18n>> | undefined;
    const handler = (err: Error, key: string, raw: string, options: Record<string, unknown>) => {
      log(`${err.constructor.name} ${key}`);
      if (inHandler) return raw; // EN text broken too: give up with the raw text instead of recursing
      inHandler = true;
      try { return inst!.getFixedT('en')(key, options); } finally { inHandler = false; }
    };
    inst = await makeI18n(res, { lng: 'pl', icu: { parseErrorHandler: handler as never } });
    expect(inst.t('broken', { n: 1 })).toBe('Hi {n, plural, one {# day}'); // PL and EN both broken: raw EN text, no infinite loop
    expect(inst.t('greet', { n: 2 })).toBe('Hi {name}, {n, plural, one {# day} other {# days}}'); // {name} missing: PL fails, EN fails too -> raw EN text
    expect(inst.t('greet', { n: 2, name: 'Ann' })).toBe('Cześć Ann, 2 dni'); // happy path unaffected
    expect(log).toHaveBeenCalled();

    // strict variant for tests: the handler rethrows and t() propagates the exception
    const strict = await makeI18n(res, { icu: { parseErrorHandler: (err) => { throw err; } } });
    expect(() => strict.t('greet', { n: 1 })).toThrow(/name/);
    expect(() => strict.t('broken')).toThrow();
  });

  it('an argument that is present but undefined or null renders as empty text, no error (only an ABSENT key throws)', async () => {
    const i = await makeI18n(res, { icu: { parseErrorHandler: (err) => { throw err; } } });
    expect(i.t('ok', { x: undefined })).toBe('Fine ');
    expect(i.t('ok', { x: null as unknown as string })).toBe('Fine ');
    expect(() => i.t('ok')).toThrow();
  });

  it('memoization: the parsed message is cached per lng.ns.key, a repeated call does not re-parse; replacing a resource without clearing the cache keeps the OLD text', async () => {
    const i = await makeI18n({ en: { translation: { m: 'one {x}' } } });
    expect(i.t('m', { x: 1 })).toBe('one 1');
    i.addResourceBundle('en', 'translation', { m: 'two {x}' }, true, true);
    expect(i.t('m', { x: 1 })).toBe('one 1'); // stale cache (key lng.ns.key): bindI18nStore 'added' or clearCache() needed when resources are replaced
    (i as unknown as { ICU: { clearCache(): void } }).ICU.clearCache();
    expect(i.t('m', { x: 1 })).toBe('two 1');
  });
});
