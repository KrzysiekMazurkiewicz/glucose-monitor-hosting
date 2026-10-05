import { describe, expect, it } from 'vitest';
import { DEFAULT_BRAND } from '../../src/config.js';
import { KNOWN_TEMPLATES, renderMail } from '../../src/infra/mail-templates.js';

// Wspólny payload: linki i pola, które szablony potrafią wypisać. Szablony muszą działać także bez nich (patrz drugi test).
const PAYLOAD = {
  url: 'https://app.example.test/instance', link: 'https://app.example.test/link', panelUrl: 'https://app.example.test/panel',
  legacyHost: 'anna-gh.old.example', legacyUntil: '2026-12-01T00:00:00.000Z', periodEnd: '2026-11-01T00:00:00.000Z', plan: 'plus',
  title: '', detail: 'szczegóły', person: 'Anna', items: [{ item: 'sensor', count: 2, runsOutAt: '2026-11-03T00:00:00.000Z' }],
};
const OLD_OR_HARDCODED = [/GlucoHost/i, /glucarehub/i, /xyz-365/i];

describe('maile: marka pochodzi z konfiguracji, a nie z literału w szablonie', () => {
  it('każdy szablon w PL i EN podpisuje się podaną marką i nie niesie żadnej innej nazwy produktu ani starej domeny', () => {
    expect(KNOWN_TEMPLATES.length).toBeGreaterThan(10);
    for (const template of KNOWN_TEMPLATES) {
      for (const locale of ['pl', 'en']) {
        const mail = renderMail({ template, payload: { ...PAYLOAD, locale } }, 'ZzMarka');
        const where = `${template}/${locale}`;
        expect(mail.text, where).toContain('— ZzMarka');
        expect(mail.html, where).toContain('— ZzMarka');
        for (const re of OLD_OR_HARDCODED) {
          expect(mail.subject, `${where} temat ${re}`).not.toMatch(re);
          expect(mail.text, `${where} tekst ${re}`).not.toMatch(re);
          expect(mail.html, `${where} html ${re}`).not.toMatch(re);
        }
      }
    }
  });

  it('bez podanej marki szablony używają domyślnej (GlucareHub) i nigdy dawnej nazwy; brak pól w payloadzie niczego nie psuje', () => {
    for (const template of KNOWN_TEMPLATES) {
      for (const locale of ['pl', 'en']) {
        const mail = renderMail({ template, payload: { locale } });
        const where = `${template}/${locale}`;
        expect(mail.text, where).toContain(`— ${DEFAULT_BRAND}`);
        expect(`${mail.subject}\n${mail.text}\n${mail.html}`, where).not.toMatch(/GlucoHost|xyz-365/i);
      }
    }
    expect(DEFAULT_BRAND).toBe('GlucareHub');
  });

  it('marka w temacie tam, gdzie szablon ją wymienia (logowanie, dostęp od administratora, alarmy, kopia hosta)', () => {
    const subjectOf = (template: string, locale: string) => renderMail({ template, payload: { locale } }, 'ZzMarka').subject;
    for (const template of ['magic_link', 'admin_access_granted', 'glucose_alert', 'host_backup_alert']) {
      expect(subjectOf(template, 'pl'), template).toContain('ZzMarka');
      expect(subjectOf(template, 'en'), template).toContain('ZzMarka');
    }
  });
});
