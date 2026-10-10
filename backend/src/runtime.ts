import { HttpCgmCloud } from './infra/cgm-cloud.js';
import { HttpTelegramBot } from './infra/telegram.js';
import { HttpTwilioSms } from './infra/twilio.js';
import { WebPushSender } from './infra/web-push.js';
import { Redis } from 'ioredis';
import { loadConfig, type AppConfig } from './config.js';
import type { Ctx } from './ctx.js';
import { SecretBox } from './crypto/secretbox.js';
import { createPool } from './db.js';
import { SystemClock } from './domain/time.js';
import { LoggingFakeMailer } from './fakes/logging-mailer.js';
import { mailerFromConfig } from './infra/mailer-factory.js';
import { BullQueue } from './queue/bullmq.js';
import { DockerContainerRuntime } from './infra/docker-runtime.js';
import { routeWriterFromConfig } from './infra/traefik-file.js';
import { FakeContainerRuntime } from './fakes/fake-runtime.js';
import { FakeMongoAdmin } from './fakes/fake-mongo.js';
import { createConsoleLogger } from './api/logging.js';
import { MongoAdminImpl } from './infra/mongo-admin.js';
import { LocalDirStorage, S3Storage } from './infra/s3-storage.js';
import { StripePaymentProvider } from './infra/stripe-provider.js';
import { HttpNightscoutReader } from './infra/nightscout-reader.js';
import { FakeNightscoutReader } from './fakes/fake-nightscout.js';
import { buildAapsDeps } from './services/aaps/deps.js';
import { assertProductionConfig } from './production-config.js';
import type { ContainerRuntime, MongoAdmin, ObjectStorage, RouteWriter } from './ports.js';
import { readFileSync } from 'node:fs';
import { FcmSender, parseServiceAccount } from './infra/fcm.js';

const appLog = createConsoleLogger(); // z redakcją sekretów (jak pino w API)
const log = (level: 'info' | 'warn' | 'error') => appLog[level];

export interface Built {
  ctx: Ctx;
  config: AppConfig;
  redis: Redis;
  bull: BullQueue;
}

/** Składanie zależności z env. `needDocker`: API nie potrzebuje Dockera/Mongo – dostaje implementacje leniwe (nigdy nie wołane). */
export function buildFromEnv(role: 'api' | 'orchestrator'): Built {
  const config = loadConfig(process.env, appLog.warn, appLog.error);
  assertProductionConfig(config, { fakes: false, role }, appLog.warn);
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const bull = new BullQueue(redis as any);
  const orchestrator = role === 'orchestrator';
  // INSTANCE_RUNTIME=fake: orchestrator bez Dockera i Mongo (kontenery/bazy tylko w pamięci procesu – NIC nie powstaje naprawdę)
  const useFakeRuntime = orchestrator && config.instanceRuntime === 'fake';
  if (useFakeRuntime) appLog.warn({ instanceRuntime: 'fake' }, 'INSTANCE_RUNTIME=fake: no real containers or Mongo databases are created');
  // limity czasu z configu (AUD-112): Docker przez docker-guard, administracja Mongo, S3
  const dockerTimeouts = { requestMs: config.ioTimeouts.dockerMs, stopMs: config.ioTimeouts.dockerStopMs };
  const runtime: ContainerRuntime = useFakeRuntime ? new FakeContainerRuntime() : orchestrator ? new DockerContainerRuntime(config.dockerHostUrl, 4000, 'http', undefined, dockerTimeouts) : (new Proxy({}, { get: () => () => { throw new Error('ContainerRuntime is only available in the orchestrator'); } }) as ContainerRuntime);
  const mongo: MongoAdmin = useFakeRuntime ? new FakeMongoAdmin() : orchestrator ? new MongoAdminImpl(config.mongoAdminUri, config.ioTimeouts.mongoAdminSocketMs) : (new Proxy({}, { get: () => () => { throw new Error('MongoAdmin is only available in the orchestrator'); } }) as MongoAdmin);
  const storage: ObjectStorage = config.s3.bucket
    ? new S3Storage({ ...config.s3, socketTimeoutMs: config.ioTimeouts.s3SocketMs })
    : new LocalDirStorage(config.backupLocalDir ?? './.backups'); // bez S3: BACKUP_LOCAL_DIR na wolumenie, dev: ./.backups (backup per instancja jest opcjonalny, startNightlyBackups)
  const logger = { info: log('info'), warn: log('warn'), error: log('error') };
  // real dependencies: never log the payload (magic-link tokens); dev-runtime (DEV_FAKES) keeps it, it is the only way to sign in there
  const mail = mailerFromConfig(config, () => new LoggingFakeMailer(logger.info, { withPayload: false }), logger);
  if (mail.kind === 'fake') logger.warn({ mailer: 'LoggingFakeMailer' }, 'RESEND_API_KEY not set: e-mails are NOT sent (only logged)');
  const ctx: Ctx = {
    db: createPool(config.databaseUrl), config, clock: new SystemClock(), secretBox: new SecretBox(config.encryptionKey),
    payments: new StripePaymentProvider(config.stripeSecretKey, config.stripeWebhookSecret, {}, config.brand),
    runtime, mongo, queue: bull,
    ...(orchestrator && config.traefik.mode === 'file' ? { routes: routeWriterFromConfig(config) as RouteWriter } : {}),
    mailer: mail.mailer, // RESEND_API_KEY => Resend; brak klucza => LoggingFakeMailer (nic nie wychodzi)
    storage, log: logger, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  // zerwane bezczynne połączenie (restart Postgresa, sieć): pula je usuwa, a następne zapytanie łączy się od nowa;
  // bez odbiorcy zdarzenie 'error' puli kończy cały proces (wszystkie pętle orchestratora naraz)
  ctx.db.on('error', (e) => logger.error({ err: e.message }, 'idle database connection lost'));
  // logowanie u producenta: orchestrator zawsze (ma wyjście na internet); API tylko z CGM_CHECK_FROM_API=true (staging/QNAP: API w sieci internal)
  if (orchestrator || config.cgmCheckFromApi) ctx.cgmCloud = new HttpCgmCloud();
  // powiadomienia Telegram wysyła tylko orchestrator (wyjście na internet); API zapisuje kolejkę w bazie
  if (orchestrator && config.telegram.token) ctx.telegram = new HttpTelegramBot(config.telegram.token);
  // SMS (Twilio) i Web Push wysyła tylko orchestrator; API zna klucz publiczny VAPID (subskrypcja w panelu) i token Twilio (podpis webhooków)
  if (orchestrator && config.sms.accountSid && config.sms.authToken) ctx.sms = new HttpTwilioSms(config.sms.accountSid, config.sms.authToken);
  if (orchestrator && config.push.publicKey && config.push.privateKey && config.push.subject) {
    ctx.push = new WebPushSender({ publicKey: config.push.publicKey, privateKey: config.push.privateKey, subject: config.push.subject });
  }
  // push do telefonów z aplikacją (FCM): tylko orchestrator; nieczytelny albo zły plik klucza = ostrzeżenie i bez pushy (jak kanał opcjonalny, Q14)
  if (orchestrator && config.fcmServiceAccountFile) {
    try {
      ctx.appPush = new FcmSender(parseServiceAccount(readFileSync(config.fcmServiceAccountFile, 'utf8')));
    } catch (e) {
      logger.warn({ err: (e as Error).message.split(':')[0] }, 'FCM disabled: service account file unreadable or invalid');
    }
  }
  ctx.aaps = buildAapsDeps(config); // API: availability + pobieranie plików; orchestrator: dyspozytor budowania
  // odczyty glukozy pobiera tylko orchestrator (jedyny proces w sieci instancji); INSTANCE_RUNTIME=fake => dane udawane
  if (orchestrator) ctx.nightscout = useFakeRuntime ? new FakeNightscoutReader(ctx.clock) : new HttpNightscoutReader();
  return { ctx, config, redis, bull };
}
