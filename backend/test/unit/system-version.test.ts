import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig, normalizeBuiltAt, normalizeCommit } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { packageVersion, publicEnvLabel, systemVersion } from '../../src/system-version.js';

const base = { DATABASE_URL: 'postgres://glucohost:pw@postgres:5432/glucohost', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };

describe('APP_COMMIT i APP_BUILT_AT', () => {
  it('brak zmiennych i puste wartości: commit unknown, builtAt null', () => {
    expect(loadConfig(base)).toMatchObject({ commit: 'unknown', builtAt: null });
    expect(loadConfig({ ...base, APP_COMMIT: '', APP_BUILT_AT: '   ' })).toMatchObject({ commit: 'unknown', builtAt: null });
    expect(loadConfig({ ...base, APP_COMMIT: 'UNKNOWN' }).commit).toBe('unknown');
    expect(normalizeCommit(undefined)).toBe('unknown');
    expect(normalizeBuiltAt(undefined)).toBeNull();
  });

  it('skraca pełny hash do 12 znaków i zostawia już krótki', () => {
    expect(normalizeCommit('ABCDEF1234567890DEADBEEF')).toBe('abcdef123456');
    expect(normalizeCommit('a1b2c3d')).toBe('a1b2c3d');
    expect(loadConfig({ ...base, APP_COMMIT: 'A'.repeat(40) }).commit).toBe('a'.repeat(12));
    expect(loadConfig({ ...base, APP_COMMIT: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }).commit).toHaveLength(12);
  });

  it('odrzuca nie-hash, ścieżkę i złą datę przy starcie', () => {
    expect(() => loadConfig({ ...base, APP_COMMIT: 'not-a-hash' })).toThrow(/APP_COMMIT/);
    expect(() => loadConfig({ ...base, APP_COMMIT: 'abc' })).toThrow(/APP_COMMIT/);
    expect(() => loadConfig({ ...base, APP_COMMIT: '../abcdef1234567' })).toThrow(/APP_COMMIT/);
    expect(() => normalizeBuiltAt('2026-10-03')).toThrow(/APP_BUILT_AT/);
    expect(() => loadConfig({ ...base, APP_BUILT_AT: 'unknown' })).toThrow(/APP_BUILT_AT/);
    expect(() => loadConfig({ ...base, APP_BUILT_AT: '/opt/qnap/build-stamp' })).toThrow(/APP_BUILT_AT/);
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
    expect(publicEnvLabel('production')).toBe('production');
    expect(publicEnvLabel('development')).toBe('development');
    expect(publicEnvLabel('/opt/qnap/secrets')).toBe('unknown');
    expect(publicEnvLabel('secret-host.internal')).toBe('unknown');
    expect(publicEnvLabel('sk_live_abcdefghijklmnop')).toBe('unknown');
    expect(systemVersion({ env: 'postgres://user:pw@db:5432/glucohost', commit: 'unknown', builtAt: null }).env).toBe('unknown');
  });
});
