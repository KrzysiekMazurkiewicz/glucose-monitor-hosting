import { FakeCgmCloud } from './fakes/fake-cgm-cloud.js';
import { createConsoleLogger } from './api/logging.js';
import { loadConfig, type AppConfig } from './config.js';
import type { Ctx } from './ctx.js';
import { SecretBox } from './crypto/secretbox.js';
import { createPool } from './db.js';
import { SystemClock } from './domain/time.js';
import { FakeContainerRuntime } from './fakes/fake-runtime.js';
import { LoggingFakeMailer } from './fakes/logging-mailer.js';
import { mailerFromConfig } from './infra/mailer-factory.js';
import { FakeMongoAdmin } from './fakes/fake-mongo.js';
import { FakeRouteWriter } from './fakes/fake-routes.js';
import { FakePaymentProvider } from './fakes/fake-payments.js';
import { MemoryStorage } from './fakes/memory-storage.js';
import { createHandlers } from './orchestrator/handlers.js';
import { InProcessQueue } from './queue/in-process.js';
import { flushOutbox } from './services/outbox.js';
import { pollGlucose } from './services/glucose.js';
import { syncJournal } from './services/ns-sync.js';
import { buildAapsDeps } from './services/aaps/deps.js';
import { FakeVersionSource } from './services/aaps/versions.js';
import { aapsDispatcherTick } from './services/aaps/dispatcher.js';
import { aapsHousekeeping } from './services/aaps/cleanup.js';
import { FakeNightscoutReader } from './fakes/fake-nightscout.js';
import { assertProductionConfig } from './production-config.js';

const appLog = createConsoleLogger(); // z redakcją sekretów (jak pino w API)
const log = (level: 'info' | 'warn' | 'error') => appLog[level];

export { LoggingFakeMailer };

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
  const config = loadConfig(env, log('warn'), log('error'));
  if (config.env === 'production') {
    // Wyjątek wyłącznie dla stagingu w zaufanej sieci: jawna zgoda + własny sekret webhooka (domyślny `whsec_fake_test_secret` jest publicznie znany).
    if (!config.allowFakesInProduction) throw new Error('DEV_FAKES / --fakes is refused when NODE_ENV=production (fake payments and runtime are for local development only; staging in a trusted network: ALLOW_FAKES_IN_PRODUCTION=true)');
    if (!config.stripeWebhookSecret || config.stripeWebhookSecret === 'whsec_fake_test_secret') throw new Error('ALLOW_FAKES_IN_PRODUCTION=true requires STRIPE_WEBHOOK_SECRET set to a private value (the default fake secret is public)');
    log('warn')({ allowFakesInProduction: true }, 'FAKE MODE in NODE_ENV=production (staging only): fake Stripe/Docker/Mongo/mail – no real payments, no real containers');
    assertProductionConfig(config, { fakes: true, role: 'api' }, log('warn'));
  }
  const payments = new FakePaymentProvider(config.stripeWebhookSecret || undefined);
  const queue = new InProcessQueue({ maxAttempts: 3 });
  const mailer = mailerFromConfig(config, () => new LoggingFakeMailer(log('info')), { info: log('info'), warn: log('warn'), error: log('error') }).mailer; // klucz Resend => prawdziwe maile; brak => LoggingFakeMailer
  const ctx: Ctx = {
    db: createPool(config.databaseUrl), config, clock: new SystemClock(), secretBox: new SecretBox(config.encryptionKey), payments,
    runtime: new FakeContainerRuntime(), mongo: new FakeMongoAdmin(), queue, mailer, ...(config.traefik.mode === 'file' ? { routes: new FakeRouteWriter() } : {}), storage: new MemoryStorage(),
    log: { info: log('info'), warn: log('warn'), error: log('error') }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  // odczyty glukozy na niby (instancje są tylko w pamięci) – panel „Dziś” ma co pokazać
  ctx.nightscout = new FakeNightscoutReader(ctx.clock);
  ctx.cgmCloud = new FakeCgmCloud(); // lokalnie bez sieci: hasło `good-password` przechodzi
  ctx.aaps = { ...buildAapsDeps(config), versions: new FakeVersionSource() }; // lokalnie: atrapa hosta budowania i stała lista wersji (bez sieci)
  queue.register(createHandlers(ctx));
  const startBackground = () => {
    const worker = queue.startWorker({ intervalMs: config.devWorkerIntervalMs, onError: (e) => ctx.log.error({ err: e.message }, 'dev queue worker') });
    let flushing: Promise<unknown> | null = null;
    const outbox = setInterval(() => {
      if (flushing) return;
      flushing = flushOutbox(ctx).catch((e) => ctx.log.error({ err: (e as Error).message }, 'dev outbox flush')).finally(() => { flushing = null; });
    }, config.devWorkerIntervalMs);
    outbox.unref?.();
    // jak zadanie `glucose` schedulera orchestratora: co minutę skróty glukozy wszystkich instancji
    let polling: Promise<unknown> | null = null;
    const pollNow = () => {
      if (polling) return;
      polling = pollGlucose(ctx).then(() => syncJournal(ctx)).catch((e) => ctx.log.error({ err: (e as Error).message }, 'dev glucose poll')).finally(() => { polling = null; });
    };
    const glucose = setInterval(pollNow, 60_000);
    glucose.unref?.();
    let aapsBusy = false;
    const aaps = setInterval(() => {
      if (aapsBusy) return;
      aapsBusy = true;
      aapsDispatcherTick(ctx).then(() => aapsHousekeeping(ctx)).catch((e) => ctx.log.error({ err: (e as Error).message }, 'dev aaps tick')).finally(() => { aapsBusy = false; });
    }, 15_000);
    aaps.unref?.();
    const first = setTimeout(pollNow, 2_000);
    first.unref?.();
    return async () => { clearInterval(outbox); clearInterval(glucose); clearInterval(aaps); clearTimeout(first); await flushing; await polling; await worker.stop(); };
  };
  return { ctx, config, queue, payments, startBackground };
}

export const devFakesRequested = (argv: string[] = process.argv, env: Record<string, string | undefined> = process.env) =>
  argv.includes('--fakes') || ['1', 'true', 'yes', 'on'].includes((env.DEV_FAKES ?? '').toLowerCase());
