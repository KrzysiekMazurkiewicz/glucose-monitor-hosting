/**
 * Porty (interfejsy) do świata zewnętrznego. Implementacje produkcyjne: src/infra/*,
 * implementacje testowe (fake): src/fakes/*. Kod domenowy zna wyłącznie te interfejsy.
 */

// ------------------------------------------------------------------ płatności
export type BillingMode = 'recurring' | 'manual_renewal';
/** Jedno źródło prawdy dla enuma metod (zod, openapi i test zgodności korzystają z tej listy). Kolejność = kolejność w odpowiedziach API. */
export const PAYMENT_METHODS = ['card', 'blik', 'paypal', 'p24', 'sepa_debit'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/**
 * Ograniczenia Stripe (sprawdzone na koncie testowym 2026-10-03): metoda niezgodna z walutą albo trybem daje w sesji Checkout błąd 400,
 * a nie znika z listy. BLIK tylko PLN, SEPA tylko EUR, P24 tylko jednorazowo (Stripe przyjmuje też EUR, sprzedajemy w PLN).
 */
export const METHOD_CURRENCY_RESTRICTIONS: Partial<Record<PaymentMethod, readonly string[]>> = { blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] };
export const ONE_TIME_ONLY_METHODS: readonly PaymentMethod[] = ['p24'];
export const methodSupports = (method: PaymentMethod, currency: string, mode: BillingMode): boolean =>
  (METHOD_CURRENCY_RESTRICTIONS[method]?.includes(currency.toUpperCase()) ?? true) && !(mode === 'recurring' && ONE_TIME_ONLY_METHODS.includes(method));

export interface CheckoutRequest {
  /** Nasz identyfikator subskrypcji – trafia do metadata u dostawcy (gh_subscription_id). */
  subscriptionId: string;
  accountId: string;
  customerId: string;
  billingMode: BillingMode;
  method: PaymentMethod;
  /** upgrade = przejście istniejącej instancji z planu darmowego (okres próbny) na płatny `targetPlanId` */
  kind: 'initial' | 'renewal' | 'upgrade';
  /** tylko kind=upgrade: plan, na który przechodzi subskrypcja (metadata gh_plan_id) */
  targetPlanId?: string;
  plan: { id: string; priceMinor: number; currency: string; interval: string; intervalCount: number; providerPriceId: string | null };
  /** kod promocyjny: rabat od PIERWSZEJ płatności (kolejne odnowienia cykliczne w pełnej cenie) */
  discount?: { code: string; amountOffMinor: number };
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  /** sesja przestaje przyjmować płatność o tej porze (Stripe: 30 min – 24 h od utworzenia); brak = domyślne dostawcy */
  expiresAt?: Date;
}
export interface CheckoutSession {
  sessionId: string;
  url: string;
}

export interface ProviderEvent {
  id: string;
  type: string;
  /** Czas zdarzenia u dostawcy (Stripe: event.created). Podstawa do odrzucania spóźnionych zdarzeń. */
  created: Date;
  /** Surowy obiekt zdarzenia dostawcy (kształt Stripe Event). */
  raw: any;
}

export class WebhookSignatureError extends Error {
  constructor(message = 'invalid webhook signature') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

/**
 * Dostawca odrzucił żądanie albo był nieosiągalny. Bez `statusCode`: kod HTTP dostawcy (np. 401 przy złym kluczu Stripe) nie może trafić
 * do odpowiedzi API, bo front potraktowałby go jak własny (401 = wylogowanie). API odpowiada 502 `payment_provider_error`.
 */
export class PaymentProviderError extends Error {
  constructor(message: string, readonly info: { type?: string; code?: string; providerStatus?: number; requestId?: string; param?: string }) {
    super(message);
    this.name = 'PaymentProviderError';
  }
}

export interface PaymentProvider {
  readonly name: string;
  ensureCustomer(i: { accountId: string; email: string; existingCustomerId?: string | null }): Promise<{ customerId: string }>;
  createCheckout(i: CheckoutRequest): Promise<CheckoutSession>;
  cancelSubscription(i: { providerSubId: string; atPeriodEnd: boolean }): Promise<void>;
  resumeSubscription(i: { providerSubId: string }): Promise<void>;
  /**
   * Wstrzymuje pobieranie opłat subskrypcji, która trwa dalej (nieudane zakładanie po wpłacie, AUD-009): faktury z czasu wstrzymania są
   * unieważniane, klient bez usługi nie płaci. Subskrypcja już zakończona u dostawcy albo nieistniejąca = sukces.
   */
  pauseCollection(i: { providerSubId: string }): Promise<void>;
  /** Wznawia pobieranie po `pauseCollection` (instancja działa); kolejne faktury są pobierane. Subskrypcja już zakończona = sukces. */
  resumeCollection(i: { providerSubId: string }): Promise<void>;
  /** Zamyka otwartą sesję Checkout (nie da się jej już opłacić). Sesja już zakończona albo wygasła = sukces. */
  expireCheckout(i: { sessionId: string }): Promise<void>;
  /** Weryfikuje podpis NA SUROWYM CIELE. Rzuca WebhookSignatureError. Nic nie zapisuje. */
  parseWebhook(rawBody: Buffer, signatureHeader: string | undefined): ProviderEvent;
  /**
   * Czy komórka cennika da się kupić. Fałszywy dostawca: zawsze tak.
   * Prawdziwy Stripe: recurring bierze `price`, a gdy brak `stripe_price_id` — `price_data`;
   * płatność jednorazowa zawsze `price_data`. Id nie jest więc wymagane i komórka bez niego też jest kupowalna.
   * Dostawca, który bez id nie wystawi sesji, zwraca false — checkout wtedy 422 `price_not_purchasable`.
   */
  purchasablePrice(stripePriceId: string | null): boolean;
  /**
   * Faktura opłacona danym PaymentIntentem. Od API 2025-03-31.basil Charge, PaymentIntent i Invoice nie wskazują już na siebie
   * nawzajem, a zwrot (`charge.refunded`) i spór (`charge.dispute.created`) niosą tylko `payment_intent`. Brak powiązania = null.
   */
  invoiceIdForPaymentIntent?(paymentIntentId: string): Promise<string | null>;
  /**
   * Portal płatności dostawcy (Stripe Customer Portal): klient z automatycznym odnawianiem zmienia kartę, widzi faktury i dopłaca zaległą.
   * Adres sesji jest krótkotrwały (kilka minut), więc nie wolno go zapisywać ani powtarzać z cache idempotencji. Wymaga skonfigurowanego portalu
   * w Dashboardzie Stripe; bez niego dostawca odrzuca żądanie (`PaymentProviderError`, API: 502 `payment_provider_error`).
   */
  createPortalSession?(i: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
}

// ------------------------------------------------------------------ odczyty z Nightscouta (orchestrator)
/** Czytanie API instancji Nightscout po sieci instancji (`ns-<subdomain>:1337`) – tylko w orchestratorze. */
export interface NightscoutReader {
  /**
   * GET `path` (np. `/api/v1/entries/sgv.json?count=10`) z nagłówkiem api-secret. Zwraca JSON albo rzuca (timeout: błąd ze ścieżką bez
   * zapytania). `timeoutMs` – własny limit czasu tego żądania (np. backfill 90 dni), domyślnie limit czytnika.
   */
  get(i: { subdomain: string; apiSecret: string }, path: string, opts?: { timeoutMs?: number }): Promise<unknown>;
  /**
   * POST / PUT / DELETE (zapis dziennika do Nightscouta: `/api/v1/treatments`). Zwraca JSON odpowiedzi (albo null dla
   * pustej). HTTP 404 przy DELETE => `{ notFound: true }` (wpis już usunięty w Nightscoucie); inne błędy rzucają.
   */
  send(i: { subdomain: string; apiSecret: string }, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
}

// ------------------------------------------------------------------ chmury producentów CGM (źródła danych)
export type CgmCloudKind = 'linkup' | 'dexcomshare';
/** wynik sprawdzenia logowania w chmurze producenta; `error` = kod pokazywany klientowi (bez treści odpowiedzi producenta) */
export type CgmProbeResult =
  | { ok: true; patients: number }
  | { ok: false; error: 'bad_credentials' | 'terms' | 'privacy_policy' | 'verify_email' | 'wrong_region' | 'no_connection' | 'locked' | 'unreachable'; region?: string };
/**
 * Sprawdza poświadczenia LibreLinkUp / Dexcom Share tak, jak zrobi to wtyczka `connect` Nightscouta – żeby klient od razu
 * wiedział, co poprawić (złe hasło, nowy regulamin Abbotta, zły region, brak udostępnienia). Nie zapisuje niczego u producenta.
 */
export interface CgmCloud {
  probe(kind: CgmCloudKind, c: { region: string; username: string; password: string }): Promise<CgmProbeResult>;
}

// ------------------------------------------------------------------ Telegram (powiadomienia)
export interface TelegramUpdate {
  updateId: number;
  chatId: string;
  /** imię / nazwa z Telegrama (do listy odbiorców) */
  name: string;
  text?: string;
  /** naciśnięty przycisk pod wiadomością; `messageId` = `callback_query.message.message_id` */
  callback?: { id: string; data: string; messageId?: number };
}
export type TelegramButton = { text: string; data?: string; url?: string };
/**
 * Błąd Bot API widoczny dla operatora (AUD-008): `unauthorized` = token cofnięty albo zły (401, getUpdates także 403 / 404), `conflict` = drugi
 * proces czyta getUpdates tym samym tokenem albo ustawiono webhook (409), `rate_limited` = 429 (`retryAfterSec` z `parameters.retry_after`),
 * `transient` = sieć, timeout, 5xx.
 */
export type TelegramErrorCode = 'unauthorized' | 'conflict' | 'rate_limited' | 'transient';
/** `blocked` = czat zablokował bota (403 przy wysyłce); `failed` = chwilowy błąd (ponowienie); `unauthorized` / `rate_limited` jak w TelegramErrorCode */
export type TelegramSendResult = { ok: true; messageId: number } | { ok: false; error: 'blocked' | 'failed' | 'unauthorized' | 'rate_limited'; retryAfterSec?: number };
/** getUpdates nie zwrócił listy: kod i opis Telegrama (bez tokenu) zamiast pustej listy, która wyglądała jak „brak wiadomości” */
export class TelegramApiError extends Error {
  constructor(readonly code: TelegramErrorCode, readonly method: string, description = '', readonly retryAfterSec?: number) {
    super(`telegram ${method}: ${code}${description ? ` (${description})` : ''}`);
    this.name = 'TelegramApiError';
  }
}
/** `not_modified` = treść ta sama; `gone` = usunięta albo starsza niż 48 h. Wynik nie niesie tokenu ani opisu z API. */
export type TelegramEditResult = { ok: true } | { ok: false; error: 'not_modified' | 'gone' | 'failed' };
export interface TelegramBot {
  /** `html`: tekst z <b>…</b> (reszta escapowana); przyciski z `data` w pierwszym rzędzie, z `url` (https) w drugim */
  send(chatId: string, text: string, buttons?: TelegramButton[], opts?: { html?: boolean }): Promise<TelegramSendResult>;
  /**
   * editMessageText tej samej wiadomości: `parse_mode` i `reply_markup` jak w send. Nie rzuca; błąd edycji (wiadomość
   * niezmieniona, usunięta, starsza niż 48 h) wraca jako kod, bez tokenu i bez opisu Telegrama.
   */
  edit(chatId: string, messageId: number, text: string, buttons?: TelegramButton[], opts?: { html?: boolean }): Promise<TelegramEditResult>;
  /**
   * long polling bez webhooka (QNAP nie ma publicznego adresu); `offset` = ostatnie updateId + 1. `timeoutSec` = ile
   * Telegram trzyma zapytanie bez nowych wiadomości (0 = od razu); `signal` przerywa czekanie (zatrzymanie procesu – wtedy pusta lista).
   * Odmowa Bot API albo błąd sieci rzuca TelegramApiError (kod, opis bez tokenu), a nie zwraca pustej listy.
   */
  updates(offset: number, opts?: { timeoutSec?: number; signal?: AbortSignal }): Promise<TelegramUpdate[]>;
  answer(callbackId: string, text: string): Promise<void>;
  /** getMe przy starcie orchestratora: czy token działa (cofnięty token = log `error`, bez tokenu) */
  check(): Promise<{ ok: true; username: string } | { ok: false; error: TelegramErrorCode }>;
}

// ------------------------------------------------------------------ SMS (powiadomienia)
/** `invalid_number` = numer odrzucony na stałe (Twilio 21211/21614 – kanał wyłączany), `failed` = błąd chwilowy (ponowienie) */
export type SmsSendResult = { ok: true; providerRef: string } | { ok: false; error: 'invalid_number' | 'failed' };
export interface SmsSender {
  /** `from` = nadawca (E.164 albo nazwa alfanumeryczna); `statusCallbackUrl` = webhook statusu doręczenia (opcjonalny) */
  send(to: string, text: string, opts: { from: string; statusCallbackUrl?: string }): Promise<SmsSendResult>;
}

// ------------------------------------------------------------------ Web Push (PWA)
export interface PushSubscription { endpoint: string; p256dh: string; auth: string }
/** `gone` = 404/410 z usługi push (subskrypcja wygasła – kanał wyłączany), `failed` = błąd chwilowy */
export type PushSendResult = { ok: true } | { ok: false; error: 'gone' | 'failed' };
/** push do telefonu z aplikacją (FCM; plan-mobile.md, A9): `gone` = token telefonu nieważny (wywołujący go czyści) */
export type AppPushResult = { ok: true } | { ok: false; error: 'gone' | 'failed' };
export interface AppPushSender {
  /**
   * `data` = krótkie pola-napisy: sygnał „są nowe dane” bez wartości cukru albo alarm z treścią jak w Telegramie (alerts.ts › appAlarmData); `collapseKey` = nowsza
   * wiadomość zastępuje czekającą (bez klucza FCM trzyma każdą – alarmy); `ttlSec` = ile FCM trzyma ją dla telefonu offline
   */
  send(token: string, data: Record<string, string>, opts: { ttlSec: number; collapseKey?: string; priority: 'high' | 'normal' }): Promise<AppPushResult>;
}
export interface PushSender {
  /** `payload` = JSON (szyfrowany aes128gcm po stronie implementacji); `ttlSec` = jak długo usługa trzyma wiadomość dla offline */
  send(sub: PushSubscription, payload: string, opts?: { ttlSec?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' }): Promise<PushSendResult>;
}

// ------------------------------------------------------------------ kontenery
export interface ContainerSpec {
  name: string; // ns-<subdomain>
  image: string;
  memLimitMb: number;
  /** limit CPU (rdzenie, np. 0.5); brak = bez limitu */
  cpus?: number;
  restart: 'unless-stopped';
  network: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  healthcheck: { test: string[]; intervalSec: number; timeoutSec: number; retries: number; startPeriodSec: number };
}
/** docker-guard nie przepuszcza zmiany nazwy (guard bez reguły rename): recreate wraca do usunięcia i utworzenia kontenera. */
export class ContainerRenameRefused extends Error {
  constructor(name: string) {
    super(`docker-guard refused renaming container ${name}`);
    this.name = 'ContainerRenameRefused';
  }
}
export interface ContainerInfo {
  id: string;
  name: string;
  running: boolean;
  labels: Record<string, string>;
}
export interface ContainerRuntime {
  /** Idempotentne: istnieje → (opcjonalnie start) i zwraca; brak → tworzy i startuje. Nigdy dwóch kontenerów o tej samej nazwie. */
  ensureContainer(spec: ContainerSpec): Promise<ContainerInfo>;
  /**
   * Gdy kontener o tej nazwie istnieje: czy `ensureContainer(spec)` po jego usunięciu mogłoby utworzyć nowy (obraz jest, docker-guard przepuszcza ciało).
   * Błąd = nie da się; nic nie powstaje. Recreate przez guarda bez zmiany nazwy sprawdza to przed usunięciem starego kontenera.
   */
  checkCreatable(spec: ContainerSpec): Promise<void>;
  inspect(name: string): Promise<ContainerInfo | null>;
  start(name: string): Promise<void>;
  /** Zatrzymanie NIE usuwa kontenera ani danych. */
  stop(name: string): Promise<void>;
  restart(name: string): Promise<void>;
  /** Idempotentne; brak kontenera = sukces. Wołane z rollbacku sagi, z purge po delete_after i po udanym recreate (stary kontener `ns-<sub>.old`). */
  remove(name: string): Promise<void>;
  /**
   * Zmiana nazwy własnego kontenera (saas=true); kontener działa dalej. Recreate: stary jako `ns-<sub>.old`, dopóki nowy nie przejdzie sondy.
   * docker-guard bez reguły rename odmawia = ContainerRenameRefused.
   */
  rename(from: string, to: string): Promise<void>;
  /** GET /api/v1/status w sieci ns-saas. */
  probeStatus(name: string): Promise<{ ok: boolean; httpStatus?: number; error?: string }>;
}

// ------------------------------------------------------------------ routing (Traefik file provider)
export interface RouteWriter {
  /**
   * Idempotentne: zapisuje (atomowo) konfigurację routera dla `ns-<subdomain>`. Plik NIE zawiera ENV ani sekretów kontenera.
   * `legacyHost` – drugi router na ten sam serwis (okres przejściowy domeny). Brak = tylko host kanoniczny.
   */
  writeRoute(subdomain: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }): Promise<void>;
  /** Idempotentne; brak pliku = sukces. */
  removeRoute(subdomain: string): Promise<void>;
  /** Subdomeny, dla których istnieje plik zarządzany przez orchestrator (do uzgadniania). */
  listRoutes(): Promise<string[]>;
}

// ------------------------------------------------------------------ mongo
export interface MongoAdmin {
  /** Idempotentne: tworzy użytkownika z rolą readWrite WYŁĄCZNIE na `db` albo ustawia to samo hasło, jeśli istnieje. */
  ensureTenant(i: { db: string; user: string; password: string }): Promise<void>;
  tenantExists(db: string, user: string): Promise<boolean>;
  /** Idempotentne; wołane tylko z rollbacku sagi i z purge po delete_after. */
  dropTenant(i: { db: string; user: string }): Promise<void>;
}

// ------------------------------------------------------------------ kolejka
export type JobName = 'webhook.process' | 'instance.provision' | 'instance.reconcile' | 'instance.restart' | 'instance.reconfigure' | 'source.check';
export interface JobData {
  'webhook.process': { eventRowId: number };
  'instance.provision': { instanceId: string };
  'instance.reconcile': { instanceId: string };
  'instance.restart': { instanceId: string };
  /** kontener tworzony od nowa z aktualnym ENV (zmiana źródła danych); dane w Mongo zostają */
  'instance.reconfigure': { instanceId: string };
  /** Źródła danych: logowanie u producenta w orchestratorze (API bez wyjścia na internet) */
  'source.check': { instanceId: string };
}
export interface JobQueue {
  /**
   * jobId zapewnia deduplikację (BullMQ: jobId). `removeWhenDone`: zadanie znika z kolejki po zakończeniu (sukces albo ostatnia porażka), więc ten sam
   * jobId można dodać znowu dopiero wtedy; bez tego zakończone zadanie trzyma swój jobId przez 24 h (sukces) albo 14 dni (porażka).
   */
  enqueue<N extends JobName>(name: N, data: JobData[N], opts?: { jobId?: string; delayMs?: number; removeWhenDone?: boolean }): Promise<void>;
}
export type JobHandlers = { [N in JobName]: (data: JobData[N], ctx: { attempt: number; maxAttempts: number }) => Promise<void> };

export const JOB_RETRY = { attempts: 8, backoffBaseMs: 2000 } as const; // exponential: 2s, 4s, 8s, ...

// ------------------------------------------------------------------ poczta (tylko outbox -> Mailer)
export interface OutgoingEmail {
  to: string;
  template: string;
  payload: Record<string, unknown>;
  /** Stabilny klucz wysyłki (id wiersza outboxu): dostawca poczty może dzięki niemu odrzucić duplikat po ponowieniu. */
  idempotencyKey?: string;
}
export interface Mailer {
  send(m: OutgoingEmail): Promise<void>;
}

// ------------------------------------------------------------------ magazyn obiektów (backupy)
export interface ObjectStorage {
  put(key: string, body: Buffer): Promise<void>;
  /** Zapis z pliku na dysku strumieniem, bez wczytania go do pamięci (nocny backup, AUD-120). Plik źródłowy sprząta wołający. */
  putFile(key: string, path: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<Array<{ key: string; size: number; lastModified: Date }>>;
}
