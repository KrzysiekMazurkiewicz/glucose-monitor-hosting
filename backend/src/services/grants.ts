/**
 * Dostęp przyznany przez admina (admin_grants, migracja 013) widziany z cyklu życia subskrypcji.
 * Aktywny grant = `until IS NULL` (bezterminowo) albo `until > now`. Póki trwa:
 * - koniec okresu (próby / ręcznego odnowienia) NIE przestawia subskrypcji w past_due (scheduler.markOverdue),
 * - koniec karencji nie zawiesza, a retencja nie ostrzega i nie usuwa danych (suspendAfterGrace, warnBeforeDeletion, purgeDue);
 *   usunięcie na żądanie klienta (RODO) idzie mimo grantu,
 * - klient nie dostaje przypomnień o płatności (scheduler.sendRenewalReminders),
 * - GET /v1/me i /v1/me/subscription pokazują `grant` zamiast licznika próby (`renewalRequired=false`).
 * Po końcu grantu z datą karencja liczy się od końca grantu, nie od dawno minionego końca okresu.
 * Nadanie i przedłużenie z panelu przywraca usługę subskrypcji zaległej albo zawieszonej (admin-console.ts, restoreForGrant).
 */

/** warunek SQL „subskrypcja `alias` ma aktywny grant w chwili `$param`” */
export const activeGrantSql = (alias: string, param: string) =>
  `EXISTS (SELECT 1 FROM admin_grants g WHERE g.subscription_id=${alias}.id AND (g.until IS NULL OR g.until > ${param}))`;

export type GrantReason = 'tester' | 'foundation' | 'family' | 'compensation' | 'other';

export interface GrantView {
  plan: 'hosting' | 'plus';
  /** null = bez daty końca */
  until: Date | null;
  grantedAt: Date;
  /** powód przyznania (etykieta dla klienta: np. `family` = „Rodzina i znajomi”); notatka admina NIGDY nie trafia do klienta */
  reason: GrantReason;
  /** null = cała subskrypcja (wszystkie osoby); inaczej tylko wskazane instancje */
  instanceIds: string[] | null;
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** aktywny grant subskrypcji albo null */
export async function activeGrantOf(db: Q, subscriptionId: string, now: Date): Promise<GrantView | null> {
  const g = (await db.query(
    `SELECT plan, until, granted_at, reason, instance_ids FROM admin_grants WHERE subscription_id=$1 AND (until IS NULL OR until > $2) LIMIT 1`,
    [subscriptionId, now],
  )).rows[0];
  return g ? { plan: g.plan, until: g.until ?? null, grantedAt: g.granted_at, reason: g.reason, instanceIds: g.instance_ids ?? null } : null;
}

/** koniec ostatniego (już wygasłego) grantu – podstawa karencji po jego końcu */
export async function endedGrantUntil(db: Q, subscriptionId: string): Promise<Date | null> {
  const g = (await db.query(`SELECT until FROM admin_grants WHERE subscription_id=$1 AND until IS NOT NULL`, [subscriptionId])).rows[0];
  return g ? (g.until as Date) : null;
}
