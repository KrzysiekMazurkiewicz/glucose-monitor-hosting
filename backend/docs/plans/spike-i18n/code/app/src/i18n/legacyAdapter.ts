// SPIKE: runtime version of the plan's "adapter legacy" (the real one is a Vite plugin at build time): {{x}} -> {x} and the
// native i18next plural family days_count_{one,few,many,other} merged into ONE ICU plural. lim_* families stay (picked by suffix in code).
const VAR = /\{\{\s*([\w.]+)\s*\}\}/g;
const MERGE = /^(days_count)_(one|few|many|other)$/;
const CATS = ['one', 'few', 'many', 'other'] as const;

export function adaptLegacy(json: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const plural = new Map<string, Record<string, string>>();
  for (const [k, v] of Object.entries(json)) {
    const icu = v.replace(VAR, '{$1}');
    const m = MERGE.exec(k);
    if (m) {
      const forms = plural.get(m[1]!) ?? {};
      forms[m[2]!] = icu;
      plural.set(m[1]!, forms);
    } else out[k] = icu;
  }
  for (const [base, forms] of plural) out[base] = `{count, plural, ${CATS.filter((c) => forms[c] != null).map((c) => `${c} {${forms[c]}}`).join(' ')}}`;
  return out;
}
