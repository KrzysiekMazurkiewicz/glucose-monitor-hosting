import { PAYMENT_METHODS } from '../ports.js';
import { z } from 'zod';
import { normalizeCountry } from '../domain/country.js';
import { LANGUAGE_REGIONS, isLanguageCode } from '../i18n/languages.js';
import { isSupportedLocaleTag } from '../i18n/locale.js';
import { isValidZone } from '../i18n/zone.js';
import { instanceSettingsSchema } from '../services/ns-settings.js';

export const email = z.string().trim().toLowerCase().email().max(254);
export const password = z.string().min(10).max(200);
/**
 * A language tag of the registry (src/i18n/catalog/languages.json): a language with no region (`pl`) or with one of the regions it is offered with
 * (`en-US`; `en-PL` is not one). Case and `_` are tolerated. The sign-up and the waiting list read it as optional: without it the language comes from
 * `Accept-Language`, then from the country, then it is English (registrationLocale).
 */
export const localeTag = z.string().max(35).refine(isSupportedLocaleTag, 'not a supported language tag: a language of the registry, with no region or one of its regions');
const tz = z.string().max(64).default('UTC').refine(isValidZone, 'invalid IANA timezone');

/**
 * Kraj zadeklarowany przez użytkownika (ISO 3166-1 alfa-2). `UK` jest czytane jako `GB`; wszystko, co nie jest krajem (`XX`, `T1`, `ZZ`, `EU`, ...),
 * to 422 `validation_error` na polu. Wynik parsowania to znormalizowany kod wielkimi literami.
 */
export const countryCode = z.string().max(8)
  .refine((v) => normalizeCountry(v) !== null, 'not an ISO 3166-1 alpha-2 country code')
  .transform((v) => normalizeCountry(v) as string);
/** PUT /v1/me/country i PUT /v1/admin/clients/{subscriptionId}/country */
export const countryBody = z.object({ country: countryCode }).strict();

/**
 * PUT /v1/me/locale. `localePrefs` replaces the language, the region and the three overrides as a whole: what is missing or null is "what the region
 * does". `region` is optional (the default region of the language) and must be one the language is offered with. `timeZone` is the zone of the
 * account and is left alone when it is not sent. `followers` answers the 409 `recipients_follow_account`: keep their language, or change it with
 * the account's.
 */
export const localeBody = z.object({
  localePrefs: z.object({
    language: z.string().refine(isLanguageCode, 'not a language of the registry'),
    region: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'a region is two letters (ISO 3166-1 alpha-2)').optional(),
    hourCycle: z.enum(['h12', 'h23']).nullable().optional(),
    decimal: z.enum(['point', 'comma']).nullable().optional(),
    weekStart: z.union([z.literal(1), z.literal(6), z.literal(7)]).nullable().optional(),
  }).strict().superRefine((p, ctx) => {
    if (p.region && isLanguageCode(p.language) && !LANGUAGE_REGIONS[p.language]?.includes(p.region)) {
      ctx.addIssue({ code: 'custom', path: ['region'], message: `${p.language} is not offered with the region ${p.region}` });
    }
  }),
  timeZone: z.string().max(64).refine(isValidZone, 'invalid IANA timezone').optional(),
  followers: z.enum(['keep', 'follow']).optional(),
}).strict();

export const signupBody = z.object({
  email, password: password.optional(), locale: localeTag.optional(), timezone: tz, country: countryCode.optional(),
  consents: z.object({ terms: z.literal(true), privacy: z.literal(true), healthData: z.literal(true), termsVersion: z.string().max(32).default('beta-1') }),
}).strict();

export const loginBody = z.object({ email, password: z.string().min(1).max(200) }).strict();
/** telefon z aplikacją mobilną (plan-mobile.md, B3a): losowy identyfikator instalacji aplikacji, platforma, identyfikator aplikacji (pakiet / bundle) */
export const appDeviceInput = z.object({
  installId: z.string().uuid(),
  platform: z.enum(['android', 'ios']),
  appId: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/).max(100),
  appVersion: z.string().trim().min(1).max(32).optional(),
  osVersion: z.string().trim().min(1).max(32).optional(),
  label: z.string().trim().min(1).max(80).optional(),
  locale: z.string().trim().min(2).max(35).optional(),
}).strict();
export const appLoginBody = z.object({ email, password: z.string().min(1).max(200), device: appDeviceInput }).strict();
export const appRefreshBody = z.object({ refreshToken: z.string().min(1).max(200) }).strict();
/** telefon opiekuna (plan-mobile.md B8): kod od właściciela tak, jak go wpisano (kreski i spacje dozwolone; zły format = 404 jak zły kod) */
const pairCode = z.string().trim().min(1).max(32);
export const appPairCheckBody = z.object({ code: pairCode }).strict();
export const appPairBody = z.object({ code: pairCode, device: appDeviceInput }).strict();
export const appDevicePatch = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  appVersion: z.string().trim().min(1).max(32).optional(),
  osVersion: z.string().trim().min(1).max(32).optional(),
  locale: z.string().trim().min(2).max(35).optional(),
  pushToken: z.string().min(1).max(4096).nullable().optional(),
  alarmsEnabled: z.boolean().optional(),
}).strict();
/** POST /v1/app/alerts/{id}/act – akcja z ekranu alarmu w aplikacji */
export const appAlertAct = z.object({ action: z.enum(['ack', 'snooze', 'undo', 'mute']) }).strict();
export const adminLoginBody = z.object({ email, password: z.string().min(1).max(200), totp: z.string().regex(/^\d{6}$/) }).strict();
export const magicLinkBody = z.object({ email }).strict();
export const magicVerifyBody = z.object({ token: z.string().min(1).max(200) }).strict(); // krótki/uszkodzony token => 401 invalid_token (nie 422)
// kod z maila „potwierdź adres” (6 cyfr; spacje i myślniki przy przepisywaniu są dozwolone) – zły kształt => 422 verification_code_invalid
export const verifyCodeBody = z.object({ code: z.string().min(1).max(20) }).strict();
// PUT /v1/me/password: nowe hasło jak przy rejestracji; obecne – albo świeże logowanie linkiem z maila (AUD-001)
export const passwordChangeBody = z.object({ currentPassword: z.string().min(1).max(200).optional(), newPassword: password }).strict();

export const checkoutBody = z.object({
  planId: z.string().min(1).max(64),
  interval: z.enum(['month', 'year']).optional(),
  currency: z.enum(['EUR', 'PLN', 'USD']).optional(),
  subdomain: z.string().min(1).max(63),
  apiSecret: z.string().min(12).max(64).regex(/^[\x21-\x7e]+$/, 'printable ASCII without spaces'),
  settings: z.object({ units: z.enum(['mg/dl', 'mmol']).default('mg/dl'), timezone: tz.optional(), language: z.enum(['en', 'pl', 'de']).optional() }).strict().default({ units: 'mg/dl' }),
  // enum = wszystkie znane metody (PAYMENT_METHODS z ports.ts); metoda niewłączona w configu jest odrzucana w serwisie kodem 422 `method_not_available`
  method: z.enum(PAYMENT_METHODS).default('card'),
  instanceSettings: instanceSettingsSchema.optional(),
  /** kod promocyjny (rabat od pierwszej płatności); zły → 422 promo_invalid */
  promoCode: z.string().trim().min(1).max(40).optional(),
  /** kraj konta bez kraju (stare konta, rejestracja bez kraju); konto, które już ma kraj, ten zapis ignoruje */
  country: countryCode.optional(),
}).strict(); // semantyka instanceSettings (zakresy per jednostka, kolejności) => assertValidInstanceSettings w serwisie: 422 invalid_instance_settings

export const renewBody = z.object({ method: z.enum(PAYMENT_METHODS).default('blik'), promoCode: z.string().trim().min(1).max(40).optional() }).strict();
/** POST /v1/me/upgrade – okres próbny → płatny plan tej samej instancji */
export const upgradeBody = z.object({
  planId: z.string().min(1).max(64),
  interval: z.enum(['month', 'year']).optional(),
  currency: z.enum(['EUR', 'PLN', 'USD']).optional(),
  method: z.enum(PAYMENT_METHODS).default('card'),
  promoCode: z.string().trim().min(1).max(40).optional(),
}).strict();
export const waitlistBody = z.object({ email, planId: z.string().max(64).optional(), locale: localeTag.optional(), consent: z.literal(true), country: countryCode.optional() }).strict();
export const deleteMeBody = z.object({ confirm: z.literal('DELETE') }).strict();
/** POST /v1/me/instance/remove – która jedna osoba (subskrypcja) schodzi ze stanu; brak albo nie-UUID => 422 */
export const removeInstanceQuery = z.object({ subscriptionId: z.string().uuid() });
/** ?currency=EUR – kod ISO 4217 wielkimi literami; inny zapis => 422 validation_error */
export const paymentMethodsQuery = z.object({ currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, uppercase').optional() });
/** ?currency= nadpisuje podpowiedź waluty (EUR, PLN, USD). Nagłówek CF-IPCountry nie jest zapisywany: kraj konta zapisuje się tylko z deklaracji użytkownika (`countryCode`). */
export const plansQuery = z.object({ currency: z.enum(['EUR', 'PLN', 'USD']).optional() });
export const subdomainParam = z.object({ name: z.string().min(1).max(100) });
const pageBase = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) };
/** Lista instancji: `status` jest przyjmowany i pomijany (jak dotąd). */
export const pageQuery = z.object({ ...pageBase, status: z.string().max(40).optional() });
/**
 * GET /v1/admin/accounts: `limit` i `offset` liczą KONTA (nie wiersze: osoba to subskrypcja, więc wierszy bywa więcej niż kont), `q` to fragment e-maila albo subdomeny
 * (znaki % _ \ są szukane dosłownie), `status` to klucz filtra (ACCOUNT_STATUS_KEYS w services/admin.ts) albo wewnętrzny status subskrypcji (openapi: string, bez enuma,
 * nieznany daje pustą listę), `region` to region danych osoby, `subscriptionId` zawęża do wiersza jednej osoby. Puste `q` i `region` to brak filtra.
 */
export const adminAccountsQuery = z.object({
  ...pageBase,
  status: z.string().max(40).optional(),
  q: z.string().trim().max(200).optional(),
  region: z.string().trim().max(64).optional(),
  subscriptionId: z.string().uuid().optional(),
});
/** Statusy `webhook_events.status` (CHECK w migracji 001) = enum `status` w openapi dla GET /v1/admin/webhooks; nieznany => 422 validation_error. */
export const WEBHOOK_STATUSES = ['received', 'processed', 'ignored', 'skipped_stale', 'manual_review', 'failed', 'rejected'] as const;
export const webhookListQuery = z.object({ ...pageBase, status: z.enum(WEBHOOK_STATUSES).optional() });
/** Powód rozstrzygnięcia zdarzenia (audyt): po przycięciu 3–500 znaków, same spacje to 422 */
export const resolveBody = z.object({ resolution: z.enum(['approve', 'reject']), reason: z.string().trim().min(3).max(500) }).strict();
export const adminGrantBody = z.object({
  subscriptionId: z.string().uuid(),
  plan: z.enum(['hosting', 'plus']),
  instanceIds: z.array(z.string().uuid()).nullable(),
  months: z.union([z.literal(1), z.literal(3), z.literal(12), z.null()]),
  reason: z.enum(['tester', 'foundation', 'family', 'compensation', 'other']),
  note: z.string().max(2000).optional(),
  notify: z.boolean(),
}).strict();
export const adminGrantExtendBody = z.object({ months: z.number().int().min(1).max(36) }).strict();
/** total: miejsca w becie (zakres techniczny sprawdza serwis: 0..1000, tu tylko ochrona przed absurdem); version: opcjonalna kontrola współbieżnej edycji. */
export const adminSeatsBody = z.object({ total: z.number().int().min(0).max(10000), version: z.number().int().min(0).optional() }).strict();
export const adminNoteBody = z.object({ note: z.string().max(2000) }).strict();
export const adminDeleteAccountBody = z.object({ confirmEmail: z.string().trim().min(3).max(320) }).strict();
/** Powód ręcznego zawieszenia i wznowienia (do audytu): po przycięciu 3–500 znaków. Brak ciała, pusty powód albo obce pole = 422 validation_error. */
export const adminSubActionBody = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const adminLogsQuery = z.object({ who: z.enum(['all', 'admin', 'customer', 'system', 'billing']).default('all') });

/** ?subscriptionId= – wybór jednej z instancji konta (wiele instancji na konto); brak = najnowsza. Zawsze zawężane do konta z sesji. */
export const subscriptionQuery = z.object({ subscriptionId: z.string().uuid().optional() }).passthrough();
