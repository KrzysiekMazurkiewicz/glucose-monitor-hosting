import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { clampDataAfterSuspendDays } from '../../src/services/admin-limits.js';

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test' };

describe('RETENTION_DAYS niebędące liczbą całkowitą', () => {
  it('abc i 10.5 nie wywalają startu: fallback 60 i ostrzeżenie w logu', () => {
    for (const raw of ['abc', '10.5']) {
      const seen: Array<{ obj: unknown; msg?: string }> = [];
      const cfg = loadConfig({ ...base, RETENTION_DAYS: raw }, (obj, msg) => seen.push({ obj, msg }));
      expect(cfg.retentionDays, raw).toBe(60);
      expect(seen, raw).toHaveLength(1);
      expect(String(seen[0]!.msg)).toMatch(/not an integer/i);
      expect(String(seen[0]!.msg)).toContain('60');
      expect(JSON.stringify(seen[0]!.obj)).toContain(raw);
    }
  });

  it('liczba całkowita zostaje; brak zmiennej to 60 bez ostrzeżenia', () => {
    const seen: unknown[] = [];
    const warn = () => { seen.push(1); };
    expect(loadConfig({ ...base, RETENTION_DAYS: '10' }, warn).retentionDays).toBe(10);
    expect(loadConfig({ ...base, RETENTION_DAYS: '45' }, warn).retentionDays).toBe(45);
    expect(loadConfig(base, warn).retentionDays).toBe(60);
    expect(seen).toHaveLength(0);
  });
});

describe('clampDataAfterSuspendDays', () => {
  it('NaN i Infinity nie przechodzą; skończone liczby dociska do 30–90', () => {
    expect(clampDataAfterSuspendDays(Number.NaN)).toBe(60);
    expect(clampDataAfterSuspendDays(Number.POSITIVE_INFINITY)).toBe(60);
    expect(clampDataAfterSuspendDays(Number.NEGATIVE_INFINITY)).toBe(60);
    expect(Number.isFinite(clampDataAfterSuspendDays(Number.NaN))).toBe(true);
    expect(clampDataAfterSuspendDays(10)).toBe(30);
    expect(clampDataAfterSuspendDays(29)).toBe(30);
    expect(clampDataAfterSuspendDays(45)).toBe(45);
    expect(clampDataAfterSuspendDays(90)).toBe(90);
    expect(clampDataAfterSuspendDays(91)).toBe(90);
  });
});
