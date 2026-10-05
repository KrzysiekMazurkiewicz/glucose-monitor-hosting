import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * deploy/staging/nginx.conf: `add_header` w location kasuje nagłówki z poziomu server, więc pełny zestaw musi być w KAŻDYM location serwującym front.
 * Test czyta wyłącznie pliki tekstowe (nginx nie jest uruchamiany) i pilnuje też zgodności hasha CSP z inline skryptem w app/index.html.
 */
const conf = readFileSync(new URL('../../deploy/staging/nginx.conf', import.meta.url), 'utf8');
const indexUrl = new URL('../../../app/index.html', import.meta.url);

/** Treść bloku `location <sel> { ... }` (bez zagnieżdżonych klamer – w tym pliku ich nie ma). */
function block(sel: string): string {
  const i = conf.indexOf(`location ${sel} {`);
  if (i < 0) throw new Error(`location ${sel} not found`);
  return conf.slice(i, conf.indexOf('\n  }', i));
}
const FRONT_LOCATIONS = ['/assets/', '= /index.html', '/'];
const HEADERS = ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Permissions-Policy', 'Content-Security-Policy'];

describe('deploy/staging/nginx.conf: nagłówki bezpieczeństwa', () => {
  for (const sel of FRONT_LOCATIONS)
    it(`location ${sel}: komplet nagłówków z flagą always`, () => {
      const b = block(sel);
      for (const h of HEADERS) expect(b, `${sel}: ${h}`).toMatch(new RegExp(`add_header ${h} "[^"]+" always;`));
    });
  it('wartości są takie same we wszystkich location frontu', () => {
    for (const h of HEADERS) {
      const vals = FRONT_LOCATIONS.map((sel) => new RegExp(`add_header ${h} "([^"]+)" always;`).exec(block(sel))![1]);
      expect(new Set(vals).size, h).toBe(1);
    }
  });
  it('CSP: bez unsafe-inline/unsafe-eval w script-src, frame-ancestors none, object-src none; wartości pozostałych nagłówków', () => {
    const csp = /add_header Content-Security-Policy "([^"]+)" always;/.exec(block('/'))![1];
    const script = /script-src ([^;]+)/.exec(csp)![1];
    expect(script).toMatch(/^'self' 'sha256-[A-Za-z0-9+/]{43}='$/);
    expect(script).not.toMatch(/unsafe-/);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    const b = block('/');
    expect(b).toContain('add_header X-Frame-Options "DENY" always;');
    expect(b).toContain('add_header X-Content-Type-Options "nosniff" always;');
    expect(b).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;');
  });
  it.skipIf(!existsSync(indexUrl))('hash CSP odpowiada jedynemu inline <script> w app/index.html (przelicz po zmianie skryptu motywu)', () => {
    const html = readFileSync(indexUrl, 'utf8');
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(inline, 'dokładnie jeden inline <script>; więcej wymaga kolejnych hashy w CSP').toHaveLength(1);
    const hash = `sha256-${createHash('sha256').update(inline[0]!, 'utf8').digest('base64')}`;
    for (const sel of [...FRONT_LOCATIONS, '/s/', '/v/', '/i/', '= /alerts/act']) expect(block(sel), sel).toContain(`'${hash}'`);
  });
  it('HSTS nie jest ustawiane w nginx stagingu (robi to NPM, bez includeSubDomains); brak sekretów w pliku', () => {
    expect(conf).not.toMatch(/^\s*add_header\s+Strict-Transport-Security/mi);
    expect(conf).not.toMatch(/includeSubDomains\s*"/i);
    expect(conf).not.toMatch(/(sk_(live|test)_|whsec_|re_[A-Za-z0-9]{16,}|BEGIN [A-Z ]*PRIVATE KEY|password\s*=|Bearer\s+[A-Za-z0-9._-]{20,})/);
  });
  it('dokumentacja: komentarz o add_header, haszu CSP, HSTS i regexie -gh jest w pliku', () => {
    expect(conf).toMatch(/add_header. w bloku .location. KASUJE/);
    expect(conf).toContain('hash');
    expect(conf).toMatch(/HSTS NIE jest tu ustawiane/);
    expect(conf).toContain('server_name ~^[a-z0-9-]+-gh\\.xyz-365\\.com$;');
  });
});

/** Sonda zdrowia nie niesie sekretu; ma access_log off od początku i nie jest trasą z tokenem. */
const ACCESS_LOG_OFF_OK = new Set(['/s/', '/v1/school/', '/v/', '/v1/share/', '/i/', '/v1/ice/', '= /alerts/act', '= /nginx-health']);

describe('deploy/staging/nginx.conf: access-log linku szkolnego', () => {
  const locations = [...conf.matchAll(/^\s*location\s+([^{]+?)\s*\{/gm)].map((m) => m[1]!.trim());

  it('location /s/ i /v1/school/ mają access_log off', () => {
    expect(locations).toEqual(expect.arrayContaining(['/s/', '/v1/school/']));
    for (const sel of ['/s/', '/v1/school/']) expect(block(sel), sel).toMatch(/\n\s*access_log off;/);
  });

  it('pozostałe location (poza sondą /nginx-health) nie wyłączają access-loga', () => {
    const rest = locations.filter((sel) => !ACCESS_LOG_OFF_OK.has(sel));
    expect(rest.length).toBeGreaterThan(0);
    for (const sel of rest) expect(block(sel), sel).not.toMatch(/access_log\s+off/);
    expect(block('= /nginx-health')).toMatch(/access_log off;/);
  });

  it('location /s/ serwuje index.html w tym samym bloku i trzyma no-store, noindex oraz nagłówki frontu', () => {
    const b = block('/s/');
    expect(b).toContain('try_files $uri /index.html =404;');
    expect(b).not.toContain('/index.html;');
    expect(b).toContain('add_header Cache-Control "no-store" always;');
    expect(b).toContain('add_header X-Robots-Tag "noindex" always;');
    expect(b).toContain('add_header Referrer-Policy "no-referrer" always;');
    for (const h of HEADERS) {
      if (h === 'Referrer-Policy') continue;
      expect(b, h).toMatch(new RegExp(`add_header ${h} "[^"]+" always;`));
    }
    const csp = /add_header Content-Security-Policy "([^"]+)" always;/.exec(b)![1];
    expect(csp).toBe(/add_header Content-Security-Policy "([^"]+)" always;/.exec(block('/'))![1]);
  });

  it('location /v1/school/ powtarza proxy z /v1/ oraz no-store i noindex; add_header nie gubi nagłówków z server', () => {
    const b = block('/v1/school/');
    for (const line of block('/v1/').split('\n')) {
      const t = line.trim();
      if (t.startsWith('proxy_')) expect(b, t).toContain(t);
    }
    expect(b).toContain('add_header Cache-Control "no-store" always;');
    expect(b).toContain('add_header X-Robots-Tag "noindex" always;');
    expect(b).toContain('add_header X-Content-Type-Options "nosniff" always;');
    expect(b).toContain('proxy_hide_header Referrer-Policy;');
    expect(b).toContain('add_header Referrer-Policy "no-referrer" always;');
    expect(b.match(/add_header Referrer-Policy/g)).toHaveLength(1);
    expect(b).not.toContain('strict-origin-when-cross-origin');
    expect(b).toContain('add_header X-Frame-Options "DENY" always;');
    expect(b).not.toContain('Content-Security-Policy');
    expect(b).not.toContain('Permissions-Policy');
  });

  it('link z Udostępniania: /v/ i /v1/share/ są kopiami /s/ i /v1/school/ (access_log off, te same nagłówki)', () => {
    expect(locations).toEqual(expect.arrayContaining(['/v/', '/v1/share/']));
    const body = (sel: string) => block(sel).split('\n').slice(1).join('\n');
    expect(body('/v/')).toBe(body('/s/'));
    expect(body('/v1/share/')).toBe(body('/v1/school/'));
  });

  it('strona potwierdzenia z e-maila alarmu: = /alerts/act jest kopią /s/ (token alarmu nie trafia do access-loga ani do Referera; QA Q11)', () => {
    expect(locations).toContain('= /alerts/act');
    const body = (sel: string) => block(sel).split('\n').slice(1).join('\n');
    expect(body('= /alerts/act')).toBe(body('/s/'));
    const b = block('= /alerts/act');
    expect(b).toMatch(/\n\s*access_log off;/);
    expect(b).toContain('try_files $uri /index.html =404;');
    expect(b).toContain('add_header Cache-Control "no-store" always;');
    expect(b).toContain('add_header Referrer-Policy "no-referrer" always;');
    for (const h of HEADERS) expect(b, h).toMatch(new RegExp(`add_header ${h} "[^"]+" always;`)); // pełny zestaw: add_header w location kasuje te z server
  });

  it('Karta ICE: /i/ i /v1/ice/ są kopiami /s/ i /v1/school/ (access_log off, no-store, noindex, no-referrer, te same nagłówki)', () => {
    expect(locations).toEqual(expect.arrayContaining(['/i/', '/v1/ice/']));
    const body = (sel: string) => block(sel).split('\n').slice(1).join('\n');
    expect(body('/i/')).toBe(body('/s/'));
    expect(body('/v1/ice/')).toBe(body('/v1/school/'));
    for (const sel of ['/i/', '/v1/ice/']) {
      expect(block(sel), sel).toMatch(/\n\s*access_log off;/);
      expect(block(sel), sel).toContain('add_header Cache-Control "no-store" always;');
      expect(block(sel), sel).toContain('add_header X-Robots-Tag "noindex" always;');
      expect(block(sel), sel).toContain('add_header Referrer-Policy "no-referrer" always;');
    }
  });
});
