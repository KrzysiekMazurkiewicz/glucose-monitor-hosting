import { dateText } from './format';

describe('dates in the language of the app', () => {
  const at = new Date(2026, 10, 1, 12, 0).getTime();

  it('Polish without a leading zero in the day, German with dots, English as in the UK', () => {
    expect(dateText(at, 'pl')).toBe('1.11.2026');
    expect(dateText(at, 'de')).toBe('01.11.2026');
    expect(dateText(at, 'en')).toBe('01/11/2026');
  });

  it('a language the app does not know gets the English form', () => {
    expect(dateText(at, 'fr')).toBe('01/11/2026');
  });
});
