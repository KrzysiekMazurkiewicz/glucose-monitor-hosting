import { isLanguage, LANGUAGES, localeTagOf, midSentence, minuteUnit, percentText, startLanguage } from './languages';

describe('languages of the app', () => {
  it('the same three catalogs as the web panel, each with its own name', () => {
    expect(LANGUAGES.map((l) => l.code)).toEqual(['pl', 'en', 'de']);
    expect(LANGUAGES.map((l) => l.label)).toEqual(['Polski', 'English', 'Deutsch']);
  });

  it('starts with the remembered choice, then the phone language, then English', () => {
    expect(startLanguage('de', 'pl')).toBe('de');
    expect(startLanguage(null, 'pl')).toBe('pl');
    expect(startLanguage(null, 'de')).toBe('de');
    expect(startLanguage(undefined, 'EN')).toBe('en');
    expect(startLanguage('xx', 'uk')).toBe('en');
    expect(startLanguage(null, null)).toBe('en');
  });

  it('locale tags for dates and numbers', () => {
    expect(localeTagOf('pl')).toBe('pl-PL');
    expect(localeTagOf('de')).toBe('de-DE');
    expect(localeTagOf('cs')).toBe('en-GB');
    expect(isLanguage('de')).toBe(true);
    expect(isLanguage('cs')).toBe(false);
  });

  it('names inside a sentence: lower case, except German nouns', () => {
    expect(midSentence('Niski cukier', 'pl')).toBe('niski cukier');
    expect(midSentence('Low glucose', 'en')).toBe('low glucose');
    expect(midSentence('Niedriger Zucker', 'de')).toBe('Niedriger Zucker');
    expect(midSentence('Sensor läuft ab', 'de')).toBe('Sensor läuft ab');
  });

  it('percent and minutes as each language writes them', () => {
    expect(percentText(83, 'pl')).toBe('83%');
    expect(percentText(6.74, 'en', 1)).toBe('6.7%');
    expect(percentText(6.74, 'de', 1)).toBe('6,7\u00a0%');
    expect(minuteUnit('pl')).toBe('min');
    expect(minuteUnit('de')).toBe('Min.');
  });
});
