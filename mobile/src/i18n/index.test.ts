import i18n, { chooseLanguage, chosenLanguage, followSystemLanguage, phoneLanguage } from './index';

/*
 * Moduł natywny: `app` = język aplikacji w systemie (Android 13+: '' = jak telefon; null = starszy Android bez języków aplikacji),
 * `system` = język telefonu. Pamięć: SecureStore.
 */
jest.mock('../../modules/glucose-live', () => {
  const state: { app: string | null; system: string } = { app: '', system: 'de-AT' };
  return {
    state,
    liveNative: {
      appLanguage: () => state.app,
      setAppLanguage: (tag: string) => {
        if (state.app === null) return false;
        state.app = tag;
        return true;
      },
      systemLanguage: () => state.system,
    },
  };
});
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    deleteItemAsync: async (k: string) => void store.delete(k),
  };
});

const { state } = jest.requireMock('../../modules/glucose-live') as { state: { app: string | null; system: string } };
const { store } = jest.requireMock('expo-secure-store') as { store: Map<string, string> };

describe('language of the app', () => {
  it('starts in the phone language when nothing was chosen (Austrian German phone → German)', () => {
    expect(i18n.language).toBe('de');
    expect(chosenLanguage()).toBeNull();
  });

  describe('Android 13+: the choice is the per-app language of the system', () => {
    beforeEach(() => {
      state.app = '';
      state.system = 'pl-PL';
      store.clear();
    });

    it('a language picked in the app is set in the system, remembered and used at once', async () => {
      expect(await chooseLanguage('en')).toBe('en');
      expect(state.app).toBe('en');
      expect(store.get('gh.lang')).toBe('en');
      expect(chosenLanguage()).toBe('en');
      expect(i18n.language).toBe('en');
    });

    it('“Phone language” clears the choice: the app speaks the phone language again', async () => {
      await chooseLanguage('de');
      expect(await chooseLanguage(null)).toBe('pl');
      expect(state.app).toBe('');
      expect(store.has('gh.lang')).toBe(false);
      expect(chosenLanguage()).toBeNull();
      expect(i18n.language).toBe('pl');
    });

    it('a change made in the phone settings is followed without a restart', async () => {
      await chooseLanguage('en');
      state.app = 'de-DE';
      followSystemLanguage();
      expect(i18n.language).toBe('de');
      state.app = '';
      state.system = 'fr-FR';
      followSystemLanguage();
      expect(i18n.language).toBe('en');
    });

    it('the phone language is read from the system, not from the app’s own language', () => {
      state.app = 'de';
      expect(phoneLanguage()).toBe('pl');
    });
  });

  describe('older Android (no per-app languages): the app remembers the choice itself', () => {
    beforeEach(() => {
      state.app = null;
      state.system = 'pl-PL';
      store.clear();
    });

    it('remembers a chosen language and forgets it on “Phone language”', async () => {
      expect(await chooseLanguage('de')).toBe('de');
      expect(store.get('gh.lang')).toBe('de');
      expect(chosenLanguage()).toBe('de');
      expect(await chooseLanguage(null)).toBe('pl');
      expect(chosenLanguage()).toBeNull();
    });

    it('ignores a remembered value the app no longer has', () => {
      store.set('gh.lang', 'cs');
      expect(chosenLanguage()).toBeNull();
    });
  });
});
