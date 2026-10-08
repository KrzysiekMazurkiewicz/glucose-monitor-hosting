import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { massFetchFailure } from '../../src/services/glucose-outage.js';

/* AUD-030, druga część: reguła masowej awarii pobierania, konfiguracja adresu operatora i treść maili (same liczby, host i czas). */
const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };

describe('masowa awaria pobierania: reguła', () => {
  it('co najmniej próg instancji z błędem i co najmniej połowa odpytanych; jedna zepsuta instancja nigdy', () => {
    const at = (failed: number, polled: number) => massFetchFailure({ failed, polled }, 3);
    expect(at(4, 1)).toBe(true);
    expect(at(3, 3)).toBe(true); // 3 z 6: połowa
    expect(at(3, 0)).toBe(true);
    expect(at(1, 4)).toBe(false);
    expect(at(1, 0)).toBe(false); // jedna instancja na hoście, z błędem: to nie awaria serwisu
    expect(at(2, 0)).toBe(false); // poniżej progu
    expect(at(3, 4)).toBe(false); // 3 z 7: mniej niż połowa
    expect(at(0, 0)).toBe(false);
    expect(massFetchFailure({ failed: 2, polled: 1 }, 2)).toBe(true);
  });
});

describe('masowa awaria pobierania: konfiguracja', () => {
  it('OPS_ALERT_EMAIL: jeden adres; puste = BACKUP_ALERT_EMAIL; oba puste = bez maila; próg domyślnie 3, najmniej 2', () => {
    expect(loadConfig(baseEnv).glucoseOutage).toEqual({ alertEmail: null, minFailed: 3 });
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: ' ops@example.test ' }).glucoseOutage.alertEmail).toBe('ops@example.test');
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: '', BACKUP_ALERT_EMAIL: 'backup@example.test' }).glucoseOutage.alertEmail).toBe('backup@example.test');
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: 'ops@example.test', BACKUP_ALERT_EMAIL: 'backup@example.test' }).glucoseOutage.alertEmail).toBe('ops@example.test');
    expect(() => loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: 'not-an-email' })).toThrow(/OPS_ALERT_EMAIL/);
    expect(() => loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: 'a@example.test, b@example.test' })).toThrow(/OPS_ALERT_EMAIL/);
    expect(loadConfig({ ...baseEnv, GLUCOSE_OUTAGE_MIN_FAILED: '5' }).glucoseOutage.minFailed).toBe(5);
    expect(() => loadConfig({ ...baseEnv, GLUCOSE_OUTAGE_MIN_FAILED: '1' })).toThrow(/GLUCOSE_OUTAGE_MIN_FAILED/);
  });
});

describe('masowa awaria pobierania: maile operatora', () => {
  const since = '2026-01-15T10:01:00.000Z';
  it('awaria: PL i EN z liczbami, hostem i czasem (UTC); bez pól – nic się nie psuje', () => {
    const pl = renderMail({ template: 'glucose_fetch_outage', payload: { locale: 'pl', hostId: 'host-a', failed: 4, attempted: 5, since } }, 'ZzMarka');
    expect(pl.subject).toBe('ZzMarka: awaria pobierania danych z Nightscoutów (host host-a)');
    expect(pl.text).toContain('4 z 5');
    expect(pl.text).toContain('2026-01-15 10:01 UTC');
    expect(pl.text).toContain('nie zawiera danych osób');
    const en = renderMail({ template: 'glucose_fetch_outage', payload: { locale: 'en', hostId: 'host-a', failed: 4, attempted: 5, since } }, 'ZzMarka');
    expect(en.subject).toBe('ZzMarka: Nightscout data fetch outage (host host-a)');
    expect(en.text).toContain('4 of 5');
    expect(en.text).toContain('2026-01-15 10:01 UTC');
    expect(renderMail({ template: 'glucose_fetch_outage', payload: { locale: 'pl' } }).text).toContain('awaria');
  });

  it('koniec awarii: PL i EN z czasem trwania; host wstawiony jako tekst (HTML escapowany)', () => {
    const until = '2026-01-15T11:02:00.000Z';
    const pl = renderMail({ template: 'glucose_fetch_outage_over', payload: { locale: 'pl', hostId: 'host-a', since, until } }, 'ZzMarka');
    expect(pl.subject).toBe('ZzMarka: pobieranie danych z Nightscoutów znów działa (host host-a)');
    expect(pl.text).toContain('2026-01-15 10:01 UTC');
    expect(pl.text).toContain('2026-01-15 11:02 UTC');
    expect(pl.text).toContain('61 min');
    const en = renderMail({ template: 'glucose_fetch_outage_over', payload: { locale: 'en', hostId: 'host-a', since, until } }, 'ZzMarka');
    expect(en.subject).toBe('ZzMarka: Nightscout data fetching works again (host host-a)');
    expect(en.text).toContain('61 min');
    expect(renderMail({ template: 'glucose_fetch_outage_over', payload: { locale: 'pl', hostId: '<b>x</b>', since, until } }).html).not.toContain('<b>x</b>');
  });
});
