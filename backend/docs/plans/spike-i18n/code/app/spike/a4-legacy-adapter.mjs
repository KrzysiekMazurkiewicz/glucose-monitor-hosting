// A4: legacy adapter check. READ-ONLY on the repo: reads src/i18n/locales/{en,pl,de}.json, converts {{x}} -> {x} and parses
// EVERY message with intl-messageformat (mode A = ignoreTag:true, what i18next-icu does; mode B = ignoreTag:false, what backend msg()
// and a rich() helper would do). Also compares the ICU output with the legacy i18next rendering (markers instead of values) to catch
// silent semantic changes, and tests merging the plural-suffix families into one ICU plural.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import i18next from 'i18next';
import ICU from 'i18next-icu';
import { IntlMessageFormat } from 'intl-messageformat';

const root = process.argv[2] ?? '.';
const outJson = process.argv[3];
const LANGS = ['en', 'pl', 'de'];
const L = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(path.join(root, 'src/i18n/locales', `${l}.json`), 'utf8'))]));

const VAR_RE = /\{\{\s*([\w.]+)\s*\}\}/g;
const toIcu = (s) => s.replace(VAR_RE, '{$1}');
const markers = (s) => [...s.matchAll(VAR_RE)].map((m) => m[1]);
const legacyRender = (s) => s.replace(VAR_RE, (_, n) => `⟦${n}⟧`);

const problems = []; // {key, lang, mode, kind, reason, text}
const stats = { messages: 0, parseErrorsA: 0, parseErrorsB: 0, semanticA: 0, semanticB: 0 };
const kinds = {};
for (const lang of LANGS) {
  for (const [key, msg] of Object.entries(L[lang])) {
    stats.messages++;
    const icu = toIcu(msg);
    const vars = Object.fromEntries(markers(msg).map((n) => [n, `⟦${n}⟧`]));
    for (const [mode, ignoreTag] of [['A', true], ['B', false]]) {
      try {
        const out = new IntlMessageFormat(icu, lang, undefined, { ignoreTag }).format(vars);
        if (out !== legacyRender(msg)) {
          stats[`semantic${mode}`]++;
          problems.push({ key, lang, mode, kind: 'semantic', reason: 'output differs from legacy rendering', icu: icu.slice(0, 160), got: String(out).slice(0, 160) });
        }
      } catch (e) {
        stats[`parseErrors${mode}`]++;
        problems.push({ key, lang, mode, kind: 'parse', reason: String(e.message).split('\n')[0].slice(0, 140), icu: icu.slice(0, 160) });
      }
    }
  }
}
// a message that fails in both modes counts once per mode; summarize unique (key,lang)
const uniq = (arr) => [...new Set(arr)];
const summarize = (mode, kind) => uniq(problems.filter((p) => p.mode === mode && p.kind === kind).map((p) => `${p.lang}.${p.key}`));

// ---- special characters census (on the ORIGINAL legacy text, not parse results)
const census = { apostrophe: [], hash: [], lt: [], gt: [], braceAfterConversion: [], selfClosingTag: [], dotVar: [], nonWordVar: [] };
for (const lang of LANGS) {
  for (const [key, msg] of Object.entries(L[lang])) {
    const icu = toIcu(msg);
    const id = `${lang}.${key}`;
    if (/'/.test(msg)) census.apostrophe.push({ id, text: msg.slice(0, 110), nextToBraceOrAngle: /'[{}<>#]|[{}<>#]'/.test(icu) });
    if (/#/.test(msg)) census.hash.push({ id, text: msg.slice(0, 110) });
    if (/</.test(msg)) census.lt.push({ id, text: msg.slice(0, 130), selfClosingTag: /<\w+\s*\/>/.test(msg) });
    if (/>/.test(msg) && !/</.test(msg)) census.gt.push({ id, text: msg.slice(0, 110) });
    if (/[{}]/.test(icu.replace(/\{\w+\}/g, ''))) census.braceAfterConversion.push({ id, text: msg.slice(0, 110) });
    if (/<\w+\s*\/>/.test(msg)) census.selfClosingTag.push(id);
    if (/\{\{\s*[\w]*\.[\w.]*\s*\}\}/.test(msg)) census.dotVar.push(id);
    if (/\{\{[^}]*[^\w\s}.][^}]*\}\}/.test(msg)) census.nonWordVar.push(id);
  }
}

// ---- plural-suffix families (by suffix) and which of them the code picks by suffix manually
const SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'];
const fam = {};
for (const key of Object.keys(L.en)) {
  const m = key.match(/^(.*)_(zero|one|two|few|many|other)$/);
  if (m) (fam[m[1]] ??= []).push(m[2]);
}
const MANUAL = new Set(['lim_acc', 'lim_min', 'lim_fit', 'lim_impact', 'lim_h', 'lim_m']); // features/admin/limits/model.ts picks lim_*_<cat> via Intl.PluralRules
const families = Object.entries(fam).map(([base, suf]) => ({
  base,
  suffixes: suf.sort(),
  complete: ['one', 'few', 'many', 'other'].every((s) => suf.includes(s)),
  usage: MANUAL.has(base) ? 'manual suffix in code (features/admin/limits/model.ts): leave as separate keys' : base === 'days_count' ? 'native i18next plural: t(\'days_count\', {count}) at 4 call sites: merge to ICU plural' : 'single "_other" key = not a plural family (word "Other")',
}));

// ---- merge test for days_count: legacy i18next (suffix plural) vs ICU merged message, n = 0..300 + fractions
function merge(lang, base, countVar = 'count') {
  const forms = {};
  for (const s of ['one', 'few', 'many', 'other']) forms[s] = toIcu(L[lang][`${base}_${s}`]);
  const same = (a, b) => a === b;
  // collapse branches identical to `other` only for readability of the generated message (keeps required `other`)
  const body = Object.entries(forms).filter(([s, f]) => s === 'other' || !same(f, forms.other) || ['pl', 'uk', 'cs', 'sk'].includes(lang)).map(([s, f]) => `${s} {${f}}`).join(' ');
  return `{${countVar}, plural, ${body}}`;
}
const mergeResults = {};
const legacyRes = Object.fromEntries(LANGS.map((l) => [l, { translation: L[l] }]));
const legacyI18n = i18next.createInstance();
await legacyI18n.init({ lng: 'en', fallbackLng: false, resources: legacyRes, interpolation: { escapeValue: false }, keySeparator: false, nsSeparator: false });
for (const base of ['days_count']) {
  for (const lang of LANGS) {
    const merged = merge(lang, base);
    const icuI18n = i18next.createInstance();
    await icuI18n.use(new ICU()).init({ lng: lang, fallbackLng: false, resources: { [lang]: { translation: { [base]: merged } } }, interpolation: { escapeValue: false }, keySeparator: false, nsSeparator: false });
    const nums = [...Array.from({ length: 301 }, (_, i) => i), 1.5, 2.5, 1000, 1001];
    const diffs = [];
    for (const n of nums) {
      const a = legacyI18n.getFixedT(lang)(base, { count: n });
      const b = icuI18n.t(base, { count: n });
      if (a !== b) diffs.push({ n, legacy: a, icu: b });
    }
    mergeResults[`${base}.${lang}`] = { merged, checked: nums.length, diffs: diffs.slice(0, 8), diffCount: diffs.length };
  }
}

const result = {
  stats,
  uniqueParseFailures: { A_ignoreTag: summarize('A', 'parse'), B_tags: summarize('B', 'parse') },
  uniqueSemanticDiffs: { A_ignoreTag: summarize('A', 'semantic'), B_tags: summarize('B', 'semantic') },
  problems: problems.slice(0, 80),
  census: { counts: Object.fromEntries(Object.entries(census).map(([k, v]) => [k, v.length])), ...census },
  families,
  mergeResults,
};
if (outJson) writeFileSync(outJson, JSON.stringify(result, null, 2));

console.log('messages checked:', stats.messages, `(= ${LANGS.length} langs x ${Object.keys(L.en).length} keys)`);
console.log('parse errors  A (ignoreTag:true, i18next-icu):', stats.parseErrorsA, '| B (tags on, backend/rich):', stats.parseErrorsB);
console.log('semantic diffs A:', stats.semanticA, '| B:', stats.semanticB);
console.log('unique parse failures A:', result.uniqueParseFailures.A_ignoreTag);
console.log('unique parse failures B:', result.uniqueParseFailures.B_tags);
console.log('unique semantic diffs A:', result.uniqueSemanticDiffs.A_ignoreTag);
console.log('unique semantic diffs B:', result.uniqueSemanticDiffs.B_tags);
console.log('census counts:', JSON.stringify(result.census.counts));
for (const p of problems.slice(0, 30)) console.log(' ', p.mode, p.kind, `${p.lang}.${p.key}`, '|', p.reason, p.got ? `| got: ${p.got}` : '');
console.log('apostrophes:'); for (const a of census.apostrophe.slice(0, 20)) console.log('  ', a.id, a.nextToBraceOrAngle ? '[NEXT TO BRACE/ANGLE]' : '', '|', a.text);
console.log('hash:'); for (const a of census.hash) console.log('  ', a.id, '|', a.text);
console.log('lt:'); for (const a of census.lt) console.log('  ', a.id, a.selfClosingTag ? '[self-closing tag]' : '[bare <]', '|', a.text);
console.log('families:'); for (const f of families) console.log('  ', f.base.padEnd(12), f.suffixes.join(','), '|', f.usage);
console.log('plural merge results:'); for (const [k, v] of Object.entries(mergeResults)) console.log('  ', k, 'checked', v.checked, 'diffs', v.diffCount, v.diffs.length ? JSON.stringify(v.diffs.slice(0, 4)) : '', '\n      ', v.merged);
