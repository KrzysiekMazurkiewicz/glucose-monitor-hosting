import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import type { Clock } from './domain/time.js';
import type { SecretBox } from './crypto/secretbox.js';
import type { AapsDeps } from './services/aaps/deps.js';
import type { GlucoseFeed } from './services/glucose-stream.js';
import type { AppPushSender, CgmCloud, TelegramBot, ContainerRuntime, JobQueue, Mailer, MongoAdmin, NightscoutReader, ObjectStorage, PaymentProvider, PushSender, RouteWriter, SmsSender } from './ports.js';

export interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  /** szczegóły tylko do diagnostyki; logger produkcyjny ich nie wypisuje (brak metody = pominięte) */
  debug?(obj: unknown, msg?: string): void;
}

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
  /** Odczyty glukozy z instancji (panel „Dziś”). Tylko orchestrator (i tryby fake); brak = zadanie pobierania pominięte. */
  nightscout?: NightscoutReader;
  /** change streams Mongo (GLUCOSE_SOURCE=changestream, tylko orchestrator); brak = odpytywanie jak dotąd (services/glucose-stream.ts) */
  glucoseFeed?: GlucoseFeed;
  /** Budowanie APK AAPS (vault, runner, źródło wersji); brak = funkcja niedostępna (503 builder_unavailable). */
  aaps?: AapsDeps;
  /** sprawdzanie logowania LibreLinkUp / Dexcom Share (Źródła danych); brak = zapis bez sprawdzenia, status „pending” */
  cgmCloud?: CgmCloud;
  /** bot Telegrama (powiadomienia); tylko orchestrator z TELEGRAM_BOT_TOKEN; brak = kanał pominięty */
  telegram?: TelegramBot;
  /** SMS (Twilio); tylko orchestrator z TWILIO_ACCOUNT_SID; brak = kanał pominięty (webhooki odpowiedzi SMS obsługuje API bez tego portu) */
  sms?: SmsSender;
  /** Web Push (VAPID); tylko orchestrator z kluczami VAPID; brak = kanał pominięty */
  push?: PushSender;
  /** push do telefonów z aplikacją (FCM HTTP v1); tylko orchestrator z FCM_SERVICE_ACCOUNT_FILE; brak = cukier na blokadzie odświeża zapasowy budzik telefonu */
  appPush?: AppPushSender;
  log: Logger;
  sleep: (ms: number) => Promise<void>;
  /** Test seam: wołany po każdym kroku sagi; wyjątek = symulowany crash procesu (bez rollbacku). */
  hooks?: {
    afterProvisionStep?: (step: string) => void | Promise<void>;
    /** Po kroku recreate (zmiana nazwy starego, utworzenie nowego). Sam test przerwania w połowie; produkcja nie ustawia. */
    afterRecreateStep?: (step: 'rename' | 'create') => void | Promise<void>;
    /** Po FOR UPDATE wiersza alarmu, przed zapisem przycisku. Sam test wyścigu; produkcja nie ustawia. */
    afterAlertButtonLock?: (info: { action: 'ack' | 'snooze' | 'undo' | 'mute'; alertId: string }) => void | Promise<void>;
  };
}
