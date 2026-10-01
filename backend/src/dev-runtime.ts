import { createHash } from 'node:crypto';
import { createConsoleLogger } from './api/logging.js';
import { loadConfig, type AppConfig } from './config.js';
import type { Ctx } from './ctx.js';
import { SecretBox } from './crypto/secretbox.js';
import { createPool } from './db.js';
import { SystemClock } from './domain/time.js';
import { FakeContainerRuntime } from './fakes/fake-runtime.js';
import { FakeMailer } from './fakes/fake-mailer.js';
import { FakeMongoAdmin } from './fakes/fake-mongo.js';
import { FakePaymentProvider } from './fakes/fake-payments.js';
import { MemoryStorage } from './fakes/memory-storage.js';
import { createHandlers } from './orchestrator/handlers.js';
import { InProcessQueue } from './queue/in-process.js';
import { flushOutbox } from './services/outbox.js';
import type { OutgoingEmail } from './ports.js';

const appLog = createConsoleLogger(); // z redakcją sekretów (jak pino w API)
const log = (level: 'info' | 'warn' | 'error') => appLog[level];

/** Mailer dev: zachowuje się jak FakeMailer, ale loguje wiadomość (w tym link magic linku), żeby dało się zalogować bez skrzynki. Nic nie wychodzi poza proces. */
export class LoggingFakeMailer extends FakeMailer {
  constructor(private out: (obj: unknown, msg?: string) => void) { super(); }
  override async send(m: OutgoingEmail): Promise<void> {
    await super.send(m);
    this.sent = this.sent.slice(-100); // bez nieograniczonego wzrostu w długo działającym procesie dev
    // Adres adresata NIE jest logowany (PII): `toRef` = skrót sha256 do korelacji; link magic-linku zostaje (to jedyna droga logowania bez skrzynki w trybie fake).
    this.out({ toRef: createHash('sha256').update(m.to.trim().toLowerCase()).digest('hex').slice(0, 10), template: m.template, payload: m.payload }, 'dev mail (not sent)');
  }
}

export interface DevBuilt {
  ctx: Ctx;
  config: AppConfig;
  queue: InProcessQueue;
  payments: FakePaymentProvider;
  /** Uruchamia w tle: worker InProcessQueue i opróżnianie outboxa (jak scheduler orchestratora). Zwraca funkcję zatrzymującą (czeka na przebiegi w toku). */
  startBackground(): () => Promise<void>;
}

/**
 * Tryb dev (`DEV_FAKES=true` / `--fakes`): API na fake'ach – bez Stripe, Redisa, Dockera, Mongo i S3. Webhooki podpisane sekretem z `STRIPE_WEBHOOK_SECRET`
 * (albo domyślnym `whsec_fake_test_secret`) przechodzą tą samą trasą HTTP co produkcyjne. Instancje NIE są uruchamiane naprawdę (FakeContainerRuntime).
 * Bezpieczeństwo: odmowa startu przy NODE_ENV=production.
 */
export function buildDevFromEnv(env: Record<string, string | undefined> = process.env): DevBuilt {
  const config = loadConfig(env);
  if (config.env === 'production') {
    // Wyjątek wyłącznie dla stagingu w zaufanej sieci: jawna zgoda + własny sekret webhooka (domyślny `whsec_fake_test_secret` jest publicznie znany).
    if (!config.allowFakesInProduction) throw new Error('DEV_FAKES / --fakes is refused when NODE_ENV=production (fake payments and runtime are for local development only; staging in a trusted network: ALLOW_FAKES_IN_PRODUCTION=true)');
    if (!config.stripeWebhookSecret || config.stripeWebhookSecret === 'whsec_fake_test_secret') throw new Error('ALLOW_FAKES_IN_PRODUCTION=true requires STRIPE_WEBHOOK_SECRET set to a private value (the default fake secret is public)');
    log('warn')({ allowFakesInProduction: true }, 'FAKE MODE in NODE_ENV=production (staging only): fake Stripe/Docker/Mongo/mail – no real payments, no real containers');
  }
  const payments = new FakePaymentProvider(config.stripeWebhookSecret || undefined);
  const queue = new InProcessQueue({ maxAttempts: 3 });
  const mailer = new LoggingFakeMailer(log('info'));
  const ctx: Ctx = {
    db: createPool(config.databaseUrl), config, clock: new SystemClock(), secretBox: new SecretBox(config.encryptionKey), payments,
    runtime: new FakeContainerRuntime(), mongo: new FakeMongoAdmin(), queue, mailer, storage: new MemoryStorage(),
    log: { info: log('info'), warn: log('warn'), error: log('error') }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  queue.register(createHandlers(ctx));
  const startBackground = () => {
    const worker = queue.startWorker({ intervalMs: config.devWorkerIntervalMs, onError: (e) => ctx.log.error({ err: e.message }, 'dev queue worker') });
    let flushing: Promise<unknown> | null = null;
    const outbox = setInterval(() => {
      if (flushing) return;
      flushing = flushOutbox(ctx).catch((e) => ctx.log.error({ err: (e as Error).message }, 'dev outbox flush')).finally(() => { flushing = null; });
    }, config.devWorkerIntervalMs);
    outbox.unref?.();
    return async () => { clearInterval(outbox); await flushing; await worker.stop(); };
  };
  return { ctx, config, queue, payments, startBackground };
}

export const devFakesRequested = (argv: string[] = process.argv, env: Record<string, string | undefined> = process.env) =>
  argv.includes('--fakes') || ['1', 'true', 'yes', 'on'].includes((env.DEV_FAKES ?? '').toLowerCase());
