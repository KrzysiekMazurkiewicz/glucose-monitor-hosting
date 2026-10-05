import { describe, expect, it } from 'vitest';
import { FALLBACK_ZONE, displayZone, isValidZone, personZone, pickZone } from '../../src/i18n/zone.js';

describe('the fallback zone', () => {
  it('is Europe/Warsaw, the zone of the first market, and a zone the runtime knows', () => {
    expect(FALLBACK_ZONE).toBe('Europe/Warsaw');
    expect(isValidZone(FALLBACK_ZONE)).toBe(true);
  });
});

describe('isValidZone', () => {
  it('asks the runtime, so Europe/Kyiv is a zone (Intl.supportedValuesOf does not list it), and so is the old spelling', () => {
    for (const ok of ['Europe/Warsaw', 'Europe/Kyiv', 'Europe/Kiev', 'Asia/Kolkata', 'America/New_York', 'UTC', 'Etc/UTC', 'europe/warsaw']) expect(isValidZone(ok), ok).toBe(true);
  });

  it('refuses what is no zone: a name Intl does not know, an empty or long string, a value that is no string', () => {
    for (const bad of ['Nope/Zone', 'Europe/Warsawa', '', 'Z', 'x'.repeat(100), null, undefined, 3, {}, ['UTC']]) expect(isValidZone(bad), String(bad)).toBe(false);
  });

  it('answers the same twice (the verdicts are kept) and does not remember garbage forever', () => {
    expect(isValidZone('Europe/Kyiv')).toBe(isValidZone('Europe/Kyiv'));
    for (let i = 0; i < 1500; i++) expect(isValidZone(`Nope/Zone${i}`)).toBe(false);
    expect(isValidZone('Europe/Warsaw')).toBe(true);
  });
});

describe('pickZone', () => {
  it('takes the first zone the runtime accepts, in the order given', () => {
    expect(pickZone(['Europe/Berlin', 'America/New_York'])).toBe('Europe/Berlin');
    expect(pickZone([undefined, null, '', 'Nope/Zone', 7, 'America/New_York', 'Europe/Berlin'])).toBe('America/New_York');
  });

  it('treats UTC as "nobody said" (the default of accounts.timezone), unless it is asked to keep it', () => {
    expect(pickZone(['UTC', 'Europe/Berlin'])).toBe('Europe/Berlin');
    expect(pickZone(['UTC'])).toBe(FALLBACK_ZONE);
    expect(pickZone(['UTC', 'Europe/Berlin'], { allowUtc: true })).toBe('UTC');
  });

  it('falls back when there is nothing to take', () => {
    expect(pickZone([])).toBe(FALLBACK_ZONE);
    expect(pickZone([null, undefined, 'Nope/Zone'])).toBe(FALLBACK_ZONE);
  });
});

describe('personZone', () => {
  it('is the zone in the settings of the person, else the one of the account, else the fallback', () => {
    expect(personZone({ timezone: 'America/New_York' }, 'Europe/Berlin')).toBe('America/New_York');
    expect(personZone({ timezone: 'UTC' }, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(personZone({}, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(personZone(null, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(personZone({ timezone: 'Nope/Zone' }, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(personZone({ timezone: 5 }, 'UTC')).toBe(FALLBACK_ZONE);
    expect(personZone(undefined, null)).toBe(FALLBACK_ZONE);
  });
});

describe('displayZone', () => {
  it('shows the time in the zone of the recipient when it has one, else in the zone of the person', () => {
    expect(displayZone('America/New_York', 'Europe/Warsaw')).toBe('America/New_York');
    expect(displayZone(null, 'Europe/Warsaw')).toBe('Europe/Warsaw');
    expect(displayZone(undefined, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(displayZone('Nope/Zone', 'Europe/Berlin')).toBe('Europe/Berlin');
  });

  it('keeps UTC when a recipient chose it (for a recipient, unlike for an account, it is a choice)', () => {
    expect(displayZone('UTC', 'Europe/Warsaw')).toBe('UTC');
  });

  it('falls back when even the zone of the person is no zone', () => {
    expect(displayZone(null, 'Nope/Zone')).toBe(FALLBACK_ZONE);
  });
});
