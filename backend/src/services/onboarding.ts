import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { RULE_DEFS, updateAlerts } from './alerts.js';
import { audit } from './audit.js';
import { listDataSources } from './data-sources.js';
import { ProblemError } from './errors.js';
import { assertScreenEntitled } from './plans.js';

/*
 * Pierwsze kroki (ekran Start › Pierwsze kroki i pigułka z postępem w menu konta).
 * - Postęp wylicza SERWER z prawdziwych danych, nigdy z ręcznego odhaczania: osoba (instancja), źródło danych (przyszedł choć jeden
 *   odczyt), alarm „brak danych” (reguła włączona i ma kanał, którym dotrze), drugi opiekun (co najmniej dwóch odbiorców na
 *   Telegramie), aplikacja (przeglądarka zgłosiła tryb standalone). Dzięki temu lista jest taka sama na każdym urządzeniu.
 * - Kroki per osoba (źródło, alarm) są ukończone, gdy ma je KAŻDA osoba konta mająca dany ekran w planie; `people` mówi „x z y”,
 *   a `next` wskazuje pierwszą osobę, której brakuje (deep link). Kroki konta: drugi opiekun i aplikacja.
 * - Krok wymagający ekranu, którego żadna osoba konta nie ma w planie (`screen_sources`, `screen_alerts`), jest ukryty, nie „zablokowany”.
 *   Drugi opiekun jest ukryty także wtedy, gdy serwer nie ma bota Telegrama (zaproszenie idzie linkiem do bota).
 * - Kroki opcjonalne (drugi opiekun, aplikacja) można pominąć. „Wszystko gotowe” = wymagane ukończone, a opcjonalne ukończone albo pominięte.
 * - Cykl życia listy (jak w profesjonalnych systemach): właściciel może ją ukryć (`dismissed_at`, na koncie, nie na urządzeniu) i przywrócić.
 *   Po pierwszym odczycie „wszystko gotowe” (`completed_at`) pigułka znika z menu po 3 dniach i NIE wraca (lista zostaje pod linkiem).
 *   Przywrócenie czyści `completed_at` i `done_seen_at`, więc kolejne 3 dni liczą się od nowa.
 * - Komunikat „wszystko gotowe” jest jednorazowy: front pokazuje go, dopóki właściciel go nie potwierdzi (`doneSeen`, zapisane na koncie), potem już nie.
 * - Dostęp do tras: tylko właściciel konta (sesja plus CSRF). To ekran Start, więc bez `assertScreenEntitled`; jedyne wyjątki to krok
 *   „alarm”, który zmienia reguły tylko osobom z ekranem Powiadomienia (brak takiej osoby = 403 screen_not_entitled).
 */

export const STEP_KEYS = ['person', 'source', 'no_data_alarm', 'second_caregiver', 'app'] as const;
export type StepKey = (typeof STEP_KEYS)[number];
/** kroki opcjonalne: można je pominąć i nie blokują stanu „gotowe” */
export const SKIPPABLE_STEPS = ['second_caregiver', 'app'] as const;
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];
/** tyle dni po ukończeniu pigułka znika z menu (lista zostaje dostępna linkiem) */
export const PILL_DAYS_AFTER_DONE = 3;
const DAY = 86_400_000;

export const onboardingBody = z
  .object({
    /** true = ukryj listę, false = pokaż ją znowu (czyści też chwilę ukończenia) */
    dismissed: z.boolean().optional(),
    /** pomiń albo przywróć krok opcjonalny */
    skip: z.object({ step: z.enum(SKIPPABLE_STEPS), skipped: z.boolean() }).strict().optional(),
    /** przeglądarka otworzyła aplikację w trybie standalone (zgłaszane jednorazowo; nie da się tego cofnąć) */
    appInstalled: z.literal(true).optional(),
    /** komunikat „wszystko gotowe” został pokazany i potwierdzony (jednorazowy) */
    doneSeen: z.literal(true).optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });
export type OnboardingBody = z.infer<typeof onboardingBody>;

export type StepState = 'done' | 'todo' | 'skipped';
type SourceHealth = 'ok' | 'stale' | 'waiting' | 'error';

export interface OnboardingStep {
  key: StepKey;
  optional: boolean;
  state: StepState;
  /** kroki per osoba: ile osób (z ekranem w planie) ma ten krok; null dla pozostałych */
  people: { done: number; total: number } | null;
  /** pierwsza osoba, której brakuje; przy kroku „źródło” z podglądem, w jakim jest stanie */
  next: { subscriptionId: string; subdomain: string; source: { configured: boolean; health: SourceHealth; errorCode: string | null } | null } | null;
  /** „alarm”: kanały, którymi alarm naprawdę dotrze (e-mail konta, Telegram z co najmniej jednym odbiorcą) */
  channels: { email: boolean; telegram: boolean } | null;
  /** „alarm”: próg w minutach bez odczytu (osoby, której brakuje, albo pierwszej osoby); reszta null */
  thresholdMin: number | null;
  /** „drugi opiekun”: ilu odbiorców (włączonych) ma konto na Telegramie i czy czeka ważne zaproszenie */
  recipients: number | null;
  pendingInvite: boolean | null;
  /** „aplikacja”: przeglądarka zgłosiła tryb standalone */
  installed: boolean | null;
}

export interface OnboardingView {
  /** czy pigułka z postępem ma być w menu */
  visible: boolean;
  dismissedAt: Date | null;
  completedAt: Date | null;
  /** właściciel potwierdził komunikat „wszystko gotowe” (jednorazowy; przywrócenie listy czyści) */
  doneSeenAt: Date | null;
  allDone: boolean;
  /** kroki ukończone / wszystkie widoczne */
  done: number;
  total: number;
  /** serwer ma bota Telegrama (bez niego nie ma zaproszeń drugiego opiekuna) */
  telegramAvailable: boolean;
  steps: OnboardingStep[];
}

interface PersonRow {
  sub_id: string;
  instance_id: string;
  subdomain: string;
  ent_sources: boolean;
  ent_alerts: boolean;
  has_reading: boolean;
}

/** osoby konta jak w Powiadomieniach i Źródłach danych (bez usuniętych i bez RODO w toku), z ekranami z planu i informacją, czy przyszedł choć jeden odczyt */
async function personsOf(ctx: Ctx, accountId: string, now: Date): Promise<PersonRow[]> {
  const ent = (key: string) =>
    `EXISTS (SELECT 1 FROM subscription_entitlements e WHERE e.subscription_id = s.id AND e.feature_key = '${key}' AND (e.valid_until IS NULL OR e.valid_until > $2))`;
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain,
            ${ent('screen_sources')} AS ent_sources,
            ${ent('screen_alerts')} AS ent_alerts,
            EXISTS (SELECT 1 FROM glucose_readings r WHERE r.instance_id = i.id) AS has_reading
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
      WHERE s.account_id = $1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')
      ORDER BY s.created_at, s.id`,
    [accountId, now],
  )).rows as PersonRow[];
}

interface NoDataRow { instance_id: string; enabled: boolean; threshold: number | null; telegram: boolean; email: boolean }

/** reguła „brak danych” osoby: wiersz z alert_rules albo ustawienia domyślne (to samo składa mergeRules w alerts.ts; test pilnuje zgodności) */
function noDataOf(row: NoDataRow | undefined) {
  const d = RULE_DEFS.no_data;
  return { enabled: row?.enabled ?? d.enabled, telegram: row?.telegram ?? true, email: row?.email ?? d.email };
}

/** próg reguły w minutach: zapisany albo domyślny, w granicach reguły (tak samo jak mergeRules w alerts.ts) */
function thresholdOf(row: NoDataRow | undefined): number {
  const d = RULE_DEFS.no_data;
  return Math.min(d.max, Math.max(d.min, row?.threshold ?? d.threshold));
}

/** alarm „brak danych” dotrze: reguła włączona i jest kanał (e-mail konta zawsze istnieje, Telegram wymaga odbiorcy) */
function noDataReaches(row: NoDataRow | undefined, recipients: number): { ok: boolean; email: boolean; telegram: boolean } {
  const r = noDataOf(row);
  const email = r.enabled && r.email;
  const telegram = r.enabled && r.telegram && recipients > 0;
  return { ok: email || telegram, email, telegram };
}

async function recipientsOf(ctx: Ctx, accountId: string): Promise<number> {
  return (await ctx.db.query('SELECT count(*)::int AS n FROM alert_recipients WHERE account_id=$1 AND enabled', [accountId])).rows[0]!.n as number;
}

async function noDataRowsOf(ctx: Ctx, instanceIds: string[]): Promise<Map<string, NoDataRow>> {
  if (!instanceIds.length) return new Map();
  const rows = (await ctx.db.query(
    `SELECT instance_id, enabled, threshold, telegram, email FROM alert_rules WHERE rule = 'no_data' AND instance_id = ANY($1::uuid[])`,
    [instanceIds],
  )).rows as NoDataRow[];
  return new Map(rows.map((r) => [r.instance_id, r]));
}

interface StateRow { dismissed_at: Date | null; completed_at: Date | null; done_seen_at: Date | null; skipped: unknown; app_installed_at: Date | null }

const skippedOf = (v: unknown): SkippableStep[] =>
  Array.isArray(v) ? v.filter((x): x is SkippableStep => (SKIPPABLE_STEPS as readonly unknown[]).includes(x)) : [];

/** GET /v1/me/onboarding – stan listy wyliczony z prawdziwych danych; przy pierwszym „wszystko gotowe” zapisuje chwilę ukończenia */
export async function onboardingView(ctx: Ctx, accountId: string): Promise<OnboardingView> {
  const now = ctx.clock.now();
  const persons = await personsOf(ctx, accountId, now);
  const state = (await ctx.db.query('SELECT dismissed_at, completed_at, done_seen_at, skipped, app_installed_at FROM onboarding_state WHERE account_id=$1', [accountId])).rows[0] as StateRow | undefined;
  const skipped = new Set(skippedOf(state?.skipped));
  const telegramAvailable = !!ctx.config.telegram.bot;
  const none = persons.length === 0;
  const steps: OnboardingStep[] = [];
  const base = (key: StepKey, optional: boolean, state: StepState): OnboardingStep => ({ key, optional, state, people: null, next: null, channels: null, thresholdMin: null, recipients: null, pendingInvite: null, installed: null });

  // 1. osoba: zawsze widoczna
  steps.push(base('person', false, none ? 'todo' : 'done'));

  // 2. źródło danych: przyszedł choć jeden odczyt (sam zapis źródła niczego nie dowodzi)
  const forSources = persons.filter((p) => p.ent_sources);
  if (none || forSources.length) {
    const missing = forSources.filter((p) => !p.has_reading);
    const step = base('source', false, !none && !missing.length ? 'done' : 'todo');
    step.people = { done: forSources.length - missing.length, total: forSources.length };
    if (missing[0]) {
      const view = (await listDataSources(ctx, accountId)).items.find((i) => i.subscriptionId === missing[0]!.sub_id);
      step.next = {
        subscriptionId: missing[0].sub_id,
        subdomain: missing[0].subdomain,
        source: view ? { configured: view.configured, health: view.health as SourceHealth, errorCode: view.errorCode ?? null } : null,
      };
    }
    steps.push(step);
  }

  // 3. alarm „brak danych”: włączony i z kanałem, którym naprawdę dotrze
  const forAlerts = persons.filter((p) => p.ent_alerts);
  const recipients = await recipientsOf(ctx, accountId);
  if (none || forAlerts.length) {
    const rules = await noDataRowsOf(ctx, forAlerts.map((p) => p.instance_id));
    const verdicts = forAlerts.map((p) => ({ p, v: noDataReaches(rules.get(p.instance_id), recipients) }));
    const missing = verdicts.filter((x) => !x.v.ok);
    const step = base('no_data_alarm', false, !none && !missing.length ? 'done' : 'todo');
    step.people = { done: verdicts.length - missing.length, total: verdicts.length };
    step.channels = { email: verdicts.some((x) => x.v.email), telegram: verdicts.some((x) => x.v.telegram) };
    step.thresholdMin = thresholdOf(rules.get((missing[0] ?? verdicts[0])?.p.instance_id ?? ''));
    if (missing[0]) step.next = { subscriptionId: missing[0].p.sub_id, subdomain: missing[0].p.subdomain, source: null };
    steps.push(step);
  }

  // 4. drugi opiekun (opcjonalny): co najmniej dwóch odbiorców na Telegramie
  if (telegramAvailable && (none || forAlerts.length)) {
    const pending = !!(await ctx.db.query('SELECT 1 FROM telegram_link_codes WHERE account_id=$1 AND used_at IS NULL AND expires_at > $2 LIMIT 1', [accountId, now])).rowCount;
    const done = recipients >= 2;
    const step = base('second_caregiver', true, done ? 'done' : skipped.has('second_caregiver') ? 'skipped' : 'todo');
    step.recipients = recipients;
    step.pendingInvite = pending;
    steps.push(step);
  }

  // 5. aplikacja (opcjonalna): przeglądarka zgłosiła tryb standalone
  const installed = !!state?.app_installed_at;
  const app = base('app', true, installed ? 'done' : skipped.has('app') ? 'skipped' : 'todo');
  app.installed = installed;
  steps.push(app);

  const done = steps.filter((s) => s.state === 'done').length;
  const allDone = steps.every((s) => s.state === 'done' || (s.optional && s.state === 'skipped'));
  let completedAt = state?.completed_at ?? null;
  if (allDone && !completedAt) {
    // pierwsze „wszystko gotowe”: od tej chwili liczą się 3 dni widoczności pigułki
    completedAt = (await ctx.db.query(
      `INSERT INTO onboarding_state(account_id, completed_at, updated_at) VALUES ($1,$2,$2)
       ON CONFLICT (account_id) DO UPDATE SET completed_at = COALESCE(onboarding_state.completed_at, EXCLUDED.completed_at), updated_at = EXCLUDED.updated_at
       RETURNING completed_at`,
      [accountId, now],
    )).rows[0]!.completed_at as Date;
  }
  const dismissedAt = state?.dismissed_at ?? null;
  const expired = !!completedAt && now.getTime() >= completedAt.getTime() + PILL_DAYS_AFTER_DONE * DAY;
  return { visible: !dismissedAt && !expired, dismissedAt, completedAt, doneSeenAt: state?.done_seen_at ?? null, allDone, done, total: steps.length, telegramAvailable, steps };
}

/** PUT /v1/me/onboarding – ukryj albo przywróć listę, pomiń albo przywróć krok opcjonalny, zgłoś instalację aplikacji */
export async function updateOnboarding(ctx: Ctx, accountId: string, b: OnboardingBody): Promise<OnboardingView> {
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    await tx.query('INSERT INTO onboarding_state(account_id, updated_at) VALUES ($1,$2) ON CONFLICT (account_id) DO NOTHING', [accountId, now]);
    const cur = (await tx.query('SELECT skipped FROM onboarding_state WHERE account_id=$1 FOR UPDATE', [accountId])).rows[0] as { skipped: unknown };
    let skipped = skippedOf(cur.skipped);
    if (b.skip) skipped = b.skip.skipped ? [...new Set([...skipped, b.skip.step])] : skipped.filter((s) => s !== b.skip!.step);
    await tx.query(
      `UPDATE onboarding_state SET
         dismissed_at = CASE WHEN $2::boolean IS NULL THEN dismissed_at WHEN $2::boolean THEN COALESCE(dismissed_at, $4) ELSE NULL END,
         completed_at = CASE WHEN $2::boolean IS FALSE THEN NULL ELSE completed_at END,
         done_seen_at = CASE WHEN $6::boolean IS TRUE THEN COALESCE(done_seen_at, $4) WHEN $2::boolean IS FALSE THEN NULL ELSE done_seen_at END,
         skipped = $3::jsonb,
         app_installed_at = CASE WHEN $5::boolean IS TRUE THEN COALESCE(app_installed_at, $4) ELSE app_installed_at END,
         updated_at = $4
       WHERE account_id = $1`,
      [accountId, b.dismissed ?? null, JSON.stringify(skipped), now, b.appInstalled ?? null, b.doneSeen ?? null],
    );
  });
  await audit(ctx.db, now, {
    actorType: 'customer', actorId: accountId, action: 'onboarding.updated', entityType: 'account', entityId: accountId,
    meta: { ...(b.dismissed !== undefined ? { dismissed: b.dismissed } : {}), ...(b.skip ? { skip: b.skip } : {}), ...(b.appInstalled ? { appInstalled: true } : {}), ...(b.doneSeen ? { doneSeen: true } : {}) },
  });
  return onboardingView(ctx, accountId);
}

/**
 * POST /v1/me/onboarding/no-data-alarm – włącza alarm „brak danych” każdej osobie z ekranem Powiadomienia, której alarm nie dotrze
 * (wyłączony albo bez żadnego kanału): e-mail i Telegram włączone, próg bez zmian (nowa reguła ma domyślny, 20 min). Przez `updateAlerts`,
 * czyli tą samą ścieżką co ekran Powiadomienia (walidacja, audyt, koniec trwającego epizodu). Powtórne wywołanie nic nie zmienia.
 */
export async function enableNoDataAlarm(ctx: Ctx, accountId: string): Promise<OnboardingView> {
  const now = ctx.clock.now();
  const persons = await personsOf(ctx, accountId, now);
  if (!persons.length) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance on this account');
  const entitled = persons.filter((p) => p.ent_alerts);
  if (!entitled.length) await assertScreenEntitled(ctx.db, persons[0]!.sub_id, 'alerts', now);
  const recipients = await recipientsOf(ctx, accountId);
  const rules = await noDataRowsOf(ctx, entitled.map((p) => p.instance_id));
  let changed = 0;
  for (const p of entitled) {
    if (noDataReaches(rules.get(p.instance_id), recipients).ok) continue;
    await updateAlerts(ctx, accountId, p.sub_id, { rules: [{ rule: 'no_data', enabled: true, telegram: true, email: true }] });
    changed += 1;
  }
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'onboarding.no_data_alarm', entityType: 'account', entityId: accountId, meta: { persons: changed } });
  return onboardingView(ctx, accountId);
}
