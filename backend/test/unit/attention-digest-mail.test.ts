import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { KNOWN_TEMPLATES, renderMail } from '../../src/infra/mail-templates.js';
import { ATTENTION_SOURCES } from '../../src/services/admin-attention.js';

/* PR-19: dzienny mail o sprawach płatniczych czekających na człowieka – adres operatora i treść (same liczby, bez danych klientów). */
const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };
const PANEL = 'https://app.example.test/admin';
const items = [{ key: 'manualReview', count: 2 }, { key: 'failedWebhooks', count: 0 }, { key: 'failedProvisioning', count: 1 }, { key: 'failedCancellations', count: 4 }];
const payload = (locale: string, over: Record<string, unknown> = {}) => ({ locale, total: 7, items, panelUrl: PANEL, ...over });

describe('adres operatora dla maila o sprawach płatniczych', () => {
  it('OPS_ALERT_EMAIL; puste = BACKUP_ALERT_EMAIL; oba puste = bez maila (to samo pole co alarm masowej awarii pobierania, AUD-030)', () => {
    expect(loadConfig(baseEnv).opsAlertEmail).toBeNull();
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: ' ops@example.test ' }).opsAlertEmail).toBe('ops@example.test');
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: '', BACKUP_ALERT_EMAIL: 'backup@example.test' }).opsAlertEmail).toBe('backup@example.test');
    expect(loadConfig({ ...baseEnv, OPS_ALERT_EMAIL: 'ops@example.test', BACKUP_ALERT_EMAIL: 'backup@example.test' }).opsAlertEmail).toBe('ops@example.test');
    for (const e of [{ OPS_ALERT_EMAIL: 'ops@example.test' }, { BACKUP_ALERT_EMAIL: 'backup@example.test' }, {}]) {
      const c = loadConfig({ ...baseEnv, ...e });
      expect(c.opsAlertEmail).toBe(c.glucoseOutage.alertEmail);
    }
  });
});

describe('szablon ops_attention_digest', () => {
  it('jest na liście szablonów', () => {
    expect(KNOWN_TEMPLATES).toContain('ops_attention_digest');
  });

  it('PL i EN: temat z łączną liczbą, jedna linia na źródło z liczbą (zera pominięte), link do panelu, zapewnienie o braku danych klientów', () => {
    const pl = renderMail({ template: 'ops_attention_digest', payload: payload('pl') }, 'ZzMarka');
    expect(pl.subject).toBe('ZzMarka: sprawy płatnicze czekają na decyzję (7)');
    expect(pl.text).toMatch(/Zdarzenia płatności czekające na decyzję[^\n]*: 2/);
    expect(pl.text).toMatch(/Klienci, którym nie udało się utworzyć usługi[^\n]*: 1/);
    expect(pl.text).toMatch(/Anulowania u operatora płatności[^\n]*: 4/);
    expect(pl.text).not.toMatch(/zakończone błędem[^\n]*: 0/); // źródło bez spraw nie jest wypisywane
    expect(pl.text).toContain(PANEL);
    expect(pl.text).toMatch(/nie zawiera danych klientów/);
    const en = renderMail({ template: 'ops_attention_digest', payload: payload('en') }, 'ZzMarka');
    expect(en.subject).toBe('ZzMarka: payment cases are waiting for a decision (7)');
    expect(en.text).toMatch(/waiting for your decision[^\n]*: 2/);
    expect(en.text).toMatch(/Cancellations at the payment provider[^\n]*: 4/);
    expect(en.text).toContain(PANEL);
    expect(en.text).not.toMatch(/Zdarzenia/);
    expect(en.html).toContain(`href="${PANEL}"`);
  });

  it('źródło spoza słownika nie ginie w mailu (linia ogólna z oczyszczonym kluczem), a śmieci w payloadzie są odrzucane lub escapowane', () => {
    const m = renderMail({
      template: 'ops_attention_digest',
      payload: payload('pl', {
        total: 9,
        items: [...items, { key: 'reconcileFailed', count: 2 }, { key: '<script>alert(1)</script>', count: 3 }, { key: 'x', count: -1 }, { key: 'y', count: 'NaN' }, 'nie obiekt', null],
        panelUrl: 'javascript:alert(1)',
      }),
    });
    expect(m.text).toMatch(/Inne sprawy \(reconcileFailed\): 2/);
    expect(m.text).toMatch(/Inne sprawy: 3/); // klucz spoza [A-Za-z0-9] nie trafia do maila
    expect(m.text).not.toMatch(/Inne sprawy[^\n]*(\(x\)|\(y\))/);
    expect(`${m.text}${m.html}`).not.toContain('<script>');
    expect(`${m.text}${m.html}`).not.toContain('javascript:');
    expect(m.subject).toContain('(9)');
  });

  it('bez payloadu nie psuje się: temat i zdanie o panelu zostają', () => {
    const m = renderMail({ template: 'ops_attention_digest', payload: { locale: 'pl' } });
    expect(m.subject.length).toBeGreaterThan(5);
    expect(m.text).toMatch(/panel/i);
  });

  it('każde źródło z listy serwera ma własną linię w słowniku (nowe źródło = wpis na liście + linia tutaj; test pilnuje, żeby nie wpadło w linię ogólną)', () => {
    for (const s of ATTENTION_SOURCES) {
      for (const locale of ['pl', 'en']) {
        const m = renderMail({ template: 'ops_attention_digest', payload: payload(locale, { items: [{ key: s.key, count: 6 }] }) });
        expect(m.text, `${s.key}/${locale}`).not.toMatch(/Inne sprawy|Other cases/);
        expect(m.text, `${s.key}/${locale}`).toMatch(/: 6/);
      }
    }
  });
});
