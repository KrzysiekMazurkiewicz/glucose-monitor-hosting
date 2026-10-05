// B2: ICU / Intl facts of the runtime. Prints one JSON document. Run under Node 24 (container) and Node 26 (host) and diff.
const out = {};
out.node = process.versions.node;
out.icu = process.versions.icu;
out.unicode = process.versions.unicode;
out.cldr = process.versions.cldr;
out.tz = process.versions.tz;
out.icuConfig = { icu_small: process.config.variables.icu_small, icu_full: process.config.variables.icu_full ?? null, icu_gyp_path: process.config.variables.icu_gyp_path ?? null };

const LANGS = ['pl', 'cs', 'sk', 'uk', 'de', 'en'];
const NUMS = [0, 1, 2, 5, 12, 21, 22, 25, 1.5];
out.pluralCardinal = Object.fromEntries(LANGS.map((l) => [l, NUMS.map((n) => `${n}:${new Intl.PluralRules(l).select(n)}`).join(' ')]));
out.pluralCategoriesPerLocale = Object.fromEntries(LANGS.map((l) => [l, new Intl.PluralRules(l).resolvedOptions().pluralCategories.join(',')]));

const hex = (s) => [...s].map((c) => c.codePointAt(0) > 127 ? `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}` : c).join('');
const LOCALES = ['en-US', 'en-GB', 'pl-PL', 'de-DE', 'uk-UA', 'cs-CZ', 'sk-SK'];
// 05:07 and 17:07 UTC, zone UTC so the numbers are stable
const T = [Date.UTC(2026, 9, 5, 5, 7), Date.UTC(2026, 9, 5, 17, 7), Date.UTC(2026, 9, 5, 0, 5)];
out.time = {};
for (const loc of LOCALES) {
  const row = {};
  for (const hc of ['h12', 'h23']) {
    const f = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit', hourCycle: hc, timeZone: 'UTC' });
    row[hc] = T.map((t) => {
      const parts = f.formatToParts(t);
      const day = parts.find((p) => p.type === 'dayPeriod')?.value ?? null;
      const hour = parts.find((p) => p.type === 'hour')?.value;
      const minute = parts.find((p) => p.type === 'minute')?.value;
      // the plan's rule: 24 h = HH:mm ; 12 h = h:mm + plain space + local day period from formatToParts
      const planned = hc === 'h23' ? `${hour.padStart(2, '0')}:${minute}` : `${hour}:${minute} ${day}`;
      return { raw: hex(f.format(t)), planned: hex(planned), dayPeriod: day === null ? null : hex(day), partTypes: parts.map((p) => p.type).join(',') };
    });
  }
  out.time[loc] = row;
}
// midnight in h23: "00:05" (hour12:false in some engines gives "24:05")
out.midnight = Object.fromEntries(LOCALES.map((loc) => [loc, hex(new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }).format(T[2]))]));
// what each locale does by default (hourCycle resolved)
out.defaultHourCycle = Object.fromEntries(LOCALES.map((loc) => [loc, new Intl.DateTimeFormat(loc, { hour: 'numeric', timeZone: 'UTC' }).resolvedOptions().hourCycle]));

out.numbers = Object.fromEntries(['uk-UA', 'pl-PL', 'cs-CZ', 'de-DE', 'en-GB', 'fr-FR'].map((loc) => {
  const nf = new Intl.NumberFormat(loc, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const parts = nf.formatToParts(-5.5);
  return [loc, { fmt: hex(nf.format(5.5)), neg: hex(nf.format(-0.5)), decimal: hex(parts.find((p) => p.type === 'decimal')?.value ?? ''), minus: hex(parts.find((p) => p.type === 'minusSign')?.value ?? ''), grouping1234567: hex(new Intl.NumberFormat(loc).format(1234567.5)), numberingSystem: nf.resolvedOptions().numberingSystem, digits: hex(new Intl.NumberFormat(loc).format(1234567890)) }];
}));

const wi = (loc) => { const L = new Intl.Locale(loc); let w = null; let h = null; try { w = typeof L.getWeekInfo === 'function' ? L.getWeekInfo() : (L.weekInfo ?? null); } catch (e) { w = `ERR ${e.message}`; } try { h = typeof L.getHourCycles === 'function' ? L.getHourCycles() : (L.hourCycles ?? null); } catch (e) { h = `ERR ${e.message}`; } return { hasGetWeekInfo: typeof L.getWeekInfo, hasGetHourCycles: typeof L.getHourCycles, hasWeekInfoProp: 'weekInfo' in L, weekInfo: w, hourCycles: h }; };
out.localeInfo = Object.fromEntries(['pl-PL', 'en-US', 'en-GB', 'de-DE', 'uk-UA', 'cs-CZ'].map((l) => [l, wi(l)]));

out.supported = {
  dateTimeFormat: Intl.DateTimeFormat.supportedLocalesOf(['pl', 'cs', 'sk', 'uk', 'de', 'en-GB', 'es', 'fr', 'nl', 'xx-YY']).join(','),
  pluralRules: Intl.PluralRules.supportedLocalesOf(['pl', 'cs', 'sk', 'uk', 'de', 'en-GB', 'es', 'fr', 'nl']).join(','),
  timeZones: Intl.supportedValuesOf('timeZone').length,
  hasEuropeWarsaw: Intl.supportedValuesOf('timeZone').includes('Europe/Warsaw'),
  hasKyiv: Intl.supportedValuesOf('timeZone').includes('Europe/Kyiv'),
};
out.relative = { pl: hex(new Intl.RelativeTimeFormat('pl', { numeric: 'auto' }).format(-2, 'day')), uk: hex(new Intl.RelativeTimeFormat('uk').format(-5, 'minute')) };
out.month = { pl: hex(new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(T[0])), uk: hex(new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(T[0])), de: hex(new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(T[0])) };
console.log(JSON.stringify(out, null, 1));
