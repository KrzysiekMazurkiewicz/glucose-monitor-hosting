import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';

const src = readFileSync(join(process.cwd(), 'src/features/admin/console/Pricing.tsx'), 'utf8');
const locales = { pl, en, de } as Record<string, Record<string, string>>;

/** Strings that are the same in German and English because they are proper names, not copy. */
const PROPER = new Set<string>([]);

function keysUsed(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)) found.add(m[1]!);
  return [...found].sort();
}

describe('Pricing.tsx locale keys', () => {
  const keys = keysUsed(src);

  it('reads the keys the screen actually calls', () => {
    expect(keys).toEqual([
      'pricing_adm_all_plans',
      'pricing_adm_amount',
      'pricing_adm_cancel',
      'pricing_adm_code',
      'pricing_adm_col_code',
      'pricing_adm_col_discount',
      'pricing_adm_col_until',
      'pricing_adm_col_used',
      'pricing_adm_create',
      'pricing_adm_created',
      'pricing_adm_currency',
      'pricing_adm_dialog_h',
      'pricing_adm_dialog_p',
      'pricing_adm_disable',
      'pricing_adm_disabled',
      'pricing_adm_enable',
      'pricing_adm_expired',
      'pricing_adm_kind',
      'pricing_adm_kind_amt',
      'pricing_adm_kind_pct',
      'pricing_adm_max',
      'pricing_adm_new',
      'pricing_adm_no_end',
      'pricing_adm_none',
      'pricing_adm_note',
      'pricing_adm_pct',
      'pricing_adm_plans',
      'pricing_adm_plans_hint',
      'pricing_adm_promos',
      'pricing_adm_saving',
      'pricing_adm_sub',
      'pricing_adm_title',
      'pricing_adm_until',
      'pricing_adm_used_up',
      'pricing_loading',
    ]);
  });

  it('every key exists in PL, EN and DE, and German is not a copy of English', () => {
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      for (const lang of ['pl', 'en', 'de']) {
        expect(locales[lang]![k], `${lang}.${k}`).toBeTruthy();
      }
      if (!PROPER.has(k)) expect(de[k as keyof typeof de], `de.${k}`).not.toBe(en[k as keyof typeof en]);
    }
  });
});
