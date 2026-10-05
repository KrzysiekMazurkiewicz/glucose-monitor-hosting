// B5: ICU parity harness. Usage: TZ=UTC node b5-parity.mjs <absolute path to intl-messageformat/index.js> > out.json
// 20 messages x locales x values (plural pl/cs/sk/uk/de/en, select, tags, number/date, offset, ordinal, errors) -> one flat JSON object.
// Run it with the front's 11.x and the backend's 12.x (host Node 26 and container Node 24) and diff the JSON files.
const { default: IntlMessageFormat } = await import(process.argv[2]);

const T0 = Date.UTC(2026, 9, 5, 17, 7, 30);
const tagFns = { b: (c) => `[b:${c.join('')}]`, link: (c) => `[link:${c.join('')}]`, i: (c) => `[i:${c.join('')}]` };
const NUMS = [0, 1, 2, 3, 4, 5, 11, 12, 21, 22, 25, 101, 112, 1.5, 2.5];

const cases = [
  ['01 pl plural', 'pl-PL', '{n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}', NUMS.map((n) => ({ n }))],
  ['02 cs plural', 'cs-CZ', '{n, plural, one {# den} few {# dny} many {# dne} other {# dní}}', NUMS.map((n) => ({ n }))],
  ['03 uk plural', 'uk-UA', '{n, plural, one {# день} few {# дні} many {# днів} other {# дня}}', NUMS.map((n) => ({ n }))],
  ['04 sk plural', 'sk-SK', '{n, plural, one {# deň} few {# dni} many {# dňa} other {# dní}}', NUMS.map((n) => ({ n }))],
  ['05 de plural', 'de-DE', '{n, plural, one {# Tag} other {# Tage}}', NUMS.map((n) => ({ n }))],
  ['06 en plural =0', 'en-GB', '{n, plural, =0 {no days} one {# day} other {# days}}', NUMS.map((n) => ({ n }))],
  ['07 select', 'pl-PL', '{market, select, PL {Polska} CZ {Czechy} US {USA} other {inny}} / {brand}', [{ market: 'PL', brand: 'X' }, { market: 'US', brand: 'X' }, { market: 'zz', brand: 'X' }, { market: 5, brand: 'X' }]],
  ['08 select in plural', 'en-GB', '{n, plural, one {{kind, select, a {# apple} other {# fruit}}} other {{kind, select, a {# apples} other {# fruits}}}}', [{ n: 1, kind: 'a' }, { n: 2, kind: 'a' }, { n: 1, kind: 'z' }, { n: 5, kind: 'z' }]],
  ['09 plural in select', 'pl-PL', '{who, select, mom {Mama: {n, plural, one {# alarm} few {# alarmy} many {# alarmów} other {# alarmu}}} other {Inni: {n}}}', [{ who: 'mom', n: 1 }, { who: 'mom', n: 3 }, { who: 'mom', n: 5 }, { who: 'dad', n: 5 }]],
  ['10 two plurals', 'pl-PL', '{d, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}} i {h, plural, one {# godzina} few {# godziny} many {# godzin} other {# godziny}}', [{ d: 1, h: 2 }, { d: 5, h: 5 }, { d: 22, h: 21 }, { d: 1.5, h: 0 }]],
  ['11 tags', 'pl-PL', 'Przeczytaj <b>regulamin</b> i <link>politykę</link>.', [tagFns]],
  ['12 nested tags + plural', 'pl-PL', '<b>Uwaga: <i>{n, plural, one {# alarm} other {# alarmy}}</i></b>', [{ ...tagFns, n: 1 }, { ...tagFns, n: 3 }]],
  ['13 # formatting', 'pl-PL', '{n, plural, other {#}}', [{ n: 1234.5 }, { n: 1234 }, { n: 12345 }, { n: 1234567.891 }, { n: -0.5 }]],
  ['13b # formatting uk/de/fr', 'uk-UA', '{n, plural, other {#}}', [{ n: 1234.5 }, { n: 1234567 }, { n: 0.25 }]],
  ['13c # de', 'de-DE', '{n, plural, other {#}}', [{ n: 1234.5 }, { n: 1234567 }]],
  ['14 number styles', 'pl-PL', '{n, number} | {p, number, percent} | {n, number, ::currency/EUR}', [{ n: 1234.5, p: 0.256 }]],
  ['15 apostrophes', 'en-GB', "It's {x}; don't; ''quoted''; '{'{x}'}'; l'{x}; 5 o'clock", [{ x: 1 }]],
  ['16 offset', 'en-GB', '{n, plural, offset:1 =0 {nobody} =1 {just you} one {you and # other} other {you and # others}}', [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 5 }]],
  ['17 selectordinal', 'en-GB', '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}', [1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map((n) => ({ n }))],
  ['18 date/time (TZ=UTC)', 'en-GB', '{d, date, short} {d, time, short} | {d, date, medium}', [{ d: new Date(T0) }]],
  ['18b date/time pl-PL', 'pl-PL', '{d, date, long} {d, time, short}', [{ d: new Date(T0) }]],
  ['19 runtime errors', 'en-GB', 'Hi {name}, {n, plural, one {#} other {#s}}', [{ n: 1 }, { name: 'A' }, {}, { name: undefined, n: 1 }, { name: null, n: 1 }, { name: 'A', n: 'x' }, { name: 'A', n: '5' }]],
  ['20 syntax errors', 'en-GB', null, ['{n, plural, one {#}', 'Hi {{x}}', '{}', '{n, foo, bar}', 'x <low y', '</b>', '{g, select, a {A}}', "{n, plural, other {'#'}}", '<b>x</i>', '{n, plural, one {a} one {b} other {c}}']],
  ['21 ignoreTag:true', 'en-GB', 'x <low y <b>bold</b> <privacyLink/> {n}', [{ n: 1 }]],
];

const errName = (e) => `THROWS ${e.constructor.name}/${e.code ?? String(e.message).split('\n')[0]}`;
const out = {};
for (const [name, loc, msg, inputs] of cases) {
  const rows = [];
  if (name.startsWith('20')) {
    for (const m of inputs) { try { rows.push(`${m} => ${JSON.stringify(new IntlMessageFormat(m, loc).format({ n: 1, x: 1, kind: 'a', g: 'a', b: (c) => c.join(''), i: (c) => c.join('') }))}`); } catch (e) { rows.push(`${m} => ${errName(e)}`); } }
  } else {
    const opts = name.startsWith('21') ? { ignoreTag: true } : undefined;
    for (const v of inputs) {
      try {
        const r = new IntlMessageFormat(msg, loc, undefined, opts).format(v);
        rows.push(`${JSON.stringify(Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function')))} => ${JSON.stringify(r)}`);
      } catch (e) { rows.push(`${JSON.stringify(Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function')))} => ${errName(e)}`); }
    }
  }
  out[name] = rows;
}
console.log(JSON.stringify(out, null, 1));
