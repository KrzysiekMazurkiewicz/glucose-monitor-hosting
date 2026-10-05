import i18next from 'i18next';
import ICU from 'i18next-icu';

const make = async (resources, opts = {}, icuOpts = {}) => {
  const inst = i18next.createInstance();
  await inst.use(new ICU(icuOpts)).init({
    lng: 'en', fallbackLng: false, keySeparator: false, nsSeparator: false,
    interpolation: { escapeValue: false, defaultVariables: { brand: 'GlucareHub', market: 'PL', term_a1c: 'HbA1c' } },
    resources, ...opts,
  });
  return inst;
};
const PL = '{n, plural, one {one} few {few} many {many} other {other}}';
const R = { en: { translation: { cat: PL, 'a.b.c': 'dotted {brand}', 'x:y': 'colon key', hello: 'Hi {name}, {n, plural, one {# day} other {# days}}', nest: 'Name: $t(brand_name) and {brand}', brand_name: 'GlucareHub X', legacy: 'Hi {{name}}', b: 'Read <b>this</b> and <link>that</link>.', lt: 'Glucose <70 mg/dL', lt2: 'a < b and 3 > 2' } },
  pl: { translation: { cat: PL, hello: 'Cześć {name}, {n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}' } },
  uk: { translation: { cat: PL } }, cs: { translation: { cat: PL } }, sk: { translation: { cat: PL } }, de: { translation: { cat: PL } } };
const i = await make(R);
const nums = [0, 1, 2, 3, 4, 5, 12, 21, 22, 25, 1.5];
for (const lng of ['pl', 'cs', 'sk', 'uk', 'de', 'en']) {
  const row = nums.map((n) => `${n}:${i.t('cat', { lng, n })}`);
  console.log(lng.padEnd(3), row.join(' '));
  const pr = new Intl.PluralRules(lng);
  console.log('   Intl', nums.map((n) => `${n}:${pr.select(n)}`).join(' '));
}
console.log('dotted', i.t('a.b.c'), '| colon', i.t('x:y'));
console.log('defaultVariables', i.t('a.b.c'), '| override', i.t('a.b.c', { brand: 'Other' }));
console.log('hello', i.t('hello', { name: 'Ann', n: 3 }), '|', i.t('hello', { name: 'Ann', n: 3, lng: 'pl' }), '|', i.getFixedT('pl')('hello', { name: 'Ann', n: 2 }));
console.log('nest', i.t('nest'));
console.log('legacy {{name}}', i.t('legacy', { name: 'Ann' }));
console.log('tags via t()', i.t('b'));
console.log('lt', i.t('lt'), '|', i.t('lt2'));
console.log('missing arg', i.t('hello', { n: 1 }));
console.log('missing key', i.t('nope.key'));
