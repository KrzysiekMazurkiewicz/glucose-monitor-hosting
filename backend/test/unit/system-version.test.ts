import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig, normalizeBuiltAt, normalizeCommit } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { packageVersion, publicEnvLabel, systemVersion } from '../../src/system-version.js';

const base = { DATABASE_URL: 'postgres://glucohost:pw@postgres:5432/glucohost', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };

/** Jedno ostrzeżenie w logu (JSON, level warn), bez cytowania wartości zmiennej. */
function warningsDuring(run: () => void): string[] {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(String(line)); });
  try { run(); } finally { spy.mockRestore(); }
  return lines.filter((l) => { try { return JSON.parse(l).level === 'warn'; } catch { return false; } });
}

describe('APP_COMMIT i APP_BUILT_AT', () => {
  it('brak zmiennych i puste wartości: commit unknown, builtAt null, bez ostrzeżenia', () => {
    const quiet = warningsDuring(() => {
      expect(loadConfig(base)).toMatchObject({ commit: 'unknown', builtAt: null });
      expect(loadConfig({ ...base, APP_COMMIT: '', APP_BUILT_AT: '   ' })).toMatchObject({ commit: 'unknown', builtAt: null });
      expect(loadConfig({ ...base, APP_COMMIT: 'UNKNOWN' }).commit).toBe('unknown');
      expect(normalizeCommit(undefined)).toBe('unknown');
      expect(normalizeBuiltAt(undefined)).toBeNull();
    });
    expect(quiet).toEqual([]);
  });

  it('skraca pełny hash do 12 znaków i zostawia już krótki', () => {
    expect(normalizeCommit('ABCDEF1234567890DEADBEEF')).toBe('abcdef123456');
    expect(normalizeCommit('a1b2c3d')).toBe('a1b2c3d');
    expect(loadConfig({ ...base, APP_COMMIT: 'A'.repeat(40) }).commit).toBe('a'.repeat(12));
    expect(loadConfig({ ...base, APP_COMMIT: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }).commit).toHaveLength(12);
  });

  it('nieprawidłowy APP_COMMIT nie zatrzymuje startu: unknown i jedno ostrzeżenie bez wartości', () => {
    const secretish = 'not-a-hash-sk_live_should_not_leak';
    const lines = warningsDuring(() => {
      expect(loadConfig({ ...base, APP_COMMIT: secretish }).commit).toBe('unknown');
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('APP_COMMIT');
    expect(lines[0]).not.toContain(secretish);
    expect(lines[0]).not.toContain('not-a-hash');
    expect(loadConfig({ ...base, APP_COMMIT: 'abc' }).commit).toBe('unknown');
    expect(loadConfig({ ...base, APP_COMMIT: '../abcdef1234567' }).commit).toBe('unknown');
  });

  it('nieprawidłowy APP_BUILT_AT nie zatrzymuje startu: null i jedno ostrzeżenie bez wartości', () => {
    const bad = '2026-10-03';
    const lines = warningsDuring(() => {
      expect(loadConfig({ ...base, APP_BUILT_AT: bad }).builtAt).toBeNull();
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('APP_BUILT_AT');
    expect(lines[0]).not.toContain(bad);
    const path = '/opt/qnap/build-stamp';
    const pathLines = warningsDuring(() => {
      expect(normalizeBuiltAt(path)).toBeNull();
      expect(loadConfig({ ...base, APP_BUILT_AT: 'unknown' }).builtAt).toBeNull();
    });
    expect(pathLines).toHaveLength(2);
    expect(pathLines.join('\n')).not.toContain(path);
    expect(pathLines.join('\n')).not.toContain('unknown');
  });

  it('niemożliwa data ISO daje null i ostrzeżenie (2026-02-31, godzina 24)', () => {
    for (const bad of ['2026-02-31T07:00:00Z', '2026-10-03T24:00:00Z', '2026-02-29T07:00:00Z']) {
      const lines = warningsDuring(() => {
        expect(normalizeBuiltAt(bad)).toBeNull();
        expect(loadConfig({ ...base, APP_BUILT_AT: bad }).builtAt).toBeNull();
      });
      expect(lines, bad).toHaveLength(2);
      expect(lines.join('\n')).toContain('APP_BUILT_AT');
      expect(lines.join('\n')).not.toContain(bad);
    }
  });

  it('zostawia poprawny ISO 8601 bez przepisywania', () => {
    expect(normalizeBuiltAt('2026-10-03T07:00:00Z')).toBe('2026-10-03T07:00:00Z');
    expect(normalizeBuiltAt('2026-10-03T07:00:00.123Z')).toBe('2026-10-03T07:00:00.123Z');
    expect(loadConfig({ ...base, APP_BUILT_AT: '2026-10-03T07:00:00+02:00' }).builtAt).toBe('2026-10-03T07:00:00+02:00');
  });
});

describe('numer wersji', () => {
  it('pochodzi z backend/package.json i nie ujawnia ścieżki ani sekretu w env', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(pkg.version).toBe('0.9.0-beta.1');
    expect(packageVersion).toBe(pkg.version);
    expect(systemVersion({ env: 'staging', commit: 'abcdef123456', builtAt: null })).toEqual({
      version: pkg.version, commit: 'abcdef123456', builtAt: null, env: 'staging',
    });
    for (const ok of ['development', 'staging', 'production', 'test']) expect(publicEnvLabel(ok)).toBe(ok);
    expect(publicEnvLabel('localhost')).toBe('unknown');
    expect(publicEnvLabel('Production')).toBe('unknown');
    expect(publicEnvLabel('/opt/qnap/secrets')).toBe('unknown');
    expect(publicEnvLabel('secret-host.internal')).toBe('unknown');
    expect(publicEnvLabel('sk_live_abcdefghijklmnop')).toBe('unknown');
    expect(systemVersion({ env: 'localhost', commit: 'unknown', builtAt: null }).env).toBe('unknown');
    expect(systemVersion({ env: 'postgres://user:pw@db:5432/glucohost', commit: 'unknown', builtAt: null }).env).toBe('unknown');
  });
});
