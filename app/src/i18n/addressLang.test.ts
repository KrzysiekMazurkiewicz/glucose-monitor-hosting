import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n, { LANG_KEY, changeLang, detectLang, langFromPath } from '@/i18n';
import { setupI18n } from '@/test/render';

beforeEach(async () => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  await setupI18n('en');
});
afterEach(async () => {
  window.history.replaceState(null, '', '/');
  await act(() => i18n.changeLanguage('en'));
});

describe('the language of a language address (/pl, /de/migrate)', () => {
  it('langFromPath reads only a lower-case active language prefix; plain, unknown and upper-case paths say nothing', () => {
    expect(langFromPath('/pl')).toBe('pl');
    expect(langFromPath('/de/migrate')).toBe('de');
    expect(langFromPath('/en')).toBe('en');
    for (const path of ['/', '/migrate', '/pricing', '/xx', '/PL', '/cs', '/plx', '/dashboard/today']) expect(langFromPath(path), path).toBeNull();
  });

  it('detectLang: the language of the address wins over the stored choice, ?lang= and the browser – so the first render is in the right language', () => {
    window.localStorage.setItem(LANG_KEY, 'en');
    window.history.replaceState(null, '', '/pl/migrate?lang=de');
    expect(detectLang()).toBe('pl');
    window.history.replaceState(null, '', '/de');
    expect(detectLang()).toBe('de');
  });

  it('detectLang on an address without a language keeps the old order: stored choice, ?lang=, browser, English', () => {
    window.localStorage.setItem(LANG_KEY, 'de');
    expect(detectLang()).toBe('de');
    window.localStorage.clear();
    window.history.replaceState(null, '', '/?lang=pl');
    expect(detectLang()).toBe('pl');
  });

  it('a language that only comes from the address fills an EMPTY choice and never overwrites a stored one', async () => {
    await act(() => {
      changeLang('pl', { onlyIfNoneStored: true });
    });
    expect(window.localStorage.getItem(LANG_KEY)).toBe('pl'); // nothing was stored: the address's language is remembered
    await act(() => {
      changeLang('de', { onlyIfNoneStored: true });
    });
    expect(window.localStorage.getItem(LANG_KEY)).toBe('pl'); // a choice exists: a link in another language leaves it alone
  });

  it("the visitor's own choice (the language menu) is always remembered", async () => {
    window.localStorage.setItem(LANG_KEY, 'pl');
    await act(() => {
      changeLang('de');
    });
    expect(window.localStorage.getItem(LANG_KEY)).toBe('de');
  });
});
