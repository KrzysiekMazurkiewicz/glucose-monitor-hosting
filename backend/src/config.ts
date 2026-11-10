import { isIP } from 'node:net';
import { z } from 'zod';
import { createConsoleLogger } from './api/logging.js';
import { RETENTION_DAYS_DEFAULT, readRetentionDays } from './domain/retention-days.js';
import { HOST_SUFFIX_MAX, isValidHostSuffix } from './domain/subdomain.js';
import { parseWindowEnv, type BuildWindow } from './services/aaps/window.js';
import { REPO_RE } from './services/aaps/vault.js';
import { PAYMENT_METHODS, type BillingMode, type PaymentMethod } from './ports.js';

/** Widoczna marka. Jedno miejsce: maile, alarmy, User-Agent, nazwy w Stripe. */
export const DEFAULT_BRAND = 'GlucareHub';
/** Prefiks pola `type` w problem+json. Zawsze https, ze ścieżką, z końcowym `/` po normalizacji. */
export const DEFAULT_ERROR_TYPE_BASE_URL = 'https://glucarehub.com/problems/';
/** Domena skrzynek kontaktowych (apex, Cloudflare Email Routing). */
export const DEFAULT_CONTACT_DOMAIN = 'glucarehub.com';
/** Nadawca systemowy na subdomenie `send.` (apex ma Email Routing, więc From nie może być na apexie). */
export const DEFAULT_MAIL_FROM = 'noreply@send.glucarehub.com';
/** wartości domyślne, z którymi produkcja nie startuje (production-config, AUD-114) */
export const DEFAULT_BASE_DOMAIN = 'ns.example.test';
export const DEFAULT_APP_URL = 'http://localhost:5173';

export interface ContactAddresses {
  support: string;
  hello: string;
  billing: string;
  privacy: string;
  security: string;
}

/** Pięć skrzynek z jednej domeny. Reply-To maili systemowych = `support`. */
export function contactAddresses(domain: string): ContactAddresses {
  return {
    support: `support@${domain}`,
    hello: `hello@${domain}`,
    billing: `billing@${domain}`,
    privacy: `privacy@${domain}`,
    security: `security@${domain}`,
  };
}

/** Token marki do nagłówków (małe litery, bez spacji). */
export function brandToken(brand: string): string {
  return brand.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'app';
}

/** User-Agent wysyłany do cudzych API (Resend, GitHub). */
export function productUserAgent(brand: string, component: string): string {
  return `${brandToken(brand)}-${component}/1`;
}

/** Gdy MAIL_FROM to sam adres, dokleja widoczną nazwę marki. `Nazwa <adres>` zostaje jak jest. */
export function formatMailFrom(mailFrom: string, brand: string): string {
  return mailFrom.includes('<') ? mailFrom : `${brand} <${mailFrom}>`;
}

const httpsPathPrefix = (name: string) => z.string().trim().refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.search === '' && u.hash === '' && u.pathname !== '' && u.pathname !== '/';
  } catch {
    return false;
  }
}, `${name} must be an https URL with a path, without userinfo, query or fragment`);

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

/** Flaga bezpieczeństwa: nierozpoznana wartość to błąd (a nie ciche `false`). Puste/brak = undefined (decyduje wartość domyślna). */
const strictBool = (name: string) =>
  z.union([z.boolean(), z.string()]).optional().transform((v, ctx) => {
    if (v === undefined || v === '') return undefined;
    if (typeof v === 'boolean') return v;
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'off'].includes(s)) return false;
    ctx.addIssue({ code: 'custom', message: `${name} must be true or false` });
    return z.NEVER;
  });

/**
 * TRUST_PROXY: komu wolno wierzyć w X-Forwarded-For (od tego zależy `req.ip`, a więc limit żądań per IP).
 * `false` (domyślnie) = nikomu: IP = adres gniazda; `true` = każdemu (NIEBEZPIECZNE: klient podaje dowolny XFF i omija limit);
 * lista adresów/CIDR (IPv4/IPv6) = tylko proxy z tych adresów (reszta łańcucha XFF jest brana od prawej).
 * Sama LICZBA skoków jest odrzucana: Fastify 5 traktuje ją fail-closed (nie ufa nikomu, więc `TRUST_PROXY=1` po cichu dawałoby `req.ip` = adres proxy
 * i jeden wspólny licznik limitu dla wszystkich klientów). Lepiej zatrzymać start niż działać inaczej, niż mówi konfiguracja.
 */
export type TrustProxy = boolean | string[];
export function parseTrustProxy(raw: string | undefined): TrustProxy {
  const v = (raw ?? '').trim();
  if (v === '' || v.toLowerCase() === 'false') return false;
  if (v.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(v)) {
    throw new Error(`TRUST_PROXY: a hop count ("${v}") is not supported (Fastify 5 would trust nobody and all clients would share one rate-limit counter); use false | true | comma-separated IP/CIDR list of your proxy network`);
  }
  const list = v.split(',').map((x) => x.trim());
  for (const item of list) {
    if (!isIpOrCidr(item)) throw new Error(`TRUST_PROXY must be false | true | comma-separated IP/CIDR list (invalid entry: "${item}")`);
  }
  return list;
}
const trustProxy = z.string().optional().transform((v, ctx) => {
  try { return parseTrustProxy(v); } catch (e) { ctx.addIssue({ code: 'custom', message: (e as Error).message }); return z.NEVER; }
});

/** Adres IP albo CIDR (IPv4/IPv6) – jeden wpis listy TRUST_PROXY / CLIENT_IP_HEADER_FROM. */
function isIpOrCidr(item: string): boolean {
  const m = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(item);
  const ver = m ? isIP(m[1]!) : 0;
  return !!m && ver !== 0 && (m[2] === undefined || Number(m[2]) <= (ver === 4 ? 32 : 128));
}

/**
 * CLIENT_IP_HEADER + CLIENT_IP_HEADER_FROM: adres klienta z nagłówka krawędzi, np. `cf-connecting-ip` w układzie Cloudflare → Traefik → API
 * (deploy/TRAEFIK-ONLY-QNAP.md). Traefik bez wtyczek nie przepisze tego nagłówka do X-Forwarded-For, a dopisuje do XFF adres krawędzi Cloudflare,
 * więc samo TRUST_PROXY dałoby `req.ip` = adres Cloudflare (wspólny licznik limitu dla wszystkich klientów tej krawędzi).
 * Nagłówek liczy się tylko od bezpośredniego rozmówcy z listy FROM (sieć Traefika) i tylko z jednym poprawnym adresem (src/api/client-ip.ts).
 * FROM to osobna lista, a nie TRUST_PROXY: nginx `web` przekazuje nagłówki klienta bez zmian, więc ufanie mu w tym nagłówku pozwoliłoby podać dowolny adres.
 * Obie zmienne razem albo żadna; puste (domyślnie) = wyłączone, `req.ip` jak dotąd.
 */
export interface ClientIpHeaderConfig { header: string; from: string[] }
export function parseClientIpHeader(header: string | undefined, from: string | undefined): ClientIpHeaderConfig | null {
  const name = (header ?? '').trim().toLowerCase();
  const list = (from ?? '').trim();
  if (name === '' && list === '') return null;
  if (name === '' || list === '') {
    throw new Error('CLIENT_IP_HEADER and CLIENT_IP_HEADER_FROM must be set together (header name + comma-separated IP/CIDR list of the proxies allowed to send it) or both left empty');
  }
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`CLIENT_IP_HEADER must be an HTTP header name such as cf-connecting-ip (got "${name}")`);
  if (name === 'x-forwarded-for') throw new Error('CLIENT_IP_HEADER cannot be x-forwarded-for (that header is governed by TRUST_PROXY)');
  const items = list.split(',').map((x) => x.trim());
  for (const item of items) {
    if (!isIpOrCidr(item)) throw new Error(`CLIENT_IP_HEADER_FROM must be a comma-separated IP/CIDR list (invalid entry: "${item}")`);
  }
  return { header: name, from: items };
}

/** Jeden adres. Puste = alarm wyłączony (bez błędu startu). Więcej niż jeden adres albo śmieci = błąd startu. */
function optionalAlertEmail(name: string) {
  return z.string().optional().transform((v, ctx) => {
    const s = (v ?? '').trim();
    if (s.length === 0) return undefined;
    if (s.length > 254 || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(s)) {
      ctx.addIssue({ code: 'custom', message: `${name} must be a single email address` });
      return z.NEVER;
    }
    return s;
  });
}

/**
 * Limit czasu w ms z env (AUD-112). Brak = wartość domyślna. Wartość niecałkowita albo spoza zakresu = domyślna i ostrzeżenie z nazwą
 * zmiennej, bez odmowy startu: zły limit czasu nie może zatrzymać orchestratora (lekcja z 8.10.2026).
 */
function readTimeoutMs(raw: string | undefined, name: string, def: number, range: [number, number], warn: (obj: unknown, msg?: string) => void): number {
  const s = raw?.trim();
  if (!s) return def;
  const n = Number(s);
  if (Number.isSafeInteger(n) && n >= range[0] && n <= range[1]) return n;
  warn({ field: name, rejected: s.slice(0, 32), fallback: def, min: range[0], max: range[1] }, `${name} ignored: expected whole milliseconds in range; using default ${def}`);
  return def;
}

/** Puste / białe znaki = brak (panel backupów hosta wyłączony). NUL i bardzo długie ścieżki odrzucamy przy starcie. */
function optionalPath(name: string) {
  return z.string().optional().transform((v, ctx) => {
    const s = (v ?? '').trim();
    if (s.length === 0) return undefined;
    if (s.length > 4096 || s.includes('\0')) {
      ctx.addIssue({ code: 'custom', message: `${name} is too long or contains NUL` });
      return z.NEVER;
    }
    return s;
  });
}

const ISO_8601 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Ścisły ISO 8601 date-time. Parsujemy instant, potem składamy go z powrotem w tej samej strefie
 * i porównujemy ze składowymi ze stringa. `Date` samo przesuwa 31 lutego i godzinę 24 — takie wartości odpadają.
 * Puste nie jest tu sprawdzane.
 */
export function isIso8601(value: string): boolean {
  const m = ISO_8601.exec(value);
  if (!m) return false;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const hour = Number(m[4]), minute = Number(m[5]), second = Number(m[6]);
  const fraction = m[7];
  const zone = m[8]!;
  let offsetMin = 0;
  if (zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    offsetMin = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  }
  const ms = fraction === undefined ? 0 : Number(fraction.padEnd(3, '0').slice(0, 3));
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return false;
  const utc = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMin * 60_000;
  const shifted = new Date(utc + offsetMin * 60_000);
  return parsed.getTime() === utc
    && shifted.getUTCFullYear() === year
    && shifted.getUTCMonth() + 1 === month
    && shifted.getUTCDate() === day
    && shifted.getUTCHours() === hour
    && shifted.getUTCMinutes() === minute
    && shifted.getUTCSeconds() === second
    && shifted.getUTCMilliseconds() === ms;
}

const deploymentWarn = createConsoleLogger().warn;
/** Jedno ostrzeżenie, bez wartości (mogłaby być sekretem). */
function warnIgnored(variable: 'APP_COMMIT' | 'APP_BUILT_AT'): void {
  deploymentWarn({ variable }, 'invalid value ignored');
}

/** APP_COMMIT: pusty lub `unknown` → `unknown`; hex 7–64 → pierwsze 12 znaków. Inna wartość nie zatrzymuje startu: `unknown` i ostrzeżenie. */
export function normalizeCommit(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  if (s === '' || s.toLowerCase() === 'unknown') return 'unknown';
  if (!/^[0-9a-f]{7,64}$/i.test(s)) {
    warnIgnored('APP_COMMIT');
    return 'unknown';
  }
  return s.toLowerCase().slice(0, 12);
}

/** APP_BUILT_AT: puste → null. Ścisły ISO 8601 zostaje bez zmian. Inaczej null i ostrzeżenie, start trwa dalej. */
export function normalizeBuiltAt(raw: string | undefined): string | null {
  const s = (raw ?? '').trim();
  if (s === '') return null;
  if (!isIso8601(s)) {
    warnIgnored('APP_BUILT_AT');
    return null;
  }
  return s;
}

const appCommit = z.string().optional().transform((v) => normalizeCommit(v));
const appBuiltAt = z.string().optional().transform((v) => normalizeBuiltAt(v));

const urlTemplate = (name: string, required: string[] = []) =>
  z.string().default('').refine((v) => v === '' || /^https?:\/\//i.test(v), `${name} must start with http:// or https://`)
    .refine((v) => v === '' || required.every((r) => v.includes(r)), `${name} must contain ${required.join(', ')}`);

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  // Skrót commita (hex). Puste = 'unknown'. Zła wartość nie zatrzymuje startu: też 'unknown' i jedno ostrzeżenie bez treści.
  APP_COMMIT: appCommit,
  // Ścisły ISO 8601 date-time. Puste lub nieprawidłowe (także niemożliwa data) = null i ostrzeżenie, bez zatrzymania startu.
  APP_BUILT_AT: appBuiltAt,
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  BASE_DOMAIN: z.string().min(3).default(DEFAULT_BASE_DOMAIN),
  // Opcjonalny sufiks etykiety hosta instancji: host = <subdomena><INSTANCE_HOST_SUFFIX>.<BASE_DOMAIN> (np. `-gh` + example.test => anna-gh.example.test).
  // Pusty = <subdomena>.<BASE_DOMAIN> (bez zmian). Wartość: '-' + [a-z0-9-], bez kropki, bez '-' na końcu i bez '--', max 16 znaków. Sufiks pozwala użyć istniejącego
  // wildcardu pierwszego poziomu (*.domena) i nie zderzyć się z innymi hostami; patrz deploy/staging/TEST-MODE-QNAP.md.
  INSTANCE_HOST_SUFFIX: z.string().default('').refine(isValidHostSuffix, `INSTANCE_HOST_SUFFIX must be empty or '-' followed by [a-z0-9-] (no dot, no trailing '-', no '--', max ${HOST_SUFFIX_MAX} chars)`),
  // Ile dni stary host instancji zostaje obok nowego po migracji domeny (kolumna legacy_until). Domyślnie 60.
  LEGACY_HOST_DAYS: z.coerce.number().int().min(1).max(3650).default(60),
  // Poprzednia domena instancji, tylko dla skryptu migracji, gdy plik Traefika nie ma jeszcze Host(). Puste = bierz stary host z pliku.
  LEGACY_BASE_DOMAIN: z.string().trim().toLowerCase().default('').refine(
    (v) => v === '' || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(v),
    'LEGACY_BASE_DOMAIN must be empty or a bare domain',
  ),
  LEGACY_INSTANCE_HOST_SUFFIX: z.string().default('').refine(isValidHostSuffix, `LEGACY_INSTANCE_HOST_SUFFIX must be empty or '-' followed by [a-z0-9-] (no dot, no trailing '-', no '--', max ${HOST_SUFFIX_MAX} chars)`),
  APP_URL: z.string().default(DEFAULT_APP_URL),
  // Widoczna marka (maile, Telegram, User-Agent, nazwa produktu w Stripe). Nie jest nazwą kontenera ani kluczem technicznym.
  BRAND: z.string().trim().min(1).max(40).default(DEFAULT_BRAND).refine((v) => /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(v), 'BRAND must be a short display name (letters, digits, space, . _ -)'),
  // Pole `type` w application/problem+json. Domyślnie https://glucarehub.com/problems/ (normalizowane tak, by kończyło się `/`).
  ERROR_TYPE_BASE_URL: httpsPathPrefix('ERROR_TYPE_BASE_URL').default(DEFAULT_ERROR_TYPE_BASE_URL),
  // Skrzynki support@ hello@ billing@ privacy@ security@ oraz Reply-To. Apex (Email Routing), nie subdomena send.
  CONTACT_EMAIL_DOMAIN: z.string().trim().toLowerCase().default(DEFAULT_CONTACT_DOMAIN).refine(
    (v) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(v),
    'CONTACT_EMAIL_DOMAIN must be a bare domain',
  ),
  // Z credentials:true CORS wymaga KONKRETNYCH originów (lista po przecinku): schemat://host[:port], bez ścieżki, bez końcowego '/', bez '*'.
  CORS_ORIGIN: z.string().default('http://localhost:5173').refine(
    (v) => v.split(',').map((x) => x.trim()).every((o) => /^https?:\/\/[^\/*\s,]+$/i.test(o)),
    'CORS_ORIGIN must be a list of concrete origins (scheme://host[:port], no path, no trailing slash, no wildcard) – cookies with credentials cannot use "*"',
  ),
  // false (domyślnie) = tylko cookie `gh_session` (token nie trafia do body, nagłówek Authorization jest ignorowany). true = dodatkowo Bearer (skrypty, testy).
  SESSION_BEARER_ENABLED: bool.default(false),
  // Atrybut Secure cookie `gh_session`/`gh_csrf`. Domyślnie true tylko przy NODE_ENV=production. `false` pozwala na staging po HTTP (np. sieć domowa) z NODE_ENV=production.
  // NIE wyłączaj na publicznym HTTPS: przeglądarka wysłałaby wtedy cookie sesji także po http://.
  COOKIE_SECURE: strictBool('COOKIE_SECURE'),
  // Tylko staging w zaufanej sieci: pozwala na DEV_FAKES przy NODE_ENV=production (fake Stripe/Docker/Mongo/mail). Wymaga niepustego STRIPE_WEBHOOK_SECRET.
  ALLOW_FAKES_IN_PRODUCTION: bool.default(false),
  HOST_ID: z.string().default('node-1'),
  // Orchestrator odmawia startu z HOST_ID spoza rejestru serwerów, gdy instancje innego hosta nie mają żywego heartbeatu (przenosiny z literówką albo bez
  // HOST_ID odcięłyby je od sond, alarmów, kopii i routingu – AUD-092). true = świadoma zmiana (runbook przenosin w docs/DEPLOY.md).
  ALLOW_HOST_ID_CHANGE: bool.default(false),
  /** nazwa węzła w panelu admina (np. „QNAP · Dom”); HOST_ID zostaje identyfikatorem w bazie (instances.host_id) – jego zmiana odcięłaby istniejące instancje */
  HOST_LABEL: z.string().trim().max(40).optional(),
  /** Źródła danych: sprawdzaj logowanie LibreLinkUp / Dexcom od razu w API (wymaga wyjścia API na internet). false = sprawdza orchestrator w tle (staging/QNAP: API w sieci internal) */
  CGM_CHECK_FROM_API: bool.default(false),
  /** opis lokalizacji węzła w panelu admina (np. „Warszawa”) */
  HOST_LOCATION: z.string().trim().max(40).optional(),
  // Powiadomienia przez Telegram: token bota z @BotFather (tylko orchestrator wysyła) i jego nazwa (API buduje link t.me/<bot>)
  TELEGRAM_BOT_TOKEN: z.string().trim().regex(/^(|\d+:[A-Za-z0-9_-]{30,})$/).optional(),
  TELEGRAM_BOT_USERNAME: z.string().trim().regex(/^(|@?[A-Za-z0-9_]{5,32})$/).optional(),
  // KANAŁY OPCJONALNE (push, SMS): zmienne są tu zwykłymi tekstami, a komplet i format sprawdza `resolveChannels` w loadConfig. Niepełny albo błędny zestaw NIE zatrzymuje
  // startu (dawniej zod albo wyjątek = API i orchestrator w pętli restartów = zero alarmów na WSZYSTKICH kanałach, także na Telegramie; QA Q14): kanał jest wtedy
  // niedostępny, błąd idzie do logu (same nazwy zmiennych, bez wartości), a panel pokazuje „Kanał X: niepełna konfiguracja serwera” (`AppConfig.channelIssues`).
  // Powiadomienia push w przeglądarce (Web Push, VAPID). Klucz publiczny idzie do frontu (subskrypcja urządzenia), prywatny tylko do wysyłki.
  // Puste = kanał push niedostępny: krok „Zainstaluj aplikację” liczy wtedy tryb standalone. Para kluczy: `npx web-push generate-vapid-keys` (base64url, P-256).
  // KOMPLET (klucz publiczny, prywatny i nadawca): sam klucz publiczny pozwalałby przeglądarkom zapisać subskrypcję, której serwer nigdy nie użyje (alarmy wychodzą
  // z orchestratora, który potrzebuje klucza prywatnego i `sub` w podpisie VAPID). Zmiana pary unieważnia subskrypcje.
  PUSH_VAPID_PUBLIC_KEY: z.string().trim().optional(),
  PUSH_VAPID_PRIVATE_KEY: z.string().trim().optional(),
  PUSH_VAPID_SUBJECT: z.string().trim().optional(),
  // Push do telefonów z aplikacją (Firebase Cloud Messaging, plan-mobile.md A9): ścieżka do pliku klucza konta usługi projektu Firebase, zamontowanego
  // tylko w orchestratorze. Puste = bez pushy (telefon odświeża cukier na blokadzie sam, rzadziej). Zły plik nie zatrzymuje startu (ostrzeżenie w logu).
  FCM_SERVICE_ACCOUNT_FILE: z.string().trim().optional(),
  // Kanał SMS (Twilio). Token tylko do podpisu webhooków (API) i wysyłki (orchestrator). Puste SID = kanał SMS niedostępny.
  // TWILIO_SENDERS: nadawca per region danych, np. `eu-central=+48500100200,us-east=+14155550100` (numer E.164 albo nazwa alfanumeryczna);
  // TWILIO_FROM = nadawca domyślny (regiony bez wpisu). Region odbiorcy do czasu P14: z prefiksu numeru (+1 → us-east, reszta → eu-central).
  TWILIO_ACCOUNT_SID: z.string().trim().default(''),
  TWILIO_AUTH_TOKEN: z.string().trim().default(''),
  TWILIO_FROM: z.string().trim().default(''),
  TWILIO_SENDERS: z.string().trim().default(''),
  // Limit SMS na miesiąc per konto wg planu (klucz = id planu; po P2: solo=30, family=100). Po wyczerpaniu alarm idzie kanałami bezpłatnymi.
  SMS_MONTHLY_LIMITS: z.string().trim().default('trial=100,standard=30,plus=100'),
  // Hamulce nadużyć kanałów alarmów (AUD-006): test z panelu najwyżej tyle razy na dobę na konto (429 test_daily_limit) i najwyżej tyle maili alarmowych
  // na dobę na jeden adres (ponad limit e-mail jest pomijany – `skipped` / `email_daily_limit` w historii; pozostałe kanały bez zmian).
  ALERT_TEST_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  ALERT_EMAIL_DAILY_LIMIT: z.coerce.number().int().min(1).max(10000).default(100),
  // Publiczny adres API (webhooki Twilio, przyciski push wołające /v1/alerts/act). Puste = APP_URL (front i /v1 pod jedną domeną). Błędny adres (nie http:// ani https://):
  // wraca APP_URL, a SMS (podpis webhooków liczy się z tego adresu) jest niedostępny.
  PUBLIC_API_URL: z.string().trim().default(''),
  JWT_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().min(1), // base64, 32 bajty
  SESSION_TTL_HOURS: z.coerce.number().default(12),
  MAGIC_LINK_TTL_MINUTES: z.coerce.number().default(15),

  STRIPE_SECRET_KEY: z.string().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().default(''),
  BLIK_RECURRING_ENABLED: bool.default(false),
  PAYPAL_ENABLED: bool.default(false),
  // Włączone metody płatności (lista po przecinku, opcjonalnie `metoda:tryb`, tryb = recurring | manual_renewal). Domyślne tryby: card/paypal/sepa_debit recurring,
  // blik/p24 manual_renewal (blik = recurring tylko przy BLIK_RECURRING_ENABLED=true i PLN). `paypal` jest też włączany przez PAYPAL_ENABLED=true. Patrz docs/PAYMENT-METHODS.md.
  PAYMENT_METHODS: z.string().default('card,blik,p24,sepa_debit'),
  // Tryb deweloperski API bez Stripe/Redisa/Dockera (fake'i + worker InProcessQueue). Odmowa startu przy NODE_ENV=production (patrz src/dev-runtime.ts).
  DEV_FAKES: bool.default(false),
  DEV_WORKER_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(500),
  // Szablony URL (puste = domyślny oparty o APP_URL). Patrz docs/WEBHOOKS.md i .env.example.
  MAGIC_LINK_URL_TEMPLATE: urlTemplate('MAGIC_LINK_URL_TEMPLATE', ['{token}']),
  CHECKOUT_SUCCESS_URL_TEMPLATE: urlTemplate('CHECKOUT_SUCCESS_URL_TEMPLATE'),
  CHECKOUT_CANCEL_URL_TEMPLATE: urlTemplate('CHECKOUT_CANCEL_URL_TEMPLATE'),

  // Tryb testowy GlucareHub: prawdziwe instancje powstają tylko dla planu darmowego (cena 0), plany płatne są wyłączone (404 plan_not_found, brak na GET /v1/plans),
  // a limit instancji domyślnie wynosi 3 (nadpisywalny MAX_INSTANCES). Patrz deploy/staging/TEST-MODE-QNAP.md.
  FREE_PLAN_ONLY_TEST_MODE: bool.default(false),
  // Co tworzy orchestrator: docker (prawdziwe kontenery przez docker-guard + prawdziwe Mongo) albo fake (w pamięci procesu; tylko do prób bez Dockera).
  INSTANCE_RUNTIME: z.enum(['docker', 'fake']).default('docker'),
  // Wartość STARTOWA limitu liczby instancji węzła (suma slotów provisioning|running|stopped): bez zapisu z panelu efektywny limit = min(budżet pamięci, MAX_INSTANCES). Puste = tylko budżet pamięci (w trybie testowym: 3).
  // Liczba zapisana w panelu (Ustawienia → Miejsca w becie, admin_settings.beta_seats) ją zastępuje i może ją przekroczyć. 0 to zamrożenie (runbook cutoveru): nowe instancje nie powstają niezależnie od panelu.
  // Ile instancji Nightscout (subskrypcji) może mieć jedno konto. Domyślnie 5 (w trybie testowym 3 – tyle co węzeł).
  MAX_INSTANCES_PER_ACCOUNT: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(1).max(100).optional()),
  MAX_INSTANCES: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(10000).optional()),
  // Dodatkowe zarezerwowane subdomeny (lista po przecinku), np. nazwy hostów i kontenerów, których klient nie może zająć (Nightscouty Zosi).
  RESERVED_SUBDOMAINS_EXTRA: z.string().default(''),
  // Subdomeny albo etykiety legacy pomijane przez domain:cutover (po przecinku), oprócz --except i RESERVED_SUBDOMAINS_EXTRA.
  CUTOVER_EXCLUDE: z.string().default(''),
  NODE_MEMORY_MB: z.coerce.number().int().default(24576),
  NODE_RESERVE_MB: z.coerce.number().int().default(12800),
  INSTANCE_MEM_LIMIT_MB: z.coerce.number().int().default(192),
  // Limit CPU na kontener instancji (liczba rdzeni, np. 0.5). Puste/0 = bez limitu CPU. Na współdzielonym hoście (QNAP) ustaw, żeby instancja testowa nie zagłodziła cudzych kontenerów.
  INSTANCE_CPUS: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().min(0).max(64).optional()),

  // Terminy nieodwracalnych kroków (zawieszenie, usunięcie danych, wygaśnięcie checkoutu) z dolną granicą (AUD-115): 0 albo wartość ujemna
  // kasowałaby dane klienta tuż po mailu ostrzegawczym. Poza zakresem = błąd startu z nazwą zmiennej.
  GRACE_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  // Liczba całkowita. Brak = 60. Poza 30–90 zostaje w configu; odczyt limitów dociska (admin-limits).
  // Niecałkowite (`abc`, `10.5`) nie dochodzi do zoda: readRetentionDays w loadConfig podstawia 60 i loguje ostrzeżenie.
  RETENTION_DAYS: z.coerce.number().int().default(RETENTION_DAYS_DEFAULT),
  DELETION_WARNING_DAYS: z.coerce.number().int().min(7).max(365).default(14),
  GDPR_DELETE_DELAY_HOURS: z.coerce.number().int().min(24).max(720).default(72),
  CHECKOUT_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  // zamówienie z wpłatą w drodze (sesja zakończona przed obciążeniem, np. SEPA) czeka na wpłatę najwyżej tyle dni (AUD-004)
  PENDING_PAYMENT_MAX_DAYS: z.coerce.number().int().min(1).default(14),
  // Zewnętrzny strażnik silnika alarmów (healthchecks.io, AUD-018): ping po każdym przebiegu care z udaną oceną i wysyłką, `/fail` przy błędzie.
  // Puste = brak strażnika (w produkcji ostrzeżenie przy starcie). Tylko https z ścieżką, bez danych logowania i query.
  ALERTS_HEARTBEAT_URL: z.union([z.literal(''), httpsPathPrefix('ALERTS_HEARTBEAT_URL')]).default(''),
  // Zdrowie kolejki zadań (AUD-119): najstarszy webhook „received” i instancja w provisioning bez postępu starsze niż tyle minut = /healthz 503
  QUEUE_WEBHOOK_MAX_AGE_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
  QUEUE_PROVISIONING_MAX_AGE_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().positive().default(24),
  IDEMPOTENCY_STALE_SECONDS: z.coerce.number().int().positive().default(300),
  REMINDER_DAYS: z.string().default('7,3,1'),

  NS_IMAGE: z.string().default('nightscout/cgm-remote-monitor:latest'),
  // NODE_ENV=production odmawia startu z NS_IMAGE bez tagu albo z :latest (patrz src/production-config.ts). true = świadomy wyjątek.
  ALLOW_UNPINNED_NS_IMAGE: bool.default(false),
  DOCKER_NETWORK: z.string().default('ns-saas'),
  DOCKER_HOST_URL: z.string().default('http://docker-socket-proxy:2375'),
  // Limity czasu (AUD-112) DOCKER_TIMEOUT_MS, DOCKER_STOP_TIMEOUT_MS, MONGO_ADMIN_SOCKET_TIMEOUT_MS i S3_SOCKET_TIMEOUT_MS czyta readTimeoutMs w loadConfig:
  // zła wartość = domyślna i ostrzeżenie, nigdy błąd startu.
  MONGO_ADMIN_URI: z.string().default('mongodb://mongo-saas:27017'),
  MONGO_INTERNAL_HOST: z.string().default('mongo-saas:27017'),
  // Skąd orchestrator wie o nowych odczytach: poll (domyślnie) = odpytywanie Nightscoutów przez HTTP w pętli care; changestream = change streams Mongo
  // na MONGO_ADMIN_URI (wymaga replica set: ops/mongo/REPLSET-QNAP.md) + kontrolne odpytywanie. FAIL-SAFE jak kanały opcjonalne (Q14): inna wartość = ostrzeżenie
  // w logu i poll, Mongo bez replica set = ostrzeżenie i poll do czasu, aż strumień ruszy – nigdy błąd startu (resolveGlucoseSource, services/glucose-stream.ts).
  GLUCOSE_SOURCE: z.string().optional(),
  TRAEFIK_CERT_RESOLVER: z.string().default('cf'),
  // Routing do instancji: labels = etykiety traefik.* na kontenerze (provider docker; Traefik czyta ENV kontenerów), file = orchestrator zapisuje pliki dynamicznej konfiguracji
  // Traefika (provider file; kontenery bez etykiet traefik.*, Traefik bez dostępu do Dockera). Tryb testowy/QNAP: file.
  TRAEFIK_MODE: z.enum(['labels', 'file']).default('labels'),
  // NODE_ENV=production odmawia startu z TRAEFIK_MODE=labels (Traefik czyta ENV kontenerów instancji: API_SECRET, hasło Mongo – AUD-114). true = świadomy wybór.
  ALLOW_TRAEFIK_LABELS: bool.default(false),
  TRAEFIK_DYNAMIC_DIR: z.string().default('/etc/traefik/dynamic'),
  TRAEFIK_ENTRYPOINT: z.string().regex(/^[A-Za-z0-9_-]+$/).default('websecure'),
  // false = router bez sekcji tls (TLS kończy się wcześniej, np. w Nginx Proxy Manager; Traefik słucha na entrypoincie `web`).
  TRAEFIK_TLS: bool.default(true),
  // Middleware dopisywane do każdego routera instancji (lista po przecinku, np. `cloudflare-only@file`).
  TRAEFIK_ROUTER_MIDDLEWARES: z.string().default(''),

  // Poczta transakcyjna przez Resend (https://resend.com). Brak klucza = mailer tylko loguje (LoggingFakeMailer). Klucz WYŁĄCZNIE z env, nigdy do repo/logów.
  RESEND_API_KEY: z.string().trim().default('').refine((v) => v === '' || /^[\x21-\x7e]+$/.test(v), 'RESEND_API_KEY must be printable ASCII without spaces'),
  // Nadawca: `adres@domena` albo `Nazwa <adres@domena>`; domena MUSI być zweryfikowana w Resend (SPF/DKIM).
  MAIL_FROM: z.string().trim().default(DEFAULT_MAIL_FROM).refine((v) => /^([^<>\r\n]+<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)$/.test(v), 'MAIL_FROM must be "addr@domain" or "Name <addr@domain>"'),

  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('eu-central-1'),
  S3_BUCKET: z.string().default(''),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  BACKUP_PASSPHRASE: z.string().default(''),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(14),
  // Kopie instancji bez S3: katalog na wolumenie (AUD-217). Dawniej czytany z process.env z pominięciem configu, z cichym ./.backups w kontenerze.
  // W produkcji (bez fake'ów) wymagane S3_BUCKET albo BACKUP_LOCAL_DIR (production-config). Puste = brak (dev: ./.backups).
  BACKUP_LOCAL_DIR: optionalPath('BACKUP_LOCAL_DIR'),
  // Panel backupów hosta (skrypt na QNAP, poza procesem). Puste = wyłączone (HTTP 503 backup_not_configured, orchestrator nie wysyła alarmu).
  // Manifest jest tylko do odczytu. Katalog zleceń jest jedynym zapisem API (run-now.json / delete-<id>.json).
  BACKUP_MANIFEST_PATH: optionalPath('BACKUP_MANIFEST_PATH'),
  BACKUP_REQUESTS_DIR: optionalPath('BACKUP_REQUESTS_DIR'),
  // Jeden adres alarmu o backupie hosta. Puste = alarm wyłączony (warn w logu orchestratora, proces wstaje).
  BACKUP_ALERT_EMAIL: optionalAlertEmail('BACKUP_ALERT_EMAIL'),
  // Alarm operatora o masowej awarii pobierania z Nightscoutów (AUD-030): jeden adres; puste = BACKUP_ALERT_EMAIL, oba puste = bez maila
  // (log error i zadanie z błędem w heartbeat zostają). Awaria = w jednym ticku co najmniej GLUCOSE_OUTAGE_MIN_FAILED instancji z błędem
  // pobrania i co najmniej połowa odpytanych (jedna zepsuta instancja jej nie wyzwala). Ten sam adres dostaje dzienny mail o sprawach płatniczych
  // czekających na człowieka (PR-19: manual_review, nieudane webhooki, tworzenie usługi i zlecenia do dostawcy), z samymi liczbami.
  OPS_ALERT_EMAIL: optionalAlertEmail('OPS_ALERT_EMAIL'),
  GLUCOSE_OUTAGE_MIN_FAILED: z.coerce.number().int().min(2).max(1000).default(3),
  // Retencja danych technicznych w dniach (scheduler `retention`, services/retention.ts); 0 = nie kasuj.
  OUTBOX_RETENTION_DAYS: z.coerce.number().int().min(0).default(30),
  WEBHOOK_EVENTS_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  ALERT_LOG_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().min(0).default(365),
  // Konto z niepotwierdzonym adresem i bez osób znika po tylu dniach (AUD-001: krótsze okno na „pre-account hijacking”, adres wraca do puli); 0 = nie kasuj.
  UNVERIFIED_ACCOUNT_TTL_DAYS: z.coerce.number().int().min(0).default(7),
  // Ważność linku dla nauczycielki (Pakiet szkolny); po terminie 404 jak wyłączony, rodzic tworzy nowy.
  SCHOOL_LINK_TTL_DAYS: z.coerce.number().int().min(1).max(730).default(180),

  // Budżety (P4): żądania BEZ sesji per IP (RATE_LIMIT_MAX w RATE_LIMIT_WINDOW); z sesją per sesja: odczyty RATE_LIMIT_READ_MAX i zapisy
  // RATE_LIMIT_WRITE_MAX w oknie RATE_LIMIT_BUDGET_WINDOW; publiczne GET z cache (cennik, status, wersja) tylko globalnie per IP
  // RATE_LIMIT_PUBLIC_IP_MAX w tym oknie. Ostre trasy (logowanie, magic link, checkout, build AAPS): RATE_LIMIT_AUTH_MAX w RATE_LIMIT_STRICT_WINDOW.
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(120),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_WINDOW: z.string().default('1 minute'),
  RATE_LIMIT_STRICT_WINDOW: z.string().default('15 minutes'),
  RATE_LIMIT_READ_MAX: z.coerce.number().int().min(1).default(600),
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(1).default(60),
  RATE_LIMIT_PUBLIC_IP_MAX: z.coerce.number().int().min(1).default(1200),
  RATE_LIMIT_BUDGET_WINDOW: z.string().default('5 minutes'),
  // Limit per konto (znormalizowany e-mail z body), niezależny od IP: nieudane logowania (klient i admin, wspólny licznik) oraz prośby o magic link w oknie RATE_LIMIT_ACCOUNT_WINDOW.
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: z.coerce.number().int().min(1).default(5),
  RATE_LIMIT_ACCOUNT_WINDOW: z.string().default('15 minutes'),
  // Zaufane proxy dla X-Forwarded-For (patrz parseTrustProxy). Domyślnie false = XFF ignorowany (limit nie do obejścia fałszywym nagłówkiem).
  TRUST_PROXY: trustProxy,
  // Adres klienta z nagłówka zaufanej krawędzi (np. cf-connecting-ip za Traefikiem) – tylko od adresów z CLIENT_IP_HEADER_FROM; patrz parseClientIpHeader.
  CLIENT_IP_HEADER: z.string().optional(),
  CLIENT_IP_HEADER_FROM: z.string().optional(),
  // Poziom logów pino (API): fatal | error | warn | info | debug | trace | silent.
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // ---- Budowanie APK AAPS (funkcja „Aplikacja AAPS”, patrz docs/AAPS-BUILDER.md) ----
  // Flaga całej funkcji. false (domyślnie) = trasy /v1/me/aaps/* działają, ale tworzenie kluczy/zleceń zwraca 503 builder_unavailable.
  AAPS_BUILDER_ENABLED: bool.default(false),
  // fake = atrapa hosta w procesie (testy/staging bez budowania); spool = zlecenia w katalogu vault, wykonuje je proces hosta QNAP-a (queue-build.sh / sign-apk.sh).
  AAPS_RUNNER: z.enum(['fake', 'spool']).default('fake'),
  // Vault: apk/<account>/<build>/…, jobs/<build>.json|.status, work/<build>/. Docelowo katalog na dużym dysku QNAP-a (bez udostępniania SMB/NFS).
  APK_VAULT_DIR: z.string().default('./.vault'),
  // Katalog NA TMPFS HOSTA, w którym API na chwilę zapisuje odszyfrowany klucz (0600) tylko na czas podpisu. Puste = <vault>/keytmp (dozwolone tylko dla AAPS_RUNNER=fake).
  AAPS_KEY_DIR: z.string().default(''),
  // Okno budowania (czas ścienny w strefie, [start, end), przez północ dozwolone). `off` = całą dobę. Wartości początkowe; admin zmienia je w panelu (tabela aaps_settings).
  AAPS_BUILD_WINDOW: z.string().default('02:00-05:00'),
  AAPS_BUILD_WINDOW_TZ: z.string().default('Europe/Warsaw'),
  AAPS_BUILD_WINDOW_DAYS: z.string().default('1,2,3,4,5,6,7'),
  AAPS_REPO: z.string().regex(REPO_RE, 'AAPS_REPO must be owner/name (GitHub naming; no "..", no leading "-" or ".")').default('nightscout/AndroidAPS'),
  AAPS_MIN_VERSION: z.string().regex(/^\d+\.\d+\.\d+(\.\d+)?$/).default('3.4.2.0'),
  // Wersja (prefiks, np. 3.4) = obraz Dockera buildera. Domyślnie tylko linia 3.4. Puste = żaden obraz. Wersja spoza mapy nie wchodzi do kolejki (409).
  AAPS_BUILDER_IMAGES: z.string().default('3.4=glucohost-apk-builder:aaps-3.4'),
  AAPS_ALLOW_TEST_VERSIONS: bool.default(false),
  AAPS_VERSIONS_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  AAPS_REFRESH_MIN_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(5),
  AAPS_BUILDS_PER_DAY: z.coerce.number().int().min(1).max(100).default(3),
  AAPS_KEYS_MAX: z.coerce.number().int().min(1).max(100).default(5),
  // Publiczny adres API w linkach pobrania (QR otwiera się na telefonie). Puste = APP_URL (front i /v1 pod jedną domeną).
  AAPS_DOWNLOAD_BASE_URL: z.string().default('').refine((v) => v === '' || /^https?:\/\//i.test(v), 'AAPS_DOWNLOAD_BASE_URL must start with http:// or https://'),
  AAPS_FILES_MAX: z.coerce.number().int().min(1).max(100).default(5),
  AAPS_STORAGE_LIMIT_MB: z.coerce.number().int().min(10).max(100000).default(500),
  AAPS_FILE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  AAPS_MAX_APK_MB: z.coerce.number().int().min(10).max(2000).default(200),
  // Szacowany rozmiar kolejnego APK (rezerwacja miejsca przy tworzeniu zlecenia).
  AAPS_APK_ESTIMATE_MB: z.coerce.number().int().min(1).max(2000).default(100),
  AAPS_MIN_FREE_GB: z.coerce.number().min(0).max(10000).default(2),
  AAPS_BUILD_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(600).default(60),
  AAPS_PICKUP_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(600).default(15),
  AAPS_KEY_WAIT_MINUTES: z.coerce.number().int().min(1).max(600).default(10),
  AAPS_RETRY_MAX: z.coerce.number().int().min(0).max(50).default(6),
  AAPS_RETRY_BASE_MINUTES: z.coerce.number().int().min(1).max(600).default(5),
  AAPS_DEFAULT_BUILD_MINUTES: z.coerce.number().int().min(1).max(600).default(20),
  AAPS_DOWNLOAD_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
  // true = POST /keys/{id}/backup wymaga w body `password` (hasło klucza). Domyślnie false, bo obecny front wysyła to żądanie bez body.
  AAPS_BACKUP_REQUIRE_PASSWORD: bool.default(false),
  // Wariant `client` (sam klient AAPS) w kontrakcie UI; domyślnie wyłączony do decyzji produktowej (zlecenie z variant=client => 400 variant_not_allowed).
  AAPS_ALLOW_CLIENT_VARIANT: bool.default(false),
  // Numer wersji klucza głównego (ENCRYPTION_KEY) zapisywany przy kluczach podpisu; zwiększ po rotacji klucza (stare klucze wymagają ponownego opakowania).
  AAPS_KEY_RATE_MAX: z.coerce.number().int().min(1).max(1000).default(15), // generowanie/wgrywanie kluczy na konto w oknie 10 min (KDF jest kosztowny)
  AAPS_MASTER_KEY_VERSION: z.coerce.number().int().min(1).max(1000).default(1),
});

export interface PaymentMethodEntry { method: PaymentMethod; /** jawny tryb z PAYMENT_METHODS (`paypal:manual_renewal`) albo null = domyślny dla metody */ mode: BillingMode | null }

/** Parsuje PAYMENT_METHODS (+ PAYPAL_ENABLED). Wynik w kolejności kanonicznej (PAYMENT_METHODS z ports.ts). Błędna nazwa/tryb => wyjątek (start procesu się nie uda zamiast cichego ignorowania). */
export function parsePaymentMethods(list: string, paypalEnabled: boolean): PaymentMethodEntry[] {
  const found = new Map<PaymentMethod, BillingMode | null>();
  for (const raw of list.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [name, mode, ...rest] = raw.split(':');
    if (!(PAYMENT_METHODS as readonly string[]).includes(name!) || rest.length) throw new Error(`PAYMENT_METHODS: unknown method "${raw}" (allowed: ${PAYMENT_METHODS.join(', ')})`);
    if (mode !== undefined && mode !== 'recurring' && mode !== 'manual_renewal') throw new Error(`PAYMENT_METHODS: mode of "${name}" must be recurring or manual_renewal`);
    if (mode && (name === 'blik' || name === 'p24')) throw new Error(`PAYMENT_METHODS: mode of "${name}" is not configurable here (blik: BLIK_RECURRING_ENABLED; p24 is always manual_renewal)`);
    found.set(name as PaymentMethod, (mode as BillingMode | undefined) ?? null);
  }
  if (paypalEnabled && !found.has('paypal')) found.set('paypal', null);
  return PAYMENT_METHODS.filter((m) => found.has(m)).map((m) => ({ method: m, mode: found.get(m) ?? null }));
}

export type AppConfig = {
  env: string;
  /** APP_COMMIT: skrócony hash albo `unknown`. */
  commit: string;
  /** APP_BUILT_AT: ISO 8601 albo null, gdy zmienna pusta. */
  builtAt: string | null;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  baseDomain: string;
  /** INSTANCE_HOST_SUFFIX ('' albo np. '-gh'): host instancji = <sub><suffix>.<baseDomain> */
  instanceHostSuffix: string;
  /** LEGACY_HOST_DAYS: ile dni stary host zostaje obok nowego. */
  legacyHostDays: number;
  /** LEGACY_BASE_DOMAIN (pusty = nie ustawiono): poprzednia domena, gdy plik Traefika nie podaje starego Host. */
  legacyBaseDomain: string;
  /** LEGACY_INSTANCE_HOST_SUFFIX: sufiks starego hosta, para do legacyBaseDomain. */
  legacyHostSuffix: string;
  appUrl: string;
  /** BRAND: widoczna nazwa marki. */
  brand: string;
  /** ERROR_TYPE_BASE_URL z końcowym `/`. */
  errorTypeBaseUrl: string;
  /** Skrzynki z CONTACT_EMAIL_DOMAIN. */
  contacts: ContactAddresses;
  /** Reply-To maili systemowych (= contacts.support). */
  mailReplyTo: string;
  corsOrigin: string;
  sessionBearerEnabled: boolean;
  /** Atrybut Secure na cookie sesji/CSRF (domyślnie: env === 'production'; nadpisywane przez COOKIE_SECURE). */
  cookieSecure: boolean;
  allowFakesInProduction: boolean;
  hostId: string;
  /** wyświetlana nazwa węzła HOST_ID (null = pokazuj HOST_ID) */
  hostLabel: string | null;
  /** CGM_CHECK_FROM_API: API sprawdza logowanie u producenta synchronicznie (inaczej orchestrator w tle) */
  cgmCheckFromApi: boolean;
  hostLocation: string | null;
  /** Telegram: token (tylko orchestrator) i nazwa bota (link do połączenia); brak = kanał Telegram niedostępny */
  telegram: { token: string | null; bot: string | null };
  /** SMS przez Twilio: accountSid pusty = kanał niedostępny; senders = nadawca per region (`default` dla reszty); monthlyLimits per id planu */
  sms: { accountSid: string; authToken: string; senders: Record<string, string>; monthlyLimits: Record<string, number> };
  /** limity kanałów alarmów (AUD-006): testy z panelu na dobę na konto, maile alarmowe na dobę na adres */
  alertLimits: { testsPerDay: number; emailsPerAddressPerDay: number };
  /** Web Push (VAPID): klucz publiczny dla frontu, prywatny i nadawca tylko do wysyłki; komplet albo nic, brak (także po błędzie konfiguracji) = kanał push niedostępny */
  push: { publicKey: string | null; privateKey: string | null; subject: string | null };
  /** ścieżka klucza konta usługi Firebase (push do telefonów z aplikacją); null = wyłączone */
  fcmServiceAccountFile: string | null;
  /** publiczny adres API (webhooki, akcje z push); domyślnie appUrl */
  publicApiUrl: string;
  /** kanały opcjonalne z niepełną albo błędną konfiguracją w env: niedostępne, ale serwer startuje (nazwy zmiennych, nigdy wartości); panel: „Kanał X: niepełna konfiguracja serwera” */
  channelIssues: ChannelIssues;
  jwtSecret: string;
  encryptionKey: string;
  sessionTtlHours: number;
  magicLinkTtlMinutes: number;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  blikRecurringEnabled: boolean;
  paypalEnabled: boolean;
  paymentMethods: PaymentMethodEntry[];
  devFakes: boolean;
  devWorkerIntervalMs: number;
  magicLinkUrlTemplate: string;
  checkoutSuccessUrlTemplate: string;
  checkoutCancelUrlTemplate: string;
  capacity: { nodeMemoryMb: number; nodeReserveMb: number; instanceMemLimitMb: number; /** limit CPU na instancję (rdzenie); undefined/0 = brak */ instanceCpus?: number; /** twardy limit instancji (undefined = tylko budżet pamięci) */ maxInstances?: number };
  freePlanOnlyTestMode: boolean;
  /** MAX_INSTANCES_PER_ACCOUNT: Nightscout instances (subscriptions) one account may hold */
  maxInstancesPerAccount: number;
  instanceRuntime: 'docker' | 'fake';
  reservedSubdomainsExtra: string[];
  /** CUTOVER_EXCLUDE: subdomeny lub etykiety legacy, których domain:cutover nie rusza. */
  cutoverExclude: string[];
  traefik: { mode: 'labels' | 'file'; dynamicDir: string; entryPoint: string; tls: boolean; middlewares: string[] };
  /** Klucz Resend (sekret!). Nigdy nie loguj całego configu. */
  resendApiKey: string;
  mailFrom: string;
  graceDays: number;
  retentionDays: number;
  deletionWarningDays: number;
  gdprDeleteDelayHours: number;
  checkoutTtlHours: number;
  /** zamówienie, za które wpłata jest w drodze (SEPA), czeka na nią najwyżej tyle dni, potem wygasa jak porzucone */
  pendingPaymentMaxDays: number;
  /** ping zewnętrznego strażnika silnika alarmów (healthchecks.io) albo null */
  alertsHeartbeatUrl: string | null;
  /** progi zdrowia kolejki zadań (minuty): najstarszy webhook „received”, instancja w provisioning bez postępu */
  queueHealth: { webhookMaxAgeMin: number; provisioningMaxAgeMin: number };
  /** po tylu godzinach klucz Idempotency-Key jest usuwany przez scheduler (jak w Stripe: 24 h) */
  idempotencyTtlHours: number;
  /** klucz „w trakcie” starszy niż tyle sekund = porzucony (crash procesu); powtórka może go przejąć zamiast wiecznego 409 */
  idempotencyStaleSeconds: number;
  reminderDays: number[];
  nsImage: string;
  allowUnpinnedNsImage: boolean;
  allowTraefikLabels: boolean;
  allowHostIdChange: boolean;
  /** katalog kopii instancji bez S3 (null = nie ustawiono; dev używa ./.backups) */
  backupLocalDir: string | null;
  dockerNetwork: string;
  dockerHostUrl: string;
  mongoAdminUri: string;
  mongoInternalHost: string;
  /**
   * Limity czasu wywołań orchestratora (ms, AUD-112): Docker przez docker-guard (ogólny; stop, restart i remove czekają na zatrzymanie procesu),
   * bezczynność gniazda administracji Mongo i połączenia z S3 (nocny backup idzie strumieniem, więc limit dotyczy ciszy, nie całej wysyłki).
   */
  ioTimeouts: { dockerMs: number; dockerStopMs: number; mongoAdminSocketMs: number; s3SocketMs: number };
  /** GLUCOSE_SOURCE po walidacji (błędna wartość = poll) */
  glucoseSource: GlucoseSource;
  traefikCertResolver: string;
  s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
  backupPassphrase: string;
  backupRetentionDays: number;
  /** Panel backupów hosta. manifestPath i requestsDir null = funkcja wyłączona. alertEmail null = brak maila. */
  hostBackup: { manifestPath: string | null; requestsDir: string | null; alertEmail: string | null };
  /** Masowa awaria pobierania z Nightscoutów (AUD-030): adres operatora (OPS_ALERT_EMAIL, inaczej BACKUP_ALERT_EMAIL; null = bez maila) i próg instancji z błędem. */
  glucoseOutage: { alertEmail: string | null; minFailed: number };
  /** Adres operatora (OPS_ALERT_EMAIL, inaczej BACKUP_ALERT_EMAIL; null = bez maila): dzienny mail o sprawach płatniczych czekających na człowieka (PR-19). To ten sam adres co `glucoseOutage.alertEmail`. */
  opsAlertEmail: string | null;
  /** retencja w dniach (0 = bez kasowania): outbox sent/failed, przetworzone webhooki, historia alarmów, audyt */
  retention: { outboxDays: number; webhookEventsDays: number; alertLogDays: number; auditLogDays: number; unverifiedAccountDays: number };
  schoolLinkTtlDays: number;
  rateLimit: {
    /** żądania bez sesji per IP: max w window */
    max: number; window: string;
    /** ostre trasy per klucz budżetu: authMax w strictWindow */
    authMax: number; strictWindow: string;
    /** z sesją (klucz per sesja) w budgetWindow; publiczne GET z cache per IP w budgetWindow */
    readMax: number; writeMax: number; publicIpMax: number; budgetWindow: string;
    loginAccountMax: number; magicLinkAccountMax: number; accountWindow: string;
    /** pułap maili z magic linkiem na jeden adres e-mail, niezależny od IP i konta (decyzja właściciela 9.10.2026): stały, bez zmiennej środowiskowej */
    magicLinkEmailMax: number; magicLinkEmailWindow: string;
  };
  /** Zaufane proxy (X-Forwarded-For); domyślnie false. */
  trustProxy: TrustProxy;
  /** Adres klienta z nagłówka krawędzi (CLIENT_IP_HEADER od CLIENT_IP_HEADER_FROM); domyślnie null = wyłączone. */
  clientIpHeader: ClientIpHeaderConfig | null;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  aaps: AapsConfig;
};

/** Konfiguracja budowania APK AAPS (zob. docs/AAPS-BUILDER.md). `window` to wartość początkowa, żywe okno jest w bazie (aaps_settings). */
export interface AapsConfig {
  enabled: boolean;
  runner: 'fake' | 'spool';
  vaultDir: string;
  keyDir: string;
  window: BuildWindow;
  repo: string;
  minVersion: string;
  allowTestVersions: boolean;
  versionsTtlMs: number;
  refreshMinIntervalMs: number;
  buildsPerDay: number;
  keysMax: number;
  downloadBaseUrl: string;
  filesMax: number;
  storageLimitMb: number;
  fileDays: number;
  maxApkMb: number;
  apkEstimateMb: number;
  minFreeBytes: number;
  buildTimeoutMs: number;
  pickupTimeoutMs: number;
  keyWaitMs: number;
  retryMax: number;
  retryBaseMs: number;
  defaultBuildMs: number;
  downloadTtlMs: number;
  backupRequirePassword: boolean;
  allowClientVariant: boolean;
  masterKeyVersion: number;
  keyRateMax: number;
  /** Jawne mapowanie prefiks wersji → obraz buildera (`AAPS_BUILDER_IMAGES`). Kolejność nie ma znaczenia; wygrywa najdłuższy prefiks. */
  builderImages: AapsBuilderImage[];
}

/** Jedna pozycja `AAPS_BUILDER_IMAGES`: prefiks wersji (`3.4`, `3.4.2`, `4.0.0`) i referencja obrazu (`nazwa:tag`). */
export interface AapsBuilderImage { prefix: string; image: string }

const BUILDER_PREFIX_RE = /^\d+\.\d+(\.\d+){0,2}$/;
const BUILDER_IMAGE_RE = /^[a-z0-9]+(?:[._/-][a-z0-9]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?$/;

/** `3.4=glucohost-apk-builder:aaps-3.4,4.0=glucohost-apk-builder:aaps-4.0`. Pusty napis = pusta lista. Zły wpis zatrzymuje start procesu. */
export function parseBuilderImages(raw: string): AapsBuilderImage[] {
  const out: AapsBuilderImage[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.indexOf('=');
    const prefix = (eq > 0 ? item.slice(0, eq) : '').trim();
    const image = (eq > 0 ? item.slice(eq + 1) : '').trim();
    if (!BUILDER_PREFIX_RE.test(prefix) || !BUILDER_IMAGE_RE.test(image)) {
      throw new Error(`AAPS_BUILDER_IMAGES: expected version=image (e.g. 3.4=glucohost-apk-builder:aaps-3.4), got "${item.slice(0, 80)}"`);
    }
    if (seen.has(prefix)) throw new Error(`AAPS_BUILDER_IMAGES: duplicate version prefix ${prefix}`);
    seen.add(prefix);
    out.push({ prefix, image });
  }
  return out;
}

/** `a=1,b=2` → { a: '1', b: '2' } (puste wpisy pomijane; spacje wokół obcinane) */
export function parseKeyValues(raw: string, base: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const part of raw.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

/** kanał opcjonalny, którego konfiguracja w env bywa niepełna albo błędna (QA Q14) */
export type OptionalChannel = 'push' | 'sms';
/** `incomplete` = brakuje zmiennej z kompletu, `invalid` = wartość ma zły format; `variables` to NAZWY zmiennych (wartość mogłaby być sekretem) */
export interface ChannelIssue { problem: 'incomplete' | 'invalid'; variables: string[] }
export type ChannelIssues = Partial<Record<OptionalChannel, ChannelIssue>>;

/** zmienne env kanałów opcjonalnych po zod (puste = niepodane) */
export interface ChannelEnv {
  PUSH_VAPID_PUBLIC_KEY?: string | undefined; PUSH_VAPID_PRIVATE_KEY?: string | undefined; PUSH_VAPID_SUBJECT?: string | undefined;
  TWILIO_ACCOUNT_SID: string; TWILIO_AUTH_TOKEN: string; TWILIO_FROM: string; TWILIO_SENDERS: string; PUBLIC_API_URL: string;
}
const VAPID_FORMAT: Record<string, RegExp> = {
  PUSH_VAPID_PUBLIC_KEY: /^[A-Za-z0-9_-]{80,100}$/,
  PUSH_VAPID_PRIVATE_KEY: /^[A-Za-z0-9_-]{40,50}$/,
  PUSH_VAPID_SUBJECT: /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/,
};
const TWILIO_SID_FORMAT = /^AC[0-9a-fA-F]{32}$/;
const TWILIO_SENDER_FORMAT = /^(\+[1-9]\d{6,14}|[A-Za-z][A-Za-z0-9 ]{1,10})$/;

/**
 * Konfiguracja kanałów opcjonalnych (push, SMS) z env, FAIL-SAFE: niepełny albo błędny zestaw nie rzuca (wyjątek przy starcie zatrzymywałby API i orchestrator,
 * a z nimi alarmy na wszystkich kanałach), tylko wyłącza ten kanał i zwraca `issues` (nazwy zmiennych). Kanał bez żadnej zmiennej to zwykły „nieskonfigurowany”, bez błędu.
 *  - push: PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY i PUSH_VAPID_SUBJECT razem, każdy w swoim formacie;
 *  - SMS: TWILIO_ACCOUNT_SID (AC + 32 znaki hex), TWILIO_AUTH_TOKEN i co najmniej jeden nadawca (TWILIO_FROM / TWILIO_SENDERS; TWILIO_FROM w formacie E.164 albo nazwy
 *    alfanumerycznej); SMS zależy też od PUBLIC_API_URL (podpis webhooków Twilio liczy się z tego adresu), więc błędny adres go wyłącza.
 * `PUBLIC_API_URL` w złym formacie wraca do APP_URL (jak puste); dla push zostaje to bez skutku poza adresem przycisków w powiadomieniu.
 */
export function resolveChannels(e: ChannelEnv, appBase: string): {
  push: AppConfig['push']; sms: { accountSid: string; authToken: string; senders: Record<string, string> }; publicApiUrl: string; issues: ChannelIssues; apiUrlInvalid: boolean;
} {
  const issues: ChannelIssues = {};
  // push: komplet albo nic
  let push: AppConfig['push'] = { publicKey: null, privateKey: null, subject: null };
  const vapid = Object.fromEntries(Object.keys(VAPID_FORMAT).map((name) => [name, e[name as keyof ChannelEnv] ?? ''])) as Record<string, string>;
  if (Object.values(vapid).some(Boolean)) {
    const missing = Object.keys(vapid).filter((name) => !vapid[name]);
    const malformed = Object.keys(vapid).filter((name) => vapid[name] && !VAPID_FORMAT[name]!.test(vapid[name]!));
    if (missing.length || malformed.length) issues.push = { problem: missing.length ? 'incomplete' : 'invalid', variables: Object.keys(vapid).filter((name) => missing.includes(name) || malformed.includes(name)) };
    else push = { publicKey: vapid.PUSH_VAPID_PUBLIC_KEY!, privateKey: vapid.PUSH_VAPID_PRIVATE_KEY!, subject: vapid.PUSH_VAPID_SUBJECT! };
  }
  // PUBLIC_API_URL: tylko http(s); błędny wraca do APP_URL
  const rawApiUrl = e.PUBLIC_API_URL;
  const apiUrlInvalid = rawApiUrl !== '' && !/^https?:\/\/\S+$/i.test(rawApiUrl);
  const publicApiUrl = (apiUrlInvalid || !rawApiUrl ? appBase : rawApiUrl).replace(/\/+$/, '');
  // SMS: komplet Twilio
  let sms = { accountSid: '', authToken: '', senders: {} as Record<string, string> };
  const senders = parseKeyValues(e.TWILIO_SENDERS, e.TWILIO_FROM ? { default: e.TWILIO_FROM } : {});
  const twilioSet = !!(e.TWILIO_ACCOUNT_SID || e.TWILIO_AUTH_TOKEN || e.TWILIO_FROM || e.TWILIO_SENDERS);
  if (twilioSet) {
    const missing = [
      ...(e.TWILIO_ACCOUNT_SID ? [] : ['TWILIO_ACCOUNT_SID']), ...(e.TWILIO_AUTH_TOKEN ? [] : ['TWILIO_AUTH_TOKEN']),
      ...(Object.keys(senders).length ? [] : ['TWILIO_FROM']), // brak nadawcy: ani TWILIO_FROM, ani wpisu w TWILIO_SENDERS
    ];
    const malformed = [
      ...(e.TWILIO_ACCOUNT_SID && !TWILIO_SID_FORMAT.test(e.TWILIO_ACCOUNT_SID) ? ['TWILIO_ACCOUNT_SID'] : []),
      ...(e.TWILIO_FROM && !TWILIO_SENDER_FORMAT.test(e.TWILIO_FROM) ? ['TWILIO_FROM'] : []),
      ...(apiUrlInvalid ? ['PUBLIC_API_URL'] : []),
    ];
    if (missing.length || malformed.length) issues.sms = { problem: missing.length ? 'incomplete' : 'invalid', variables: [...new Set([...missing, ...malformed])] };
    else sms = { accountSid: e.TWILIO_ACCOUNT_SID, authToken: e.TWILIO_AUTH_TOKEN, senders };
  }
  return { push, sms, publicApiUrl, issues, apiUrlInvalid };
}

export type GlucoseSource = 'poll' | 'changestream';

/** GLUCOSE_SOURCE: puste = poll; poll | changestream (bez względu na wielkość liter); inna wartość = poll z `rejected` (ostrzeżenie w logu, start trwa) */
export function resolveGlucoseSource(raw: string | undefined): { source: GlucoseSource; rejected?: string } {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '' || v === 'poll') return { source: 'poll' };
  if (v === 'changestream') return { source: 'changestream' };
  return { source: 'poll', rejected: (raw ?? '').trim().slice(0, 40) };
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  warn?: (obj: unknown, msg?: string) => void,
  error?: (obj: unknown, msg?: string) => void,
): AppConfig {
  const retention = readRetentionDays(env.RETENTION_DAYS);
  const normalized = retention.warning ? { ...env, RETENTION_DAYS: String(retention.days) } : env;
  if (retention.warning) {
    (warn ?? createConsoleLogger().warn)(
      { field: 'RETENTION_DAYS', fallback: retention.days, rejected: retention.rejected },
      retention.warning,
    );
  }
  const e = schema.parse(normalized);
  const appBase = e.APP_URL.replace(/\/+$/, '');
  const channels = resolveChannels(e, appBase);
  // niepełna albo błędna konfiguracja kanału opcjonalnego: błąd w logu (SAME NAZWY zmiennych), start trwa, kanał jest niedostępny
  for (const [channel, issue] of Object.entries(channels.issues)) {
    (error ?? createConsoleLogger().error)({ channel, problem: issue.problem, variables: issue.variables }, `optional channel ${channel} is disabled: incomplete or invalid server configuration (the server keeps running)`);
  }
  const glucoseSource = resolveGlucoseSource(e.GLUCOSE_SOURCE);
  if (glucoseSource.rejected !== undefined) {
    (warn ?? createConsoleLogger().warn)(
      { field: 'GLUCOSE_SOURCE', rejected: glucoseSource.rejected, fallback: 'poll', allowed: ['poll', 'changestream'] },
      'GLUCOSE_SOURCE ignored: unknown value, the orchestrator polls Nightscout (poll)',
    );
  }
  if (channels.apiUrlInvalid && !channels.issues.sms) {
    (error ?? createConsoleLogger().error)({ variables: ['PUBLIC_API_URL'], problem: 'invalid', fallback: 'APP_URL' }, 'PUBLIC_API_URL ignored: it must start with http:// or https:// (APP_URL is used)');
  }
  const contacts = contactAddresses(e.CONTACT_EMAIL_DOMAIN);
  const timeout = (name: string, def: number, range: [number, number]) => readTimeoutMs(env[name], name, def, range, (o, m) => (warn ?? createConsoleLogger().warn)(o, m));
  const dockerMs = timeout('DOCKER_TIMEOUT_MS', 30_000, [1000, 600_000]);
  const maxInstancesPerAccount = e.MAX_INSTANCES_PER_ACCOUNT ?? (e.FREE_PLAN_ONLY_TEST_MODE ? 3 : 5);
  const maxInstances = e.MAX_INSTANCES ?? (e.FREE_PLAN_ONLY_TEST_MODE ? 3 : undefined);
  return {
    env: e.NODE_ENV,
    commit: e.APP_COMMIT,
    builtAt: e.APP_BUILT_AT,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    baseDomain: e.BASE_DOMAIN,
    instanceHostSuffix: e.INSTANCE_HOST_SUFFIX,
    legacyHostDays: e.LEGACY_HOST_DAYS,
    legacyBaseDomain: e.LEGACY_BASE_DOMAIN,
    legacyHostSuffix: e.LEGACY_INSTANCE_HOST_SUFFIX,
    appUrl: e.APP_URL,
    brand: e.BRAND,
    errorTypeBaseUrl: e.ERROR_TYPE_BASE_URL.endsWith('/') ? e.ERROR_TYPE_BASE_URL : `${e.ERROR_TYPE_BASE_URL}/`,
    contacts,
    mailReplyTo: contacts.support,
    corsOrigin: e.CORS_ORIGIN,
    sessionBearerEnabled: e.SESSION_BEARER_ENABLED,
    cookieSecure: e.COOKIE_SECURE ?? e.NODE_ENV === 'production',
    allowFakesInProduction: e.ALLOW_FAKES_IN_PRODUCTION,
    hostId: e.HOST_ID,
    hostLabel: e.HOST_LABEL || null,
    cgmCheckFromApi: e.CGM_CHECK_FROM_API,
    hostLocation: e.HOST_LOCATION || null,
    telegram: { token: e.TELEGRAM_BOT_TOKEN || null, bot: e.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') || null },
    sms: {
      ...channels.sms,
      monthlyLimits: Object.fromEntries(Object.entries(parseKeyValues(e.SMS_MONTHLY_LIMITS)).map(([k, v]) => [k, Math.max(0, Number(v) || 0)])),
    },
    alertLimits: { testsPerDay: e.ALERT_TEST_DAILY_LIMIT, emailsPerAddressPerDay: e.ALERT_EMAIL_DAILY_LIMIT },
    push: channels.push,
    fcmServiceAccountFile: e.FCM_SERVICE_ACCOUNT_FILE || null,
    publicApiUrl: channels.publicApiUrl,
    channelIssues: channels.issues,
    jwtSecret: e.JWT_SECRET,
    encryptionKey: e.ENCRYPTION_KEY,
    sessionTtlHours: e.SESSION_TTL_HOURS,
    magicLinkTtlMinutes: e.MAGIC_LINK_TTL_MINUTES,
    stripeSecretKey: e.STRIPE_SECRET_KEY,
    stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET,
    blikRecurringEnabled: e.BLIK_RECURRING_ENABLED,
    paypalEnabled: e.PAYPAL_ENABLED,
    paymentMethods: parsePaymentMethods(e.PAYMENT_METHODS, e.PAYPAL_ENABLED),
    devFakes: e.DEV_FAKES,
    devWorkerIntervalMs: e.DEV_WORKER_INTERVAL_MS,
    magicLinkUrlTemplate: e.MAGIC_LINK_URL_TEMPLATE || `${appBase}/#/auth/verify?token={token}`,
    checkoutSuccessUrlTemplate: e.CHECKOUT_SUCCESS_URL_TEMPLATE || `${appBase}/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}`,
    checkoutCancelUrlTemplate: e.CHECKOUT_CANCEL_URL_TEMPLATE || `${appBase}/payment/return?ctx={ctx}&canceled=1`,
    capacity: {
      nodeMemoryMb: e.NODE_MEMORY_MB,
      nodeReserveMb: e.NODE_RESERVE_MB,
      instanceMemLimitMb: e.INSTANCE_MEM_LIMIT_MB,
      ...(maxInstances !== undefined ? { maxInstances } : {}),
      ...(e.INSTANCE_CPUS ? { instanceCpus: e.INSTANCE_CPUS } : {}),
    },
    freePlanOnlyTestMode: e.FREE_PLAN_ONLY_TEST_MODE,
    maxInstancesPerAccount,
    instanceRuntime: e.INSTANCE_RUNTIME,
    reservedSubdomainsExtra: e.RESERVED_SUBDOMAINS_EXTRA.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    cutoverExclude: e.CUTOVER_EXCLUDE.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    traefik: {
      mode: e.TRAEFIK_MODE, dynamicDir: e.TRAEFIK_DYNAMIC_DIR, entryPoint: e.TRAEFIK_ENTRYPOINT, tls: e.TRAEFIK_TLS,
      middlewares: e.TRAEFIK_ROUTER_MIDDLEWARES.split(',').map((x) => x.trim()).filter(Boolean),
    },
    resendApiKey: e.RESEND_API_KEY,
    mailFrom: e.MAIL_FROM,
    graceDays: e.GRACE_DAYS,
    retentionDays: e.RETENTION_DAYS,
    deletionWarningDays: e.DELETION_WARNING_DAYS,
    gdprDeleteDelayHours: e.GDPR_DELETE_DELAY_HOURS,
    checkoutTtlHours: e.CHECKOUT_TTL_HOURS,
    pendingPaymentMaxDays: e.PENDING_PAYMENT_MAX_DAYS,
    alertsHeartbeatUrl: e.ALERTS_HEARTBEAT_URL || null,
    queueHealth: { webhookMaxAgeMin: e.QUEUE_WEBHOOK_MAX_AGE_MINUTES, provisioningMaxAgeMin: e.QUEUE_PROVISIONING_MAX_AGE_MINUTES },
    idempotencyTtlHours: e.IDEMPOTENCY_TTL_HOURS,
    idempotencyStaleSeconds: e.IDEMPOTENCY_STALE_SECONDS,
    reminderDays: e.REMINDER_DAYS.split(',').map((x) => Number(x.trim())).filter((n) => n > 0).sort((a, b) => b - a),
    nsImage: e.NS_IMAGE,
    allowUnpinnedNsImage: e.ALLOW_UNPINNED_NS_IMAGE,
    allowTraefikLabels: e.ALLOW_TRAEFIK_LABELS,
    allowHostIdChange: e.ALLOW_HOST_ID_CHANGE,
    backupLocalDir: e.BACKUP_LOCAL_DIR ?? null,
    dockerNetwork: e.DOCKER_NETWORK,
    dockerHostUrl: e.DOCKER_HOST_URL,
    mongoAdminUri: e.MONGO_ADMIN_URI,
    mongoInternalHost: e.MONGO_INTERNAL_HOST,
    ioTimeouts: {
      dockerMs,
      dockerStopMs: Math.max(dockerMs, timeout('DOCKER_STOP_TIMEOUT_MS', 90_000, [1000, 900_000])),
      mongoAdminSocketMs: timeout('MONGO_ADMIN_SOCKET_TIMEOUT_MS', 60_000, [1000, 600_000]),
      s3SocketMs: timeout('S3_SOCKET_TIMEOUT_MS', 60_000, [1000, 600_000]),
    },
    glucoseSource: glucoseSource.source,
    traefikCertResolver: e.TRAEFIK_CERT_RESOLVER,
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKeyId: e.S3_ACCESS_KEY_ID,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY,
    },
    backupPassphrase: e.BACKUP_PASSPHRASE,
    backupRetentionDays: e.BACKUP_RETENTION_DAYS,
    hostBackup: {
      manifestPath: e.BACKUP_MANIFEST_PATH ?? null,
      requestsDir: e.BACKUP_REQUESTS_DIR ?? null,
      alertEmail: e.BACKUP_ALERT_EMAIL ?? null,
    },
    glucoseOutage: { alertEmail: e.OPS_ALERT_EMAIL ?? e.BACKUP_ALERT_EMAIL ?? null, minFailed: e.GLUCOSE_OUTAGE_MIN_FAILED },
    opsAlertEmail: e.OPS_ALERT_EMAIL ?? e.BACKUP_ALERT_EMAIL ?? null,
    retention: {
      outboxDays: e.OUTBOX_RETENTION_DAYS, webhookEventsDays: e.WEBHOOK_EVENTS_RETENTION_DAYS,
      alertLogDays: e.ALERT_LOG_RETENTION_DAYS, auditLogDays: e.AUDIT_LOG_RETENTION_DAYS, unverifiedAccountDays: e.UNVERIFIED_ACCOUNT_TTL_DAYS,
    },
    schoolLinkTtlDays: e.SCHOOL_LINK_TTL_DAYS,
    rateLimit: {
      max: e.RATE_LIMIT_MAX, authMax: e.RATE_LIMIT_AUTH_MAX, window: e.RATE_LIMIT_WINDOW, strictWindow: e.RATE_LIMIT_STRICT_WINDOW,
      readMax: e.RATE_LIMIT_READ_MAX, writeMax: e.RATE_LIMIT_WRITE_MAX, publicIpMax: e.RATE_LIMIT_PUBLIC_IP_MAX, budgetWindow: e.RATE_LIMIT_BUDGET_WINDOW,
      loginAccountMax: e.RATE_LIMIT_LOGIN_ACCOUNT_MAX, magicLinkAccountMax: e.RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX, accountWindow: e.RATE_LIMIT_ACCOUNT_WINDOW,
      magicLinkEmailMax: 20, magicLinkEmailWindow: '1 hour',
    },
    trustProxy: e.TRUST_PROXY,
    clientIpHeader: parseClientIpHeader(e.CLIENT_IP_HEADER, e.CLIENT_IP_HEADER_FROM),
    logLevel: e.LOG_LEVEL,
    aaps: {
      enabled: e.AAPS_BUILDER_ENABLED,
      runner: e.AAPS_RUNNER,
      vaultDir: e.APK_VAULT_DIR,
      keyDir: e.AAPS_KEY_DIR,
      window: parseWindowEnv(e.AAPS_BUILD_WINDOW, e.AAPS_BUILD_WINDOW_TZ, e.AAPS_BUILD_WINDOW_DAYS),
      repo: e.AAPS_REPO,
      minVersion: e.AAPS_MIN_VERSION,
      allowTestVersions: e.AAPS_ALLOW_TEST_VERSIONS,
      versionsTtlMs: e.AAPS_VERSIONS_TTL_MINUTES * 60_000,
      refreshMinIntervalMs: e.AAPS_REFRESH_MIN_INTERVAL_MINUTES * 60_000,
      buildsPerDay: e.AAPS_BUILDS_PER_DAY,
      keysMax: e.AAPS_KEYS_MAX,
      downloadBaseUrl: (e.AAPS_DOWNLOAD_BASE_URL || appBase).replace(/\/+$/, ''),
      filesMax: e.AAPS_FILES_MAX,
      storageLimitMb: e.AAPS_STORAGE_LIMIT_MB,
      fileDays: e.AAPS_FILE_DAYS,
      maxApkMb: e.AAPS_MAX_APK_MB,
      apkEstimateMb: e.AAPS_APK_ESTIMATE_MB,
      minFreeBytes: Math.round(e.AAPS_MIN_FREE_GB * 1024 ** 3),
      buildTimeoutMs: e.AAPS_BUILD_TIMEOUT_MINUTES * 60_000,
      pickupTimeoutMs: e.AAPS_PICKUP_TIMEOUT_MINUTES * 60_000,
      keyWaitMs: e.AAPS_KEY_WAIT_MINUTES * 60_000,
      retryMax: e.AAPS_RETRY_MAX,
      retryBaseMs: e.AAPS_RETRY_BASE_MINUTES * 60_000,
      defaultBuildMs: e.AAPS_DEFAULT_BUILD_MINUTES * 60_000,
      downloadTtlMs: e.AAPS_DOWNLOAD_TTL_MINUTES * 60_000,
      backupRequirePassword: e.AAPS_BACKUP_REQUIRE_PASSWORD,
      allowClientVariant: e.AAPS_ALLOW_CLIENT_VARIANT,
      keyRateMax: e.AAPS_KEY_RATE_MAX,
      masterKeyVersion: e.AAPS_MASTER_KEY_VERSION,
      builderImages: parseBuilderImages(e.AAPS_BUILDER_IMAGES),
    },
  };
}
