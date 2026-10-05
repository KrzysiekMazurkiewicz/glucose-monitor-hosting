/**
 * Smoke-test launcher (OUTSIDE backend/ – the backend sources are not touched).
 * Builds the real Fastify app (backend/src/api/app.ts) from the backend's own fakes, exactly like backend/test/helpers/harness.ts does,
 * but on a real HTTP port with an embedded PostgreSQL:  FakePaymentProvider (Stripe-like signature), FakeMailer, FakeContainerRuntime,
 * FakeMongoAdmin, MemoryStorage, InProcessQueue. A tiny control server (:3001) exposes the mail outbox and the current admin TOTP code.
 */
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// układ repo: <root>/{app,backend,qa,smoke}; launcher leży w <root>/smoke. REPO_ROOT / SMOKE_STATE nadpisują domyślne.
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.REPO_ROOT ?? resolve(HERE, '..');
const B = join(ROOT, 'backend/src');
// pg i embedded-postgres bierzemy z backend/node_modules (ta sama instancja `pg`, na której backend/src/db.ts rejestruje parser int8 → Number); wymaga `npm ci` w backend/
const backendRequire = createRequire(join(ROOT, 'backend/package.json'));
const pg = backendRequire('pg');
const EmbeddedPostgres = (await import(pathToFileURL(backendRequire.resolve('embedded-postgres')).href)).default;
const STATE_PATH = process.env.SMOKE_STATE ?? join(HERE, 'state.json');
const { buildApp } = await import(`${B}/api/app.ts`);
const { loadConfig } = await import(`${B}/config.ts`);
const { SecretBox, generateKeyB64 } = await import(`${B}/crypto/secretbox.ts`);
const { SystemClock } = await import(`${B}/domain/time.ts`);
const { FakeContainerRuntime } = await import(`${B}/fakes/fake-runtime.ts`);
const { FakeMailer } = await import(`${B}/fakes/fake-mailer.ts`);
const { FakeMongoAdmin } = await import(`${B}/fakes/fake-mongo.ts`);
const { FakePaymentProvider } = await import(`${B}/fakes/fake-payments.ts`);
const { MemoryStorage } = await import(`${B}/fakes/memory-storage.ts`);
const { InProcessQueue } = await import(`${B}/queue/in-process.ts`);
const { createHandlers } = await import(`${B}/orchestrator/handlers.ts`);
const { seedPlans } = await import(`${B}/seed.ts`);
const { ensureLocalServer } = await import(`${B}/services/server-registry.ts`);
const { migrate } = await import(`${B}/db.ts`);
const { flushOutbox } = await import(`${B}/services/outbox.ts`);
const { StripeFixtures, stripeEvent } = await import(`${B}/fakes/fake-payments.ts`);
const { hashPassword } = await import(`${B}/crypto/password.ts`);
const { generateTotpSecret, totpCode } = await import(`${B}/crypto/totp.ts`);

const PORT = Number(process.env.SMOKE_API_PORT ?? 3000);
const CTRL = Number(process.env.SMOKE_CTRL_PORT ?? 3001);
const PGPORT = Number(process.env.SMOKE_PG_PORT ?? 54777);
const FRONT = process.env.SMOKE_FRONT_ORIGIN ?? 'http://localhost:4173';

const dir = mkdtempSync(join(tmpdir(), 'smoke-pg-'));
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: PGPORT, persistent: false, onLog: () => {}, onError: () => {} });
await server.initialise();
await server.start();
const admin = new pg.Client({ connectionString: `postgres://postgres:pw@localhost:${PGPORT}/postgres` });
await admin.connect();
await admin.query('CREATE DATABASE smoke');
await admin.end();
const url = `postgres://postgres:pw@localhost:${PGPORT}/smoke`;

const config = loadConfig({
  DATABASE_URL: url, JWT_SECRET: 'smoke-'.padEnd(48, 'x'), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test',
  APP_URL: FRONT, CORS_ORIGIN: FRONT, PORT: String(PORT), PAYPAL_ENABLED: process.env.PAYPAL_ENABLED ?? 'false',
  NODE_MEMORY_MB: '4000', NODE_RESERVE_MB: '3000', INSTANCE_MEM_LIMIT_MB: '192',
  RATE_LIMIT_MAX: '100000', RATE_LIMIT_AUTH_MAX: '100000', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100000', RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '100000',
  // qa/contract i smoke/flow.sh logują się tokenem z body i wysyłają Authorization: Bearer (domyślnie backend ma tylko cookie)
  SESSION_BEARER_ENABLED: 'true', ...(process.env.SMOKE_ENV ? JSON.parse(process.env.SMOKE_ENV) : {}),
});
const db = new pg.Pool({ connectionString: url, max: 20 });
await migrate(db);
await seedPlans(db);
const payments = new FakePaymentProvider();
const mailer = new FakeMailer();
const queue = new InProcessQueue({ maxAttempts: 3 });
const ctx = {
  db, config, clock: new SystemClock(), secretBox: new SecretBox(config.encryptionKey), payments, runtime: new FakeContainerRuntime(), mongo: new FakeMongoAdmin(),
  queue, mailer, storage: new MemoryStorage(() => new Date()),
  log: { info() {}, warn() {}, error() {} }, sleep: async () => {},
};
queue.register(createHandlers(ctx));
await ensureLocalServer(ctx); // instances reference the server registry (composite FK): the launcher host has to be in it, as in backend/test/helpers/harness.ts

// admin account with TOTP (same SQL as backend/scripts/create-admin.ts)
const ADMIN_EMAIL = 'admin@smoke.test';
const ADMIN_PASSWORD = 'admin-password-123';
const secret = generateTotpSecret();
const box = new SecretBox(config.encryptionKey);
const r = await db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled, consents) VALUES ($1,$2,'admin',true,'{}') RETURNING id`, [ADMIN_EMAIL, await hashPassword(ADMIN_PASSWORD)]);
await db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [r.rows[0].id, box.encrypt(secret, `accounts.totp:${r.rows[0].id}`)]);
writeFileSync(STATE_PATH, JSON.stringify({ ADMIN_EMAIL, ADMIN_PASSWORD, webhookSecret: payments.webhookSecret, totpSecret: secret }));

const app = await buildApp(ctx);
await app.listen({ port: PORT, host: '127.0.0.1' });

// the orchestrator's scheduler flushes the e-mail outbox (src/orchestrator/scheduler.ts); here the same backend function runs every second
setInterval(() => void flushOutbox(ctx).catch(() => undefined), 1000);
// InProcessQueue has no worker of its own (BullMQ has); drain it every second
setInterval(() => void queue.drain().catch((e: Error) => console.error('drain', e.message)), 500);

/** POST /pay?sub=<subscriptionId> → signed Stripe-like webhooks (checkout.session.completed + invoice.paid) through the real HTTP route */
async function pay(subscriptionId: string) {
  // Cena jest snapshotem na subskrypcji. plans.price_minor/currency usunęła migracja 018.
  const pl = (await db.query('SELECT plan_id, locked_price_minor, price_currency FROM subscriptions WHERE id=$1', [subscriptionId])).rows[0];
  if (!pl) throw new Error(`subscription ${subscriptionId} not found`);
  const trial = pl.plan_id === 'trial';
  const amount = trial ? 0 : Number(pl.locked_price_minor);
  const currency = String(trial ? 'EUR' : pl.price_currency).toLowerCase();
  const now = new Date();
  const providerSubId = `sub_fake_${subscriptionId.slice(0, 8)}`;
  const send = async (ev: object) => {
    const body = JSON.stringify(ev);
    const res = await fetch(`http://127.0.0.1:${PORT}/v1/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': payments.sign(body, Math.floor(Date.now() / 1000)) }, body });
    return res.status;
  };
  const a = await send(stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: `cs_fake_${subscriptionId.slice(0, 6)}`, subscriptionId, providerSubId }), { created: now }));
  const b = await send(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: `in_${Math.random().toString(36).slice(2, 10)}`, subscriptionId, providerSubId, amount, currency, periodStart: now, periodEnd: new Date(now.getTime() + 31 * 86400000) }), { created: now }));
  return { checkout: a, invoice: b };
}

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url?.startsWith('/pay')) {
    res.setHeader('content-type', 'application/json');
    return void res.end(JSON.stringify(await pay(new URL(req.url, 'http://x').searchParams.get('sub') ?? '')));
  }
  if (req.url === '/outbox-db') {
    res.setHeader('content-type', 'application/json');
    return void res.end(JSON.stringify((await db.query('SELECT id,to_email,template,payload,status FROM email_outbox ORDER BY id')).rows));
  }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/outbox') return void res.end(JSON.stringify(mailer.sent));
  if (req.url === '/totp') return void res.end(JSON.stringify({ code: totpCode(secret, new Date()) }));
  if (req.url === '/checkouts') return void res.end(JSON.stringify(payments.checkouts));
  res.statusCode = 404;
  res.end('{}');
}).listen(CTRL, '127.0.0.1');
console.log(`SMOKE READY api=http://127.0.0.1:${PORT} ctrl=http://127.0.0.1:${CTRL} front=${FRONT} paypal=${config.paypalEnabled}`);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await app.close(); await db.end(); await server.stop(); process.exit(0); });
