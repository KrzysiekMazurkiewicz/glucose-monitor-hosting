import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isCountryCode } from '../../src/domain/country.js';
import { CURRENCIES, suggestCurrency } from '../../src/services/plans.js';

/*
 * qa/contract/vectors/currency.json is the country → currency rule the app and the backend share. The app checks the same file on its
 * `currencyForCountry` (app/src/features/landing/currencyVectors.test.ts); this file checks the backend's `suggestCurrency`, with the country
 * given as the CF-IPCountry header and no Accept-Language. The file is only read here, never written: a change of the rule changes the file
 * and both sides in one pull request.
 */

const VECTORS = new URL('../../../qa/contract/vectors/currency.json', import.meta.url);
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { byCurrency: Record<string, string[]>; marketKeys: Record<string, string> };
const rows = Object.entries(vectors.byCurrency).flatMap(([currency, codes]) => codes.map((code) => [code, currency] as const));

/** every code the backend accepts, found by trying all 676 two-letter combinations */
const accepted = (): string[] => {
  const out: string[] = [];
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    if (isCountryCode(code)) out.push(code);
  }
  return out;
};

describe('qa/contract/vectors/currency.json on the backend', () => {
  it('names every country the backend accepts exactly once, under a currency the backend sells in', () => {
    expect(rows.map(([code]) => code).sort()).toEqual(accepted());
    for (const currency of Object.keys(vectors.byCurrency)) expect(CURRENCIES, currency).toContain(currency);
  });

  it('is what suggestCurrency answers for every country of the CF-IPCountry header', () => {
    for (const [code, currency] of rows) expect(suggestCurrency(code, undefined), code).toBe(currency);
  });
});
