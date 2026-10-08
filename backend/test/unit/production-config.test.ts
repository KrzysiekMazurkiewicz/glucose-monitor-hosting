import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { assertProductionConfig, checkProductionConfig, isPinnedImage } from '../../src/production-config.js';

const secrets = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
/** Poprawna produkcja: płatne plany z kluczami Stripe, przypięty obraz, cookie Secure (domyślnie przy production). */
/** dane, które w produkcji podaje .env serwera albo Compose (sekrety i adresy): poczta, hasła Mongo i Redis (AUD-114); cel kopii instancji jest opcjonalny */
const deployed = {
  RESEND_API_KEY: 're_TOPSECRETVALUE3', MONGO_ADMIN_URI: 'mongodb://root:TOPSECRETVALUE4@mongo-saas:27017', REDIS_URL: 'redis://:TOPSECRETVALUE5@redis:6379',
  BACKUP_LOCAL_DIR: '/var/backups/instances', BACKUP_PASSPHRASE: 'p'.repeat(32),
};
const prod = {
  ...secrets, ...deployed, NODE_ENV: 'production', APP_URL: 'https://app.example.com', CORS_ORIGIN: 'https://app.example.com', BASE_DOMAIN: 'ns.example.com',
  TRAEFIK_MODE: 'file', STRIPE_SECRET_KEY: 'sk_live_TOPSECRETVALUE1', STRIPE_WEBHOOK_SECRET: 'whsec_TOPSECRETVALUE2', NS_IMAGE: 'nightscout/cgm-remote-monitor:15.0.8',
};
/** domyślnie orchestrator – proces z kompletem reguł (API nie ma reguły MONGO_ADMIN_URI) */
const check = (env: Record<string, string>, fakes = false, role: 'api' | 'orchestrator' = 'orchestrator') => checkProductionConfig(loadConfig(env), { fakes, role });
const errors = (env: Record<string, string>, fakes = false, role: 'api' | 'orchestrator' = 'orchestrator') => check(env, fakes, role).errors;

describe('production config guard (NODE_ENV=production)', () => {
  it('poprawna konfiguracja produkcyjna: bez błędów i ostrzeżeń; poza production reguły nie obowiązują', () => {
    expect(check(prod)).toEqual({ errors: [], warnings: [] });
    const bad = { ...prod, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', S3_BUCKET: 'b', BACKUP_PASSPHRASE: '', NS_IMAGE: 'nightscout/cgm-remote-monitor', COOKIE_SECURE: 'false', SESSION_BEARER_ENABLED: 'true' };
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

  it('produkcja bez fake\'ów (AUD-114): każda reguła osobno daje jeden błąd z nazwą zmiennej; fake\'i ich nie wymagają', () => {
    const one = (over: Record<string, string>, name: RegExp) => {
      expect(errors({ ...prod, ...over }), JSON.stringify(over)).toEqual([expect.stringMatching(name)]);
      expect(errors({ ...prod, ...over }, true), `fakes ${JSON.stringify(over)}`).toEqual([]);
    };
    one({ RESEND_API_KEY: '' }, /^RESEND_API_KEY is empty/);
    one({ BASE_DOMAIN: 'ns.example.test' }, /^BASE_DOMAIN is the default ns\.example\.test/);
    one({ APP_URL: 'http://localhost:5173', CORS_ORIGIN: 'http://localhost:5173' }, /^APP_URL is the default/);
    one({ TRAEFIK_MODE: 'labels' }, /^TRAEFIK_MODE=labels/);
    one({ MONGO_ADMIN_URI: 'mongodb://mongo-saas:27017' }, /^MONGO_ADMIN_URI has no user and password/);
    one({ MONGO_ADMIN_URI: 'mongodb://root@mongo-saas:27017' }, /^MONGO_ADMIN_URI/);
    // API nie łączy się z Mongo, a compose podaje MONGO_ADMIN_URI tylko orchestratorowi: API bez niej startuje (wdrożenie 8.10.2026 padło na tej regule)
    expect(errors({ ...prod, MONGO_ADMIN_URI: '' }, false, 'api')).toEqual([]);
    expect(errors({ ...prod, MONGO_ADMIN_URI: 'mongodb://mongo-saas:27017' }, false, 'api')).toEqual([]);
    expect(errors({ ...prod, REDIS_URL: 'redis://redis:6379' }, false, 'api')).toEqual([expect.stringMatching(/^REDIS_URL has no password/)]);
    one({ REDIS_URL: 'redis://redis:6379' }, /^REDIS_URL has no password/);
    // backup per instancja nie jest wymagany (pełną kopię robi kontener kopii hosta; decyzja właściciela 8.10): brak celu zapisu to nie błąd startu
    expect(errors({ ...prod, BACKUP_LOCAL_DIR: '', BACKUP_PASSPHRASE: '' })).toEqual([]);
    // poprawne odpowiedniki
    expect(errors({ ...prod, TRAEFIK_MODE: 'labels', ALLOW_TRAEFIK_LABELS: 'true' })).toEqual([]);
    expect(errors({ ...prod, BACKUP_LOCAL_DIR: '', S3_BUCKET: 'glucohost-backups' })).toEqual([]);
    expect(errors({ ...prod, REDIS_URL: 'rediss://default:pw@redis.example.com:6380' })).toEqual([]);
    // BACKUP_LOCAL_DIR bez hasła kopii: kopie nie dałyby się zaszyfrować (także na fake'ach)
    expect(errors({ ...prod, BACKUP_PASSPHRASE: '' })).toEqual([expect.stringMatching(/^BACKUP_PASSPHRASE is empty while BACKUP_LOCAL_DIR is set/)]);
  });

  it('terminy nieodwracalnych kroków mają dolne i górne granice (AUD-115): DELETION_WARNING_DAYS=0 → błąd startu z nazwą zmiennej', () => {
    const fails = (env: Record<string, string>) => expect(() => loadConfig({ ...secrets, ...env }), JSON.stringify(env)).toThrow(new RegExp(Object.keys(env)[0]!));
    fails({ DELETION_WARNING_DAYS: '0' });
    fails({ DELETION_WARNING_DAYS: '6' });
    fails({ DELETION_WARNING_DAYS: '-14' });
    fails({ GDPR_DELETE_DELAY_HOURS: '0' });
    fails({ GDPR_DELETE_DELAY_HOURS: '23' });
    fails({ GRACE_DAYS: '0' });
    fails({ CHECKOUT_TTL_HOURS: '0' });
    fails({ BACKUP_RETENTION_DAYS: '0' });
    const ok = loadConfig({ ...secrets, DELETION_WARNING_DAYS: '7', GDPR_DELETE_DELAY_HOURS: '24', GRACE_DAYS: '1', CHECKOUT_TTL_HOURS: '1', BACKUP_RETENTION_DAYS: '1' });
    expect(ok).toMatchObject({ deletionWarningDays: 7, gdprDeleteDelayHours: 24, graceDays: 1, checkoutTtlHours: 1, backupRetentionDays: 1 });
    // domyślne mieszczą się w granicach
    expect(loadConfig(secrets)).toMatchObject({ deletionWarningDays: 14, gdprDeleteDelayHours: 72, graceDays: 7, checkoutTtlHours: 24, backupRetentionDays: 14 });
  });

  it('S3_BUCKET bez BACKUP_PASSPHRASE blokuje start (także na fake\'ach); bez bucketu passphrase niewymagany', () => {
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups', BACKUP_PASSPHRASE: '' })).toEqual([expect.stringMatching(/^BACKUP_PASSPHRASE is empty while S3_BUCKET is set/)]);
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups', BACKUP_PASSPHRASE: '  ' })).toHaveLength(1);
    expect(errors({ ...prod, S3_BUCKET: 'glucohost-backups', BACKUP_PASSPHRASE: '' }, true)).toHaveLength(1);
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
    expect(() => assertProductionConfig(loadConfig({ ...prod, SESSION_BEARER_ENABLED: 'true' }), { fakes: false, role: 'api' }, warn)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toMatch(/SESSION_BEARER_ENABLED=true/);
  });

  it('assertProductionConfig: jeden wyjątek ze wszystkimi naruszeniami, bez wartości sekretów', () => {
    const env = { ...prod, STRIPE_WEBHOOK_SECRET: '', S3_BUCKET: 'bucket-name-1', S3_SECRET_ACCESS_KEY: 'S3TOPSECRETVALUE3', BACKUP_PASSPHRASE: '', NS_IMAGE: 'nightscout/cgm-remote-monitor:latest', COOKIE_SECURE: 'false' };
    let message = '';
    try { assertProductionConfig(loadConfig(env), { fakes: false, role: 'orchestrator' }, vi.fn()); } catch (e) { message = (e as Error).message; }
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
    // API bez MONGO_ADMIN_URI (compose podaje ją tylko orchestratorowi): reguła Mongo nie zatrzymuje API, zatrzymuje orchestrator
    vi.stubEnv('MONGO_ADMIN_URI', '');
    expect(() => buildFromEnv('api')).toThrow(/^(?![\s\S]*MONGO_ADMIN_URI)[\s\S]*STRIPE_SECRET_KEY is empty/);
    expect(() => buildFromEnv('orchestrator')).toThrow(/MONGO_ADMIN_URI has no user and password/);
    vi.stubEnv('MONGO_ADMIN_URI', prod.MONGO_ADMIN_URI);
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
    expect(checkProductionConfig(cfg, { fakes: cfg.devFakes, role: 'api' })).toEqual({ errors: [], warnings: [] });
  });

  it('.env.staging + .env.testmode (prawdziwe instancje, tylko plan darmowy, HTTPS przez NPM)', () => {
    const https = { APP_URL: 'https://glucohost.xyz-365.com', CORS_ORIGIN: 'https://glucohost.xyz-365.com' };
    // AUD-114: klucz Resend i hasła w URI Mongo i Redis podaje .env serwera (wzory ich nie mają – PR opisuje krok)
    const cfg = loadConfig({ ...envFile('deploy/staging/.env.staging.example'), ...envFile('deploy/staging/.env.testmode.example'), ...https, ...secrets, ...deployed });
    expect(cfg).toMatchObject({ devFakes: false, freePlanOnlyTestMode: true, cookieSecure: true, instanceRuntime: 'docker' });
    expect(checkProductionConfig(cfg, { fakes: false, role: 'orchestrator' })).toEqual({ errors: [], warnings: [] });
  });

  it('.env.example: po wpisaniu kluczy Stripe przechodzi; puste klucze to jedyne błędy wzoru', () => {
    // AUD-114: poza kluczami Stripe .env serwera podaje klucz Resend i hasło Redisa; wzór ma Traefika w trybie labels –
    // to świadomy wybór właściciela (ALLOW_TRAEFIK_LABELS=true) albo TRAEFIK_MODE=file
    const env = { ...envFile('.env.example'), ...secrets };
    expect(errors(env).map((e) => e.split(' ')[0])).toEqual(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RESEND_API_KEY', 'TRAEFIK_MODE=labels:', 'REDIS_URL']);
    expect(check({ ...env, ...deployed, STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x', ALLOW_TRAEFIK_LABELS: 'true' })).toEqual({ errors: [], warnings: [] });
  });

  /*
   * Wdrożenie 8.10.2026: nowe API odmówiło startu (MONGO_ADMIN_URI), bo test wyżej dokładał hasła Mongo i Redisa każdemu procesowi, a compose stagingu
   * podaje MONGO_ADMIN_URI tylko orchestratorowi. Tu env każdego kontenera powstaje tak jak w compose: env_file usługi (wzory .env) + jej `environment:`
   * z plików compose stosu (podstawienia ${VAR}, ${VAR:-domyślna}, ${VAR:?komunikat}). Z .env serwera dochodzą tylko wartości, których wzory nie mają:
   * klucz Resend i hasła baz (z nich compose składa URI).
   */
  it('kontenery api i orchestrator ze zmiennymi z compose stagingu (+ .env serwera) przechodzą reguły startu', () => {
    const files = ['docker-compose.yml', 'docker-compose.test-mode.yml', 'docker-compose.stripe.yml', 'docker-compose.traefik-only.yml'].map((f) => parse(read(`deploy/staging/${f}`)) as { services?: Record<string, { env_file?: string | string[]; environment?: Record<string, unknown> | string[] }> });
    const server = { ...secrets, RESEND_API_KEY: 're_TOPSECRETVALUE3', POSTGRES_PASSWORD: 'a'.repeat(48), REDIS_PASSWORD: 'b'.repeat(48), MONGO_INITDB_ROOT_PASSWORD: 'c'.repeat(48) };
    const https = { APP_URL: 'https://app.glucarehub.com', CORS_ORIGIN: 'https://app.glucarehub.com', BASE_DOMAIN: 'glucarehub.com' };
    const sources: Record<string, Record<string, string>> = {
      '.env.staging': { ...envFile('deploy/staging/.env.staging.example'), ...https, ...server },
      '.env.testmode': envFile('deploy/staging/.env.testmode.example'),
    };
    const vars = { ...sources['.env.staging'], ...sources['.env.testmode'] };
    const interpolate = (v: string) => v.replace(/\$\{([A-Z0-9_]+)(?::?([-?])([^}]*))?\}/g, (_m, name: string, op?: string, alt?: string) => vars[name] ?? (op === '-' ? alt ?? '' : ''));
    for (const role of ['api', 'orchestrator'] as const) {
      let envFiles: string[] = [];
      const environment: Record<string, string> = {};
      for (const f of files) {
        const svc = f.services?.[role];
        if (!svc) continue;
        if (svc.env_file) envFiles = ([] as string[]).concat(svc.env_file);
        const e = svc.environment ?? {};
        for (const [k, v] of Array.isArray(e) ? e.map((x) => x.split(/=(.*)/s) as [string, string]) : Object.entries(e)) environment[k] = interpolate(String(v ?? ''));
      }
      expect(envFiles.length, role).toBeGreaterThan(0);
      const env = Object.assign({}, ...envFiles.map((f) => sources[f] ?? {}), environment) as Record<string, string>;
      if (role === 'api') expect(env.MONGO_ADMIN_URI, 'compose nie daje API hasła admina Mongo').toBeUndefined();
      const cfg = loadConfig(env);
      expect(cfg.env, role).toBe('production');
      expect(checkProductionConfig(cfg, { fakes: cfg.devFakes, role }), role).toEqual({ errors: [], warnings: [] });
    }
  });
});
