/**
 * Ekrany planu na serwerze (AUD-025, AUD-027): JEDNA tabela trasa klienta → ekran planu (`screen_<klucz>`). Menu i ScreenGate ukrywają ekran tylko
 * w interfejsie, więc preHandler zakresu klienta (`app.ts`, po `requireUser`) woła `assertScreenEntitled` dla osoby, której dotyczy żądanie.
 * Wzór: bramka regionu AAPS (`routes/aaps.ts`). `test/integration/screen-gate.test.ts` przechodzi po tablicy tras i wymaga wpisu dla każdej trasy
 * `/v1/me*` i `POST /v1/checkout`, więc nowa trasa nie ominie decyzji.
 *
 * Wpis to jedno z trojga:
 *  - `{ screens, person, allow? }` – bramka tutaj. Wystarczy jeden z `screens` (trasa wspólna kilku ekranom, np. wpis Dziennika dodawany też z Dziś
 *    i Terapii); 403 `screen_not_entitled` niesie klucz pierwszego. Osoba pochodzi z tego samego pola, którego używa trasa:
 *      `query`   – `?subscriptionId=`, a bez niego osoba domyślna trasy (najnowsza żywa, `findLiveSub`, jak w handlerze);
 *      `account` – trasa konta albo lista wszystkich osób: wystarczy jedna osoba konta z ekranem (konto bez osób nie ma czego blokować);
 *      `{ param: 'id', owner }` – osoba zasobu z `:id`.
 *    Osoba albo zasób spoza konta i nie-UUID: bramka milczy, a trasa odpowiada jak dotąd (404 / 422), więc odpowiedź nic nie mówi o innych kontach.
 *    `allow` – treść, która tylko coś wyłącza (alarm, ciszę nocną, dyżury, przypomnienie) albo zmienia reguły bezpłatne, przechodzi bez ekranu.
 *  - `{ service, screens? }` – ekran sprawdza serwis (ICE, leki i pomiary, tryby; odczyt Dziennika bez ekranu to same własne wpisy); AAPS ma klucz
 *    `aaps_build`, nie ekran.
 *  - `{ open }` – plan tej trasy nie blokuje, z powodem. Zasada (decyzja koordynatora 8.10.2026): funkcja planu blokuje tworzenie i używanie płatnej
 *    funkcji, ale nigdy wyłączenia i usunięcia alarmów, kanałów i odbiorców, odwołania linku, pobrania własnych danych (CSV), usunięcia danych i konta
 *    (RODO), płatności, subskrypcji i ustawień konta: rodzina po obniżeniu planu ma móc wyłączyć alarmy i zabrać dane. Decyzje właściciela 9.10.2026:
 *    usunięcie pojedynczego wpisu (Dziennik, pytania do lekarza, Leki) i odczyt własnych wpisów tylko do odczytu też zawsze; Źródła danych poza planem.
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { RULE_DEFS } from '../services/alerts.js';
import { findLiveSub } from '../services/customer.js';
import { liveSubscriptionSql } from '../services/live-subscriptions.js';
import { assertScreenEntitled, hasEntitlement } from '../services/plans.js';
import { principalOf } from './app.js';

/** ekrany menu konta jako funkcje planu (migracja 030; Start, Osoby i Plan i faktury nie mają klucza, AAPS ma `aaps_build`) */
export const SCREENS = [
  'today', 'journal', 'reports', 'meals', 'alerts', 'shifts', 'share', 'school', 'ice', 'therapy', 'meds', 'modes', 'sources', 'gear', 'integrations',
] as const;
export type Screen = (typeof SCREENS)[number];
type Screens = readonly [Screen, ...Screen[]];

/** osoba (subskrypcja) zasobu z `:id`, tylko w obrębie konta z sesji */
const OWNER_SQL = {
  journal_entries: 'SELECT subscription_id FROM journal_entries WHERE id=$1 AND account_id=$2',
  visit_questions: 'SELECT subscription_id FROM visit_questions WHERE id=$1 AND account_id=$2',
  share_links: 'SELECT i.subscription_id FROM share_links l JOIN instances i ON i.id = l.instance_id WHERE l.id=$1 AND l.account_id=$2',
} as const;
export type Owner = keyof typeof OWNER_SQL;

export type ScreenRoute =
  | { screens: Screens; person: 'query' | 'account' | { param: 'id'; owner: Owner }; allow?: (body: unknown) => boolean }
  | { service: string; screens?: Screens }
  | { open: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FREE_RULES: ReadonlySet<string> = new Set(Object.entries(RULE_DEFS).filter(([, d]) => d.free).map(([rule]) => rule));
const freeRule = (rule: unknown) => typeof rule === 'string' && FREE_RULES.has(rule);

/**
 * PUT /v1/me/alerts bez ekranu Powiadomień: każda reguła z treści jest wyłączana albo bezpłatna (`RULE_DEFS.free`: brak danych i bardzo niski cukier –
 * alarm „brak danych” ma każdy klient, decyzja właściciela 5.10.2026), a cisza nocna najwyżej wyłączana. Włączenie płatnej reguły, jej próg i kanały
 * (gdy zostaje włączona) albo włączenie ciszy nocnej wymagają ekranu; kanały odbiorców to osobne trasy, bez planu.
 */
export function alertsSwitchOff(body: unknown): boolean {
  if (!isObj(body) || (body.rules === undefined && body.quiet === undefined)) return false;
  const rules = body.rules === undefined || (Array.isArray(body.rules) && body.rules.every((r) => isObj(r) && (r.enabled === false || freeRule(r.rule))));
  const quiet = body.quiet === undefined || (isObj(body.quiet) && body.quiet.enabled === false);
  return rules && quiet;
}

/** PUT /v1/me/shifts bez ekranu Dyżurów: tylko wyłączenie grafiku (alarm idzie wtedy od razu do wszystkich) albo raportu z nocy */
export function shiftsSwitchOff(body: unknown): boolean {
  if (!isObj(body)) return false;
  const keys = Object.keys(body);
  return keys.length > 0 && keys.every((k) => (k === 'enabled' || k === 'nightReport') && body[k] === false);
}

/** PUT /v1/me/gear/reminder bez ekranu Sprzętu: tylko wyłączenie przypomnienia o końcu zapasu */
export function reminderSwitchOff(body: unknown): boolean {
  return isObj(body) && body.enabled === false;
}

const START = 'Start i Osoby są zawsze (bez klucza w planie)';
const BILLING = 'płatność, subskrypcja i plan: zawsze, także po obniżeniu planu';
const ACCOUNT = 'ustawienia konta: zawsze';
const RECIPIENTS = 'odbiorcy i kanały alarmów: drugi opiekun i alarm „brak danych” są bez planu (decyzja właściciela 5.10.2026); wyłączenie i usunięcie zawsze';
const REVOKE = 'odwołanie linku publicznego: zawsze (prywatność)';
const CSV = 'pobranie własnych danych (CSV): zawsze, także po obniżeniu planu';
const MEDS = 'meds.ts entitledTarget: screen_meds osoby z zapytania albo zasobu przy każdym dodaniu i zmianie (odczyt i usunięcie bez ekranu)';
const MODES = 'modes.ts personFor: screen_modes osoby z zapytania przy każdym odczycie i zapisie';
const ICE = 'ice.ts: screen_ice osoby z zapytania (lista bez osoby: tylko osoby z ekranem)';
const AAPS = 'AAPS ma klucz aaps_build, nie ekran: zlecenie buildu sprawdza services/aaps/service.ts per osoba, cały zakres ma bramkę regionu (routes/aaps.ts)';
const DELETE_ENTRY = 'usunięcie pojedynczego wpisu (własne dane rodziny): zawsze, także bez ekranu (decyzja właściciela 9.10.2026)';
const READ_ENTRIES = 'odczyt własnych wpisów tylko do odczytu, żeby wybrać wpis do usunięcia: zawsze (decyzja właściciela 9.10.2026)';
const SOURCES = 'Źródła danych są poza planem, jak alarm „brak danych”: bez odczytów nie ma alarmów (decyzja właściciela 9.10.2026)';
const ENTRY = ['journal', 'today', 'therapy'] as const; // wpis Dziennika dodaje się i zmienia z Dziennika, z Dziś i z Terapii (EntryDialog)

/** Trasa klienta (`METODA wzorzec`) → decyzja. Kolejność jak w routes/me.ts i routes/aaps.ts. */
export const SCREEN_ROUTES: Readonly<Record<string, ScreenRoute>> = {
  'GET /v1/me': { open: `${START}: konto i osoby (także admin z 2FA, inny zakres w app.ts)` },
  'GET /v1/me/instances': { open: `${START}: lista osób konta` },
  'GET /v1/me/subscription': { open: BILLING },
  'POST /v1/checkout': { open: `${BILLING}: zamówienie nowej osoby` },
  'PUT /v1/me/country': { open: ACCOUNT },
  'GET /v1/me/locale': { open: ACCOUNT },
  'PUT /v1/me/locale': { open: ACCOUNT },
  'PUT /v1/me/password': { open: ACCOUNT },
  'POST /v1/me/renew': { open: BILLING },
  'POST /v1/me/payment-method': { open: BILLING },
  'POST /v1/me/cancel': { open: BILLING },
  'POST /v1/me/resume': { open: BILLING },
  'DELETE /v1/me': { open: 'usunięcie konta z danymi (RODO): zawsze' },
  'POST /v1/me/instance/remove': { open: 'usunięcie osoby z danymi (RODO): zawsze' },
  'POST /v1/me/instance/restart': { open: `${START}: restart Nightscouta osoby (bez niego nie ma odczytów ani alarmów)` },
  'GET /v1/me/backups': { open: `${START}: kopie danych osoby na ekranie Osoby` },
  'POST /v1/me/upgrade': { open: BILLING },
  'GET /v1/me/payments': { open: BILLING },
  'GET /v1/me/glucose': { open: `${START}: ekran Start pokazuje te same skróty glukozy wszystkich osób (Dziś czyta je też)` },
  'GET /v1/me/meal-cards': { screens: ['meals'], person: 'query' },
  'GET /v1/me/journal': { service: `journal.ts listJournal: bez screen_journal ${READ_ENTRIES} – same wpisy osoby, bez wpisów z Nightscouta i reakcji cukru` },
  'POST /v1/me/journal': { screens: ENTRY, person: 'query' },
  'PATCH /v1/me/journal/:id': { screens: ENTRY, person: { param: 'id', owner: 'journal_entries' } },
  'DELETE /v1/me/journal/:id': { open: DELETE_ENTRY },
  'GET /v1/me/meds': { open: `${READ_ENTRIES}; zapis sprawdza meds.ts` },
  'GET /v1/me/meds/export.csv': { open: CSV },
  'POST /v1/me/meds/medications': { service: MEDS, screens: ['meds'] },
  'PATCH /v1/me/meds/medications/:id': { service: MEDS, screens: ['meds'] },
  'DELETE /v1/me/meds/medications/:id': { open: DELETE_ENTRY },
  'POST /v1/me/meds/intakes': { service: MEDS, screens: ['meds'] },
  'PATCH /v1/me/meds/intakes/:id': { service: MEDS, screens: ['meds'] },
  'DELETE /v1/me/meds/intakes/:id': { open: DELETE_ENTRY },
  'POST /v1/me/meds/readings': { service: MEDS, screens: ['meds'] },
  'PATCH /v1/me/meds/readings/:id': { service: MEDS, screens: ['meds'] },
  'DELETE /v1/me/meds/readings/:id': { open: DELETE_ENTRY },
  'GET /v1/me/reports': { screens: ['reports'], person: 'query' },
  'GET /v1/me/reports/export.csv': { open: CSV },
  'GET /v1/me/data-sources': { open: SOURCES },
  'PUT /v1/me/data-source': { open: SOURCES },
  'POST /v1/me/data-source/check': { open: SOURCES },
  'GET /v1/me/data-source/uploader': { open: SOURCES },
  'GET /v1/me/gear': { screens: ['gear'], person: 'account' },
  'PUT /v1/me/gear/item': { screens: ['gear'], person: 'query' },
  'POST /v1/me/gear/delivery': { screens: ['gear'], person: 'query' },
  'PUT /v1/me/gear/reminder': { screens: ['gear'], person: 'query', allow: reminderSwitchOff },
  'GET /v1/me/school': { screens: ['school'], person: 'account' },
  'PUT /v1/me/school': { screens: ['school'], person: 'query' },
  'POST /v1/me/school/link': { screens: ['school'], person: 'query' },
  'DELETE /v1/me/school/link': { open: REVOKE },
  'GET /v1/me/ice': { service: ICE, screens: ['ice'] },
  'PUT /v1/me/ice': { service: ICE, screens: ['ice'] },
  'POST /v1/me/ice/link': { service: ICE, screens: ['ice'] },
  'DELETE /v1/me/ice/link': { open: `${REVOKE}; ice.ts revokeIceLink` },
  'GET /v1/me/shifts': { screens: ['shifts'], person: 'account' },
  'PUT /v1/me/shifts': { screens: ['shifts'], person: 'account', allow: shiftsSwitchOff },
  'PUT /v1/me/shifts/override': { screens: ['shifts'], person: 'account' },
  'GET /v1/me/share': { open: 'lista linków i tego, kto ma dostęp: potrzebna do odwołania linku (zawsze, prywatność)' },
  'POST /v1/me/share': { screens: ['share'], person: 'query' },
  'DELETE /v1/me/share/:id': { open: REVOKE },
  'POST /v1/me/share/:id/unlock': { screens: ['share'], person: { param: 'id', owner: 'share_links' } },
  'GET /v1/me/alerts': { open: 'odczyt Powiadomień: potrzebny do wyłączenia alarmów i do części bezpłatnej (odbiorcy, brak danych, bardzo niski cukier)' },
  'PUT /v1/me/alerts': { screens: ['alerts'], person: 'query', allow: alertsSwitchOff },
  'POST /v1/me/alerts/test': { open: 'alarm testowy: sprawdzenie, czy alarm dochodzi do odbiorców i kanałów (te są bez planu)' },
  'PUT /v1/me/alerts/sms-fallback': { open: 'SMS zapasowy dla telefonów z aplikacją: czas oczekiwania, nie funkcja planu (SMS i tak liczy limit planu)' },
  'PUT /v1/me/alerts/app-edit': { open: 'czy telefony z aplikacją mogą zmieniać alarmy: blokada, a nie funkcja planu (zmiany i tak przechodzą przez PUT /v1/me/alerts z bramką)' },
  'POST /v1/me/alerts/telegram/link': { open: RECIPIENTS },
  'POST /v1/me/alerts/recipients': { open: RECIPIENTS },
  'POST /v1/me/alerts/recipients/:id/channels': { open: RECIPIENTS },
  'POST /v1/me/alerts/recipients/:id/app-pairing': { open: `${RECIPIENTS}; telefon opiekuna to kanał odbiorcy (B8)` },
  'DELETE /v1/me/alerts/recipients/:id/app-pairing': { open: 'odwołanie kodu parowania: zawsze' },
  'PATCH /v1/me/alerts/recipients/:id/channels/:channelId': { open: RECIPIENTS },
  'DELETE /v1/me/alerts/recipients/:id/channels/:channelId': { open: RECIPIENTS },
  'POST /v1/me/alerts/recipients/:id/channels/:channelId/verify': { open: RECIPIENTS },
  'POST /v1/me/alerts/recipients/:id/channels/:channelId/resend': { open: RECIPIENTS },
  'GET /v1/me/modes': { service: MODES, screens: ['modes'] },
  'POST /v1/me/modes': { service: MODES, screens: ['modes'] },
  'POST /v1/me/modes/deactivate': { service: MODES, screens: ['modes'] },
  'PUT /v1/me/modes/:id': { service: MODES, screens: ['modes'] },
  'DELETE /v1/me/modes/:id': { service: MODES, screens: ['modes'] },
  'POST /v1/me/modes/:id/activate': { service: MODES, screens: ['modes'] },
  'PATCH /v1/me/alerts/recipients/:id': { open: RECIPIENTS },
  'DELETE /v1/me/alerts/recipients/:id': { open: RECIPIENTS },
  'GET /v1/me/instance/preferences': { open: `${START}: ustawienia osoby (dziennik w Nightscoucie) na ekranie Osoby` },
  'PUT /v1/me/instance/preferences': { open: `${START}: ustawienia osoby (dziennik w Nightscoucie) na ekranie Osoby` },
  'GET /v1/me/therapy': { screens: ['therapy'], person: 'query' },
  'PUT /v1/me/therapy/profile': { screens: ['therapy'], person: 'query' },
  'GET /v1/me/visit-questions': { open: `${READ_ENTRIES}: same pytania do lekarza, bez reszty płatnego ekranu Raportów` },
  'POST /v1/me/visit-questions': { screens: ['reports'], person: 'query' },
  'PATCH /v1/me/visit-questions/:id': { screens: ['reports'], person: { param: 'id', owner: 'visit_questions' } },
  'DELETE /v1/me/visit-questions/:id': { open: DELETE_ENTRY },
  'GET /v1/me/onboarding': { open: `${START}: Pierwsze kroki` },
  'PUT /v1/me/onboarding': { open: `${START}: Pierwsze kroki` },
  'POST /v1/me/onboarding/no-data-alarm': { open: 'alarm „brak danych” ma każdy klient, niezależnie od planu (decyzja właściciela 5.10.2026)' },
  'PUT /v1/me/push-subscriptions': { open: 'urządzenie push to kanał alarmów (bez planu, krok „aplikacja” na Start)' },
  'DELETE /v1/me/push-subscriptions': { open: 'wyłączenie kanału push: zawsze' },
  'GET /v1/me/devices': { open: 'telefony z aplikacją konta (cukier na blokadzie, push): bez planu, jak ekran Start' },
  'POST /v1/me/devices/:id/test': { open: 'test pushu na telefon: bez planu' },
  'DELETE /v1/me/devices/:id': { open: 'odłączenie telefonu: zawsze' },
  'GET /v1/me/ml-preview': { open: 'podgląd prognozy AI: eksperyment właściciela (services/ml-preview.ts), nie funkcja planu' },
  'PUT /v1/me/ml-preview/:id': { open: 'włączenie i wyłączenie podglądu prognozy AI: eksperyment, nie funkcja planu' },
  'GET /v1/me/aaps': { service: AAPS },
  'GET /v1/me/aaps/builder': { service: AAPS },
  'GET /v1/me/aaps/versions': { service: AAPS },
  'POST /v1/me/aaps/versions/refresh': { service: AAPS },
  'GET /v1/me/aaps/builds': { service: AAPS },
  'GET /v1/me/aaps/builds/:id': { service: AAPS },
  'POST /v1/me/aaps/builds': { service: AAPS },
  'DELETE /v1/me/aaps/builds/:id': { service: AAPS },
  'POST /v1/me/aaps/builds/:id/download': { service: AAPS },
  'POST /v1/me/aaps/keys': { service: AAPS },
  'POST /v1/me/aaps/keys/upload': { service: AAPS },
  'POST /v1/me/aaps/keys/:id/backup': { service: AAPS },
  'DELETE /v1/me/aaps/keys/:id': { service: AAPS },
  'DELETE /v1/me/aaps/files/:buildId': { service: AAPS },
  'DELETE /v1/me/aaps/files': { service: AAPS },
};

const uuid = z.string().uuid();

async function hasAnyScreen(db: Queryable, subscriptionId: string, screens: Screens, now: Date): Promise<boolean> {
  for (const s of screens) if (await hasEntitlement(db, subscriptionId, `screen_${s}`, now)) return true;
  return false;
}

/** 403 `screen_not_entitled` (klucz pierwszego ekranu), gdy osoba nie ma żadnego z ekranów trasy */
async function assertPersonScreen(db: Queryable, subscriptionId: string, screens: Screens, now: Date): Promise<void> {
  if (!(await hasAnyScreen(db, subscriptionId, screens, now))) await assertScreenEntitled(db, subscriptionId, screens[0], now);
}

/** osoba wskazana w `?subscriptionId=` albo, bez niej, osoba domyślna trasy; nie-UUID i cudza osoba = brak (trasa odpowie 422 / 404) */
async function queryPerson(db: Ctx['db'], accountId: string, query: unknown): Promise<string | undefined> {
  const named = uuid.optional().safeParse(isObj(query) ? query.subscriptionId : undefined);
  if (!named.success) return undefined;
  return (await findLiveSub(db, accountId, named.data))?.id;
}

/** osoba zasobu z `:id` na tym koncie; nie-UUID i cudzy zasób = brak (trasa odpowie 404) */
async function ownerPerson(db: Queryable, accountId: string, owner: Owner, id: unknown): Promise<string | undefined> {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return undefined;
  return (await db.query<{ subscription_id: string }>(OWNER_SQL[owner], [parsed.data, accountId])).rows[0]?.subscription_id;
}

/** trasa konta: wystarczy jedna osoba konta z ekranem; osoby jak na ekranach konta (żywa subskrypcja z instancją); konto bez osób – nic do blokowania */
async function assertAccountScreen(db: Queryable, accountId: string, screens: Screens, now: Date): Promise<void> {
  const people = (await db.query<{ id: string }>(
    `SELECT s.id FROM subscriptions s
      WHERE s.account_id=$1 AND ${liveSubscriptionSql()} AND EXISTS (SELECT 1 FROM instances i WHERE i.subscription_id = s.id AND i.status <> 'deleted')
      ORDER BY s.created_at DESC, s.id DESC`,
    [accountId],
  )).rows;
  for (const p of people) if (await hasAnyScreen(db, p.id, screens, now)) return;
  if (people[0]) await assertScreenEntitled(db, people[0].id, screens[0], now);
}

/**
 * Trasy telefonu opiekuna (/v1/care/*, plan-mobile.md B8): ten sam ekran planu co odpowiadająca trasa właściciela. Opiekun widzi wszystkie osoby konta,
 * więc jak trasa konta – wystarczy jedna osoba z ekranem. Trasa bez wpisu nie ma bramki: cukier jak ekran Start, alarmy jak odczyt Powiadomień
 * (GET /v1/me/glucose i /v1/me/alerts są `open`), „kim jestem” i język własnych alarmów to ustawienia samego opiekuna.
 */
export const CARE_SCREENS: Record<string, Screens> = { 'GET /v1/care/shifts': ['shifts'] };

/** preHandler zakresu tras opiekuna: decyzja z `CARE_SCREENS` */
export function careScreenGate(ctx: Ctx) {
  return async (req: FastifyRequest): Promise<void> => {
    const screens = CARE_SCREENS[`${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url ?? ''}`];
    if (screens) await assertAccountScreen(ctx.db, principalOf(req).accountId, screens, ctx.clock.now());
  };
}

/** preHandler zakresu tras klienta: decyzja z `SCREEN_ROUTES` (HEAD jak GET – Fastify wystawia HEAD dla każdej trasy GET) */
export function screenGate(ctx: Ctx) {
  return async (req: FastifyRequest): Promise<void> => {
    const gate = SCREEN_ROUTES[`${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url ?? ''}`];
    if (!gate || !('person' in gate) || gate.allow?.(req.body)) return;
    const accountId = principalOf(req).accountId;
    const now = ctx.clock.now();
    if (gate.person === 'account') return assertAccountScreen(ctx.db, accountId, gate.screens, now);
    const person = gate.person === 'query'
      ? await queryPerson(ctx.db, accountId, req.query)
      : await ownerPerson(ctx.db, accountId, gate.person.owner, isObj(req.params) ? req.params[gate.person.param] : undefined);
    if (person) await assertPersonScreen(ctx.db, person, gate.screens, now);
  };
}
