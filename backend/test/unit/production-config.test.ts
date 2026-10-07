import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { assertProductionConfig, checkProductionConfig, isPinnedImage } from '../../src/production-config.js';

const secrets = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
/** Poprawna produkcja: płatne plany z kluczami Stripe, przypięty obraz, cookie Secure (domyślnie przy production). */
const prod = {
  ...secrets, NODE_ENV: 'production', APP_URL: 'https://app.example.com', CORS_ORIGIN: 'https://app.example.com',
  STRIPE_SECRET_KEY: 'sk_live_TOPSECRETVALUE1', STRIPE_WEBHOOK_SECRET: 'whsec_TOPSECRETVALUE2', NS_IMAGE: 'nightscout/cgm-remote-monitor:15.0.8',
};
const check = (env: Record<string, string>, fakes = false) => checkProductionConfig(loadConfig(env), { fakes });
const errors = (env: Record<string, string>, fakes = false) => check(env, fakes).errors;

describe('production config guard (NODE_ENV=production)', () => {
  it('poprawna konfiguracja produkcyjna: bez błędów i ostrzeżeń; poza production reguły nie obowiązują', () => {
    expect(check(prod)).toEqual({ errors: [], warnings: [] });
    const bad = { ...prod, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', S3_BUCKET: 'b', NS_IMAGE: 'nightscout/cgm-remote-monitor', COOKIE_SECURE: 'false', SESSION_BEARER_ENABLED: 'true' };
    expect(check({ ...bad, NODE_ENV: 'development' })).toEqual({ errors: [], warnings: [] });
    expect(check({ ...bad, NODE_ENV: 'staging' })).toEqual({ errors: [], warnings: [] });
    expect(errors(bad)).toHaveLength(5);
  });

  it('płatności włączone: pusty STRIPE_SECRET_KEY albo STRIPE_WEBHOOK_SECRET blokuje start; tryb tylko-darmowy i fake\'i nie wymagają kluczy', () => {
    expect(errors({ ...prod, STRIPE_SECRET_KEY: '' })).toEqual([expect.stringMatching(/^STRIPE_SECRET_KEY is empty/)]);
    expect(errors({ ...prod, STRIPE_WEBHOOK_SECRET: '   ' })).toEqual([expect.stringMatching(/^STRIPE_WEBHOOK_SECRET is empty/)]);
    expect(errors({ ...prod, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' })).toHaveLength(2);
    expect(errors({ ...prod, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', FREE_PLAN_ONLY_TEST_MODE: 'true' })).toEqual([]);
    expect(errors({ ...prod, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' }, true)).toEqual([]);
  });

  it('BACKUP_MANIFEST_PATH bez BACKUP_ALERT_EMAIL blokuje start (AUD-123); z adresem albo bez manifestu przechodzi', () => {
    expect(errors({ ...prod, BACKUP_MANIFEST_PATH: '/backup/state/manifest.json' })).toEqual([expect.stringMatching(/^BACKUP_ALERT_EMAIL is empty while BACKUP_MANIFEST_PATH is set/)]);
    expect(errors({ ...prod, BACKUP_MANIFEST_PATH: '/backup/state/manifest.json', BACKUP_ALERT_EMAIL: 'ops@example.com' })).toEqual([]);
    expect(errors({ ...prod })).toEqual([]);
  });

  it('S3_BUCKET bez BACKUP_PASSPHRASE blokuje start (także na fake\'ach); bez bucketu passphrase niewymagany', () => {
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups' })).toEqual([expect.stringMatching(/^BACKUP_PASSPHRASE is empty while S3_BUCKET is set/)]);
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups', BACKUP_PASSPHRASE: '  ' })).toHaveLength(1);
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups' }, true)).toHaveLength(1);
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups', BACKUP_PASSPHRASE: 'p'.repeat(32) })).toEqual([]);
    expect(errors({ ...prod, S3_BUCKET: '' })).toEqual([]);
  });

  it('NS_IMAGE bez tagu albo z :latest blokuje start, chyba że ALLOW_UNPINNED_NS_IMAGE=true; port rejestru to nie tag, digest jest przypięty', () => {
    const digest = 'nightscout/cgm-remote-monitor@sha256:' + 'a'.repeat(64);
    for (const ref of ['nightscout/cgm-remote-monitor', 'nightscout/cgm-remote-monitor:latest', 'nightscout/cgm-remote-monitor:LATEST', 'nightscout/cgm-remote-monitor:', 'registry.local:5000/nightscout/cgm-remote-monitor']) {
      expect(isPinnedImage(ref), ref).toBe(false);
      expect(errors({ ...prod, NS_IMAGE: ref }), ref).toEqual([expect.stringMatching(/^NS_IMAGE must be pinned/)]);
      expect(errors({ ...prod, NS_IMAGE: ref, ALLOW_UNPINNED_NS_IMAGE: 'true' }), ref).toEqual([]);
    }
    for (const ref of ['nightscout/cgm-remote-monitor:15.0.8', digest, 'registry.local:5000/nightscout/cgm-remote-monitor:15.0.8', 'nightscout/cgm-remote-monitor:15.0.8@sha256:' + 'b'.repeat(64)]) {
      expect(isPinnedImage(ref), ref).toBe(true);
      expect(errors({ ...prod, NS_IMAGE: ref }), ref).toEqual([]);
    }
    // NS_IMAGE nieustawiony = domyślne :latest
    const noImage = Object.fromEntries(Object.entries(prod).filter(([k]) => k !== 'NS_IMAGE'));
    expect(errors(noImage)).toEqual([expect.stringMatching(/^NS_IMAGE must be pinned/)]);
    expect(errors({ ...prod, NS_IMAGE: '' })).toHaveLength(1);
    // bez prawdziwych kontenerów obraz nie jest używany
    expect(errors({ ...prod, NS_IMAGE: 'nightscout/cgm-remote-monitor:latest', INSTANCE_RUNTIME: 'fake' })).toEqual([]);
    expect(errors({ ...prod, NS_IMAGE: 'nightscout/cgm-remote-monitor:latest' }, true)).toEqual([]);
  });

  it('COOKIE_SECURE=false przy APP_URL https blokuje start; przy http (staging w LAN) wolno', () => {
    expect(errors({ ...prod, COOKIE_SECURE: 'false' })).toEqual([expect.stringMatching(/^COOKIE_SECURE=false with an https APP_URL/)]);
    expect(errors({ ...prod, COOKIE_SECURE: 'false', APP_URL: 'HTTPS://app.example.com' })).toHaveLength(1);
    expect(errors({ ...prod, COOKIE_SECURE: 'false' }, true)).toHaveLength(1);
    expect(errors({ ...prod, COOKIE_SECURE: 'false', APP_URL: 'http://192.168.68.140:8088', CORS_ORIGIN: 'http://192.168.68.140:8088' })).toEqual([]);
    expect(errors({ ...prod, COOKIE_SECURE: 'true' })).toEqual([]);
  });

  it('SESSION_BEARER_ENABLED=true w production: tylko ostrzeżenie, start trwa', () => {
    const r = check({ ...prod, SESSION_BEARER_ENABLED: 'true' });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^SESSION_BEARER_ENABLED=true in production/)]);
    const warn = vi.fn();
    expect(() => assertProductionConfig(loadConfig({ ...prod, SESSION_BEARER_ENABLED: 'true' }), { fakes: false }, warn)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toMatch(/SESSION_BEARER_ENABLED=true/);
  });

  it('assertProductionConfig: jeden wyjątek ze wszystkimi naruszeniami, bez wartości sekretów', () => {
    const env = { ...prod, STRIPE_WEBHOOK_SECRET: '', S3_BUCKET: 'bucket-name-1', S3_SECRET_ACCESS_KEY: 'S3TOPSECRETVALUE3', NS_IMAGE: 'nightscout/cgm-remote-monitor:latest', COOKIE_SECURE: 'false' };
    let message = '';
    try { assertProductionConfig(loadConfig(env), { fakes: false }, vi.fn()); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/^Refusing to start with NODE_ENV=production:/);
    for (const name of ['STRIPE_WEBHOOK_SECRET', 'BACKUP_PASSPHRASE', 'NS_IMAGE', 'COOKIE_SECURE']) expect(message).toContain(name);
    for (const value of ['TOPSECRETVALUE', 'bucket-name-1', 'S3TOPSECRET', env.JWT_SECRET, env.ENCRYPTION_KEY]) expect(message).not.toContain(value);
  });
});

describe('production config guard w punktach startu', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('buildFromEnv (API/orchestrator) odmawia startu przed połączeniem z Redisem', async () => {
    const { buildFromEnv } = await import('../../src/runtime.js');
    for (const [k, v] of Object.entries({ ...prod, STRIPE_SECRET_KEY: '', REDIS_URL: 'redis://127.0.0.1:1' })) vi.stubEnv(k, v);
    expect(() => buildFromEnv('api')).toThrow(/STRIPE_SECRET_KEY is empty/);
    vi.stubEnv('STRIPE_SECRET_KEY', prod.STRIPE_SECRET_KEY);
    vi.stubEnv('NS_IMAGE', 'nightscout/cgm-remote-monitor:latest');
    expect(() => buildFromEnv('orchestrator')).toThrow(/NS_IMAGE must be pinned/);
  });

  it('buildDevFromEnv z ALLOW_FAKES_IN_PRODUCTION: reguły cookie i backupu nadal obowiązują', async () => {
    const { buildDevFromEnv } = await import('../../src/dev-runtime.js');
    const staging = { ...secrets, NODE_ENV: 'production', DEV_FAKES: 'true', ALLOW_FAKES_IN_PRODUCTION: 'true', STRIPE_WEBHOOK_SECRET: 'whsec_' + 'a'.repeat(32) };
    expect(() => buildDevFromEnv({ ...staging, APP_URL: 'https://staging.example.com', CORS_ORIGIN: 'https://staging.example.com', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE=false with an https APP_URL/);
    expect(() => buildDevFromEnv({ ...staging, S3_BUCKET: 'b' })).toThrow(/BACKUP_PASSPHRASE/);
    const built = buildDevFromEnv({ ...staging, APP_URL: 'http://192.168.68.140:8088', CORS_ORIGIN: 'http://192.168.68.140:8088', COOKIE_SECURE: 'false' });
    expect(built.config.env).toBe('production');
    await built.ctx.db.end();
  });
});

describe('wzory env przechodzą guard produkcyjny', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  /** KEY=wartość jak w env_file Compose (komentarz po spacji i `#`); linie zakomentowane pomijane. */
  const envFile = (p: string) => {
    const out: Record<string, string> = {};
    for (const line of read(p).split('\n')) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (m) out[m[1]!] = m[2]!.split(/\s+#/)[0]!.trim();
    }
    return out;
  };

  it('deploy/staging/.env.staging.example (fake\'i, LAN po HTTP)', () => {
    const cfg = loadConfig({ ...envFile('deploy/staging/.env.staging.example'), ...secrets });
    expect(cfg).toMatchObject({ env: 'production', devFakes: true, cookieSecure: false });
    expect(checkProductionConfig(cfg, { fakes: cfg.devFakes })).toEqual({ errors: [], warnings: [] });
  });

  it('.env.staging + .env.testmode (prawdziwe instancje, tylko plan darmowy, HTTPS przez NPM)', () => {
    const https = { APP_URL: 'https://glucohost.xyz-365.com', CORS_ORIGIN: 'https://glucohost.xyz-365.com' };
    const cfg = loadConfig({ ...envFile('deploy/staging/.env.staging.example'), ...envFile('deploy/staging/.env.testmode.example'), ...https, ...secrets });
    expect(cfg).toMatchObject({ devFakes: false, freePlanOnlyTestMode: true, cookieSecure: true, instanceRuntime: 'docker' });
    expect(checkProductionConfig(cfg, { fakes: false })).toEqual({ errors: [], warnings: [] });
  });

  it('.env.example: po wpisaniu kluczy Stripe przechodzi; puste klucze to jedyne błędy wzoru', () => {
    const env = { ...envFile('.env.example'), ...secrets };
    expect(errors(env)).toEqual([expect.stringMatching(/^STRIPE_SECRET_KEY/), expect.stringMatching(/^STRIPE_WEBHOOK_SECRET/)]);
    expect(check({ ...env, STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' })).toEqual({ errors: [], warnings: [] });
  });
});
