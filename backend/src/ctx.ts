import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import type { Clock } from './domain/time.js';
import type { SecretBox } from './crypto/secretbox.js';
import type { ContainerRuntime, JobQueue, Mailer, MongoAdmin, ObjectStorage, PaymentProvider, RouteWriter } from './ports.js';

export interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}
export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

/** Kontekst zależności wstrzykiwany do usług (produkcja: prawdziwe implementacje, testy: fake). */
export interface Ctx {
  db: Db;
  config: AppConfig;
  clock: Clock;
  secretBox: SecretBox;
  payments: PaymentProvider;
  runtime: ContainerRuntime;
  mongo: MongoAdmin;
  queue: JobQueue;
  mailer: Mailer;
  /** Routing Traefika przez file provider (TRAEFIK_MODE=file); brak = routing przez etykiety kontenera. */
  routes?: RouteWriter;
  storage: ObjectStorage;
  log: Logger;
  sleep: (ms: number) => Promise<void>;
  /** Test seam: wołany po każdym kroku sagi; wyjątek = symulowany crash procesu (bez rollbacku). */
  hooks?: { afterProvisionStep?: (step: string) => void | Promise<void> };
}
