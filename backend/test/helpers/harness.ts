import { FakeCgmCloud } from '../../src/fakes/fake-cgm-cloud.js';
import { FakeTelegramBot } from '../../src/fakes/fake-telegram.js';
import { FakeSmsSender } from '../../src/fakes/fake-sms.js';
import { FakePushSender } from '../../src/fakes/fake-push.js';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { inject } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/api/app.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import type { Ctx } from '../../src/ctx.js';
import { SecretBox, generateKeyB64 } from '../../src/crypto/secretbox.js';
import { FakeClock } from '../../src/domain/time.js';
import { FakeContainerRuntime } from '../../src/fakes/fake-runtime.js';
import { FakeMailer } from '../../src/fakes/fake-mailer.js';
import { FakeMongoAdmin } from '../../src/fakes/fake-mongo.js';
import { FakeNightscoutReader } from '../../src/fakes/fake-nightscout.js';
import { FakeRouteWriter } from '../../src/fakes/fake-routes.js';
import { FakePaymentProvider, StripeFixtures, stripeEvent } from '../../src/fakes/fake-payments.js';
import { MemoryStorage } from '../../src/fakes/memory-storage.js';
import { InProcessQueue } from '../../src/queue/in-process.js';
import { createHandlers } from '../../src/orchestrator/handlers.js';
import { seedPlans } from '../../src/seed.js';
import { FakeBuildRunner } from '../../src/services/aaps/fake-host.js';
import { FakeVersionSource } from '../../src/services/aaps/versions.js';
import { Vault } from '../../src/services/aaps/vault.js';
import { createAccount, issueToken } from '../../src/services/auth.js';
import { ensureLocalServer } from '../../src/services/server-registry.js';

export interface Harness {
  ctx: Ctx;
  app: FastifyInstance;
  clock: FakeClock;
  payments: FakePaymentProvider;
  runtime: FakeContainerRuntime;
  mongo: FakeMongoAdmin;
  nightscout: FakeNightscoutReader;
  cgmCloud: FakeCgmCloud;
  telegram: FakeTelegramBot;
  sms: FakeSmsSender;
  push: FakePushSender;
  mailer: FakeMailer;
  routes: FakeRouteWriter;
  queue: InProcessQueue;
  storage: MemoryStorage;
  /** budowanie APK AAPS: vault w katalogu tymczasowym, runner z atrapą hosta (bez autoStep – testy sterują `runner.host`), atrapa źródła wersji */
  aaps: { dir: string; vault: Vault; runner: FakeBuildRunner; versions: FakeVersionSource };
  config: AppConfig;
  close(): Promise<void>;
  /** Wysyła podpisane zdarzenie Stripe przez HTTP (pełna ścieżka: podpis → zapis → kolejka). */
  postWebhook(ev: object, opts?: { signature?: string }): Promise<{ status: number; json: any }>;
  /** Świeży token dla konta (po przesunięciu zegara stary JWT wygasa – to poprawne zachowanie). */
  tokenFor(accountId: string): Promise<string>;
  signup(email?: string): Promise<{ accountId: string; token: string; email: string }>;
  /** konto założone surowym POST /v1/signup dostaje potwierdzony adres z zachowanym hasłem (jak konta sprzed migracji 048, AUD-001) */
  confirmEmail(email: string): Promise<void>;
  /**
   * kanały e-mail i SMS odbiorców potwierdzone (jakby odbiorca kliknął link / podał kod, AUD-006), bez prośby w kolejce: maile potwierdzające znikają z outboxu,
   * a SMS-y z kodem z `sms.sent` (testy liczące maile i SMS-y alarmów ich nie widzą). Sam przepływ potwierdzenia ma testy w alert-channel-verify.test.ts.
   */
  confirmChannels(): Promise<void>;
  api(method: string, url: string, o?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; json: any; headers: Record<string, any> }>;
}

export const T0 = '2026-01-15T10:00:00.000Z';
export const TEST_TWILIO_SID = 'AC0123456789abcdef0123456789abcdef';
export const TEST_TWILIO_TOKEN = 'test-twilio-auth-token';
/** jedna para kluczy VAPID na proces testów (generowanie trwa ~1 ms, ale konfiguracja ma być stabilna między harnessami) */
export const TEST_VAPID = generateVapidKeys();
/** komplet VAPID (klucz publiczny, prywatny i nadawca): loadConfig przyjmuje wszystkie trzy albo żadnego */
export const PUSH_ENV = { PUSH_VAPID_PUBLIC_KEY: TEST_VAPID.publicKey, PUSH_VAPID_PRIVATE_KEY: TEST_VAPID.privateKey, PUSH_VAPID_SUBJECT: 'mailto:ops@example.test' };
/**
 * SMS (Twilio) i push (VAPID) dostępne na serwerze testowym: `createHarness({ env: CHANNELS_ENV })` (P15); samo push: `{ env: PUSH_ENV }`. Domyślny harness NIE ma ani
 * jednego, ani drugiego – jak serwer bez tych kluczy (testy Pierwszych kroków i subskrypcji push opierają się na tym); atrapy nadawców są w ctx zawsze, ale bez konfiguracji kanał nie startuje.
 */
export const CHANNELS_ENV = {
  TWILIO_ACCOUNT_SID: TEST_TWILIO_SID, TWILIO_AUTH_TOKEN: TEST_TWILIO_TOKEN, TWILIO_FROM: '+48500100200', TWILIO_SENDERS: 'us-east=+14155550100',
  ...PUSH_ENV, PUBLIC_API_URL: 'https://api.example.test',
};

export async function createHarness(o: { env?: Record<string, string | undefined>; start?: string; maxAttempts?: number; logStream?: NodeJS.WritableStream } = {}): Promise<Harness> {
  const adminUrl = inject('pgAdminUrl');
  const dbName = `t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName} TEMPLATE gh_template`);
  await admin.end();
  const url = adminUrl.replace(/\/[^/]*$/, `/${dbName}`);
  const aapsDir = mkdtempSync(join(tmpdir(), 'aaps-vault-'));
  const config = loadConfig({
    APK_VAULT_DIR: join(aapsDir, 'vault'), AAPS_KEY_DIR: join(aapsDir, 'keytmp'), AAPS_RUNNER: 'fake', AAPS_MIN_FREE_GB: '0',
    DATABASE_URL: url, JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test',
    NODE_MEMORY_MB: '4000', NODE_RESERVE_MB: '3000', INSTANCE_MEM_LIMIT_MB: '192', // 5 slotów
    RATE_LIMIT_MAX: '100000', RATE_LIMIT_AUTH_MAX: '100000', RATE_LIMIT_READ_MAX: '100000', RATE_LIMIT_WRITE_MAX: '100000', RATE_LIMIT_PUBLIC_IP_MAX: '100000',
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100000', RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '100000', LOG_LEVEL: 'silent', TELEGRAM_BOT_USERNAME: 'GlucoHostTestBot',
    // testy wołają API przez Authorization: Bearer (h.api, signup().token); tryb domyślny (tylko cookie): env { SESSION_BEARER_ENABLED: undefined }
    SESSION_BEARER_ENABLED: 'true',
    ...o.env,
  });
  const db = new pg.Pool({ connectionString: url, max: 20 });
  let closing = false;
  // pool.end() kończy się, zanim gniazda się zamkną; DROP DATABASE … WITH (FORCE) przerywa je wtedy błędem 57P01 – tylko ten jest oczekiwany
  db.on('error', (e) => { if (!closing || (e as { code?: string }).code !== '57P01') throw e; });
  const clock = new FakeClock(o.start ?? T0);
  const payments = new FakePaymentProvider();
  const runtime = new FakeContainerRuntime();
  const mongo = new FakeMongoAdmin();
  const nightscout = new FakeNightscoutReader(clock);
  const cgmCloud = new FakeCgmCloud();
  const telegram = new FakeTelegramBot();
  const sms = new FakeSmsSender();
  const push = new FakePushSender();
  const mailer = new FakeMailer();
  const routes = new FakeRouteWriter();
  const storage = new MemoryStorage(() => clock.now());
  const queue = new InProcessQueue({ maxAttempts: o.maxAttempts ?? 3 });
  const aapsVault = new Vault(config.aaps.vaultDir);
  const aapsRunner = new FakeBuildRunner(aapsVault, config.aaps.keyDir, false);
  const aapsVersions = new FakeVersionSource();
  const ctx: Ctx = {
    aaps: { vault: aapsVault, runner: aapsRunner, versions: aapsVersions },
    db, config, clock, secretBox: new SecretBox(config.encryptionKey), payments, runtime, mongo, queue, mailer, storage, nightscout, cgmCloud, telegram, sms, push,
    ...(config.traefik.mode === 'file' ? { routes } : {}),
    log: { info() {}, warn() {}, error() {} }, sleep: async () => {},
  };
  queue.register(createHandlers(ctx));
  await seedPlans(db);
  await ensureLocalServer(ctx); // instances reference the server registry (composite FK): the harness host has to be in it
  const app = await buildApp(ctx, { logStream: o.logStream });
  await app.ready();

  const api: Harness['api'] = async (method, path, x = {}) => {
    const res = await app.inject({
      method: method as any, url: path, headers: { ...(x.token ? { authorization: `Bearer ${x.token}` } : {}), ...(x.body !== undefined ? { 'content-type': 'application/json' } : {}), ...x.headers },
      payload: x.body !== undefined ? JSON.stringify(x.body) : undefined,
    });
    let json: any;
    try { json = res.body ? JSON.parse(res.body) : undefined; } catch { json = res.body; }
    return { status: res.statusCode, json, headers: res.headers };
  };

  /** jak konto sprzed migracji 048: potwierdzone, z hasłem i bez maila „potwierdź adres” w kolejce (testy liczące maile w outboxie go nie widzą) */
  const confirmEmail = async (email: string): Promise<void> => {
    const a = (await db.query('UPDATE accounts SET email_verified_at=$2 WHERE lower(email)=lower($1) AND email_verified_at IS NULL RETURNING id', [email, clock.now()])).rows[0];
    if (!a) return;
    await db.query('DELETE FROM email_verifications WHERE account_id=$1', [a.id]);
    await db.query(`DELETE FROM email_outbox WHERE lower(to_email)=lower($1) AND template='email_verification'`, [email]);
  };

  const confirmChannels = async (): Promise<void> => {
    await db.query(`UPDATE alert_channels SET verified_at=$1, verify_grace=false WHERE kind IN ('sms', 'email') AND verified_at IS NULL AND unsubscribed_at IS NULL`, [clock.now()]);
    await db.query('DELETE FROM alert_channel_verifications');
    await db.query(`DELETE FROM email_outbox WHERE template='alert_channel_verification' AND status='pending'`);
    const codes = sms.sent.filter((m) => /kod potwierdzający|confirmation code/.test(m.text));
    for (const m of codes) sms.sent.splice(sms.sent.indexOf(m), 1);
  };

  let n = 0;
  return {
    ctx, app, clock, payments, runtime, mongo, nightscout, cgmCloud, telegram, sms, push, mailer, routes, queue, storage, config, api, confirmChannels,
    aaps: { dir: aapsDir, vault: aapsVault, runner: aapsRunner, versions: aapsVersions },
    async close() {
      closing = true;
      await app.close();
      // pool.end() kończy się, zanim klienci zamkną gniazda; DROP … WITH (FORCE) niżej potrafi trafić zamykającego się
      // klienta (57P01), a pula bez nasłuchu 'error' rzuca to jako nieobsłużony wyjątek i Vitest kończy się kodem 1
      db.on('error', () => {});
      await db.end();
      rmSync(aapsDir, { recursive: true, force: true });
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    },
    async postWebhook(ev, opts = {}) {
      const body = JSON.stringify(ev);
      const res = await app.inject({
        method: 'POST', url: '/v1/webhooks/stripe',
        headers: { 'content-type': 'application/json', 'stripe-signature': opts.signature ?? payments.sign(body, Math.floor(clock.now().getTime() / 1000)) },
        payload: body,
      });
      return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
    },
    async tokenFor(accountId) {
      const a = (await db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [accountId])).rows[0];
      return issueToken(ctx, a, false).token;
    },
    async signup(email) {
      const e = email ?? `user${++n}-${Math.random().toString(36).slice(2, 7)}@example.test`;
      const r = await api('POST', '/v1/signup', {
        body: { email: e, password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } },
      });
      if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.json)}`);
      // konto z potwierdzonym adresem i hasłem, jak konta sprzed migracji 048 (AUD-001, decyzja D1); sam przepływ potwierdzenia (link, skasowane hasło,
      // nowa sesja) ma osobne testy w email-verification.test.ts – tu reszta testów dostaje klienta, który może płacić i logować się hasłem
      await confirmEmail(e);
      return { accountId: r.json.accountId, token: r.json.session.token, email: e };
    },
    confirmEmail,
  };
}

export { StripeFixtures, stripeEvent, createAccount };

export interface OrderResult { subscriptionId: string; instanceId: string; token: string; accountId: string; subdomain: string; email: string }

/** Zamówienie (checkout) płatnego planu – sub w pending_payment. */
export async function placeOrder(h: Harness, o: { planId?: string; method?: 'card' | 'blik' | 'paypal' | 'p24' | 'sepa_debit'; subdomain?: string; email?: string } = {}): Promise<OrderResult> {
  const u = await h.signup(o.email);
  const subdomain = o.subdomain ?? `nsx${Math.random().toString(36).slice(2, 8)}`;
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: o.planId ?? 'standard-month-eur', subdomain, apiSecret: 'my-very-secret-api-123', method: o.method ?? 'card', settings: { units: 'mmol' } },
  });
  if (r.status >= 300) throw new Error(`checkout failed ${r.status} ${JSON.stringify(r.json)}`);
  return { subscriptionId: r.json.subscriptionId, instanceId: r.json.instanceId, token: u.token, accountId: u.accountId, subdomain, email: u.email };
}

/** Płatność: invoice.paid (recurring) – dostarczona wprost przez HTTP + przetworzona kolejką. */
export async function payRecurring(h: Harness, order: OrderResult, o: { amount?: number; currency?: string; invoiceId?: string; providerSubId?: string; periodEnd?: Date; at?: Date; eventId?: string } = {}) {
  const at = o.at ?? h.clock.now();
  const providerSubId = o.providerSubId ?? `sub_fake_${order.subscriptionId.slice(0, 8)}`;
  const ev = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
    invoiceId: o.invoiceId ?? `in_${Math.random().toString(36).slice(2, 10)}`, subscriptionId: order.subscriptionId, providerSubId,
    amount: o.amount ?? 349, currency: o.currency ?? 'eur', periodStart: at, periodEnd: o.periodEnd ?? new Date(at.getTime() + 31 * 86400000),
  }), { created: at, id: o.eventId });
  const res = await h.postWebhook(ev);
  return { ev, res };
}

export async function subRow(h: Harness, id: string) {
  return (await h.ctx.db.query('SELECT * FROM subscriptions WHERE id=$1', [id])).rows[0];
}
export async function instRow(h: Harness, id: string) {
  return (await h.ctx.db.query('SELECT * FROM instances WHERE id=$1', [id])).rows[0];
}

/**
 * Checkout osoby w testach kilku osób jednego konta. Okres próbny jest jeden na konto (AUD-058), więc po 409 `trial_already_used` ten sam checkout
 * idzie płatnym Standardem kartą, opłaconym od razu (invoice.paid): instancja zakłada się jak przy okresie próbnym, a odpowiedź to 201 zamówienia.
 */
export async function checkoutPerson(h: Harness, token: string, body: Record<string, unknown>, key: string = randomUUID()) {
  const r = await h.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': key }, body });
  if (r.status !== 409 || r.json?.code !== 'trial_already_used') return r;
  const paid = await h.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': `${key}-paid` }, body: { ...body, planId: 'standard-month-eur', method: 'card' } });
  if (paid.status !== 201) return paid;
  const id = paid.json.subscriptionId as string;
  const at = h.clock.now();
  await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
    invoiceId: `in_person_${id.slice(0, 8)}`, subscriptionId: id, providerSubId: `sub_person_${id.slice(0, 8)}`, amount: 349, currency: 'eur',
    periodStart: at, periodEnd: new Date(at.getTime() + 31 * 86_400_000),
  }), { created: at }));
  return paid;
}
