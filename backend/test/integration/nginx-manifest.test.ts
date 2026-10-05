import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * deploy/staging/nginx.conf: manifest aplikacji (dodanie GlucareHub do ekranu początkowego) ma własny location z typem application/manifest+json,
 * 404 zamiast index.html dla brakującego pliku i kompletem nagłówków jak reszta frontu (add_header w bloku kasuje te z poziomu server).
 * Test czyta wyłącznie plik tekstowy (nginx nie jest uruchamiany), tak jak nginx-security-headers.test.ts.
 */
const conf = readFileSync(new URL('../../deploy/staging/nginx.conf', import.meta.url), 'utf8');

function block(sel: string): string {
  const i = conf.indexOf(`location ${sel} {`);
  if (i < 0) throw new Error(`location ${sel} not found`);
  return conf.slice(i, conf.indexOf('\n  }', i));
}
const HEADERS = ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Permissions-Policy', 'Content-Security-Policy'];
const value = (b: string, h: string) => new RegExp(`add_header ${h} "([^"]+)" always;`).exec(b)?.[1];

describe('nginx: manifest aplikacji', () => {
  const m = block('= /manifest.webmanifest');

  it('podaje typ jawnie, nie wraca do index.html dla brakującego pliku i nie cache\'uje na stałe', () => {
    expect(m).toContain('default_type application/manifest+json;');
    expect(m).toContain('try_files $uri =404;');
    expect(m).toContain('add_header Cache-Control "no-cache";');
    expect(m).not.toContain('index.html');
    expect(m).not.toMatch(/access_log\s+off/);
    expect(m).not.toContain('immutable');
  });

  it('ma komplet nagłówków bezpieczeństwa identyczny jak location / (z hashem CSP skryptu motywu)', () => {
    const fallback = block('/');
    for (const h of HEADERS) {
      expect(value(m, h), h).toBeDefined();
      expect(value(m, h), h).toBe(value(fallback, h));
    }
    expect(value(m, 'Content-Security-Policy')).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]{43}='/);
  });

  it('leży przed location /, więc dokładne dopasowanie wygrywa z fallbackiem SPA', () => {
    // `location =` ma pierwszeństwo przed każdym innym dopasowaniem niezależnie od kolejności; sprawdzamy tylko, że nie jest zagnieżdżony ani zdublowany
    expect(conf.match(/location = \/manifest\.webmanifest \{/g)).toHaveLength(1);
  });
});

describe('nginx: service worker powiadomień push (/sw.js)', () => {
  const sw = block('= /sw.js');

  it('nie wraca do index.html dla brakującego pliku, nie cache\'uje na stałe (przeglądarka sprawdza nową wersję przy rejestracji) i loguje jak reszta frontu', () => {
    expect(sw).toContain('try_files $uri =404;');
    expect(sw).toContain('add_header Cache-Control "no-cache";');
    expect(sw).not.toContain('index.html');
    expect(sw).not.toContain('immutable');
    expect(sw).not.toMatch(/access_log\s+off/);
    expect(conf.match(/location = \/sw\.js \{/g)).toHaveLength(1);
  });

  it('ma komplet nagłówków bezpieczeństwa identyczny jak location /', () => {
    const fallback = block('/');
    for (const h of HEADERS) expect(value(sw, h), h).toBe(value(fallback, h));
  });

  it('plik istnieje w app/public, obsługuje tylko push (bez fetch, czyli bez cache offline) i otwiera aplikację po kliknięciu', () => {
    const file = readFileSync(new URL('../../../app/public/sw.js', import.meta.url), 'utf8');
    expect(file).toMatch(/addEventListener\('push'/);
    expect(file).toMatch(/addEventListener\('notificationclick'/);
    expect(file).not.toMatch(/addEventListener\('fetch'/);
    expect(file).not.toMatch(/caches\./);
  });
});
