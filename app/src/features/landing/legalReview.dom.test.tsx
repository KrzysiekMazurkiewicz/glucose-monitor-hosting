import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en.json';
import i18n from '@/i18n';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { LEGAL_REVIEW_KEYS, legalReview } from './legalReview';
import { resetMarketStore } from './marketStore';

beforeEach(async () => {
  window.localStorage.clear();
  clearCachedPlans();
  resetMarketStore();
  window.history.replaceState(null, '', '/');
  Object.defineProperty(window.navigator, 'languages', { value: ['en'], configurable: true });
  Object.defineProperty(window.navigator, 'language', { value: 'en', configurable: true });
  await setupI18n('en');
});
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
});

/** renders a page as a visitor of `country` and returns what is marked for the lawyer on it */
async function marksOn(path: string, country: string): Promise<{ key: string; text: string }[]> {
  cleanup();
  resetMarketStore(); // a fresh page load with ?country= in the URL
  window.history.replaceState(null, '', `/?country=${country}`);
  renderApp(path, makeApi());
  await screen.findByRole('heading', { level: 1 });
  return marks();
}

/** a panel screen that shows glucose (Today), signed in: the "not a medical device" line under its heading */
async function marksOnPanel(): Promise<{ key: string; text: string }[]> {
  cleanup();
  renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
  await screen.findByTestId('medical-notice');
  return marks();
}

const marks = () => [...document.querySelectorAll('[data-legal-review]')].map((el) => ({ key: el.getAttribute('data-legal-review')!, text: el.textContent ?? '' }));

describe('texts for legal review are marked in the DOM (P1 §7, "mark them in the code")', () => {
  it('legalReview() marks a listed key and nothing else', () => {
    expect(legalReview('lx_eu')).toEqual({ 'data-legal-review': 'lx_eu' });
    expect(legalReview('lx_unknown')).toEqual({});
    expect(legalReview('ls_pl_h')).toEqual({}); // the Polish school pack names no official document: not on the list
  });

  it('every key of LEGAL_REVIEW_KEYS is marked on the page of the market that shows it, on the sentence of its own key – and no other sentence is marked', async () => {
    const seen = new Map<string, string>();
    for (const [path, country] of [['/', 'PL'], ['/', 'GB'], ['/', 'US'], ['/', 'UA'], ['/migrate', 'DE']] as const) {
      for (const mark of await marksOn(path, country)) seen.set(mark.key, mark.text);
    }
    for (const mark of await marksOnPanel()) seen.set(mark.key, mark.text);
    expect([...seen.keys()].sort()).toEqual([...LEGAL_REVIEW_KEYS].sort());
    const english = en as Record<string, string>;
    for (const [key, text] of seen) {
      const wanted = english[key]!;
      // a sentence with a placeholder (the e-mail address of step 2) is filled by the page: its first words must still be the key's own
      if (wanted.includes('{{')) expect(text, key).toContain(wanted.slice(0, wanted.indexOf('{{')));
      else expect(text, key).toBe(wanted);
    }
  });
});
