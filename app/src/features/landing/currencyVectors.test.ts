import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES } from '@/lib/countries';
import { currencyForCountry } from './market';

/*
 * qa/contract/vectors/currency.json is the country → currency rule the app and the backend share. This file checks the app's `currencyForCountry`
 * on it; backend/test/unit/currency-vectors.test.ts checks the backend's `suggestCurrency` on the same file. It is only read here, never written.
 */

interface CurrencyVectors {
  byCurrency: Record<string, string[]>;
  marketKeys: Record<string, string>;
}

const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'qa', 'contract', 'vectors', 'currency.json');
const vectors = JSON.parse(readFileSync(FILE, 'utf8')) as CurrencyVectors;
const rows = Object.entries(vectors.byCurrency).flatMap(([currency, codes]) => codes.map((code) => [code, currency] as const));

describe('qa/contract/vectors/currency.json in the app', () => {
  it('names every country of lib/countries exactly once', () => {
    expect(rows.map(([code]) => code).sort()).toEqual([...COUNTRY_CODES].sort());
  });

  it('is what currencyForCountry answers for every country', () => {
    for (const [code, currency] of rows) expect(currencyForCountry(code), code).toBe(currency);
  });

  it('is what currencyForCountry answers for the two catch-alls of the picker (EU, OTHER)', () => {
    expect(Object.keys(vectors.marketKeys).sort()).toEqual(['EU', 'OTHER']);
    for (const [key, currency] of Object.entries(vectors.marketKeys)) expect(currencyForCountry(key), key).toBe(currency);
  });
});
