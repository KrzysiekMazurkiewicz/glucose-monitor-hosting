import type { Ctx } from '../ctx.js';
import { ProblemError } from './errors.js';
import { ACCOUNT_ROWS } from './admin.js';
import { activeGrantSql } from './grants.js';
import { adminPausesBilling, adminResumeResumesBilling } from './provider-cancellations.js';
import { retentionFrom } from './subscriptions.js';

/*
 * Skutki akcji w karcie klienta, liczone przez serwer (AUD-023, AUD-174): okna „Usuń konto”, „Zawieś” i „Wznów” pokazują to, co serwer za chwilę zrobi,
 * a nie liczbę z listy zawężonej wyszukiwarką ani datę zgadywaną w przeglądarce. Tylko odczyt.
 */

export interface ImpactPerson {
  subscriptionId: string;
  /** subdomena żywej instancji osoby; null = osoba bez instancji (zamówienie w toku, instancja usunięta) */
  subdomain: string | null;
  planId: string;
  tier: 'trial' | 'standard' | 'plus';
  /** jeden stan osoby w słowach panelu (to samo `display` co w liście kont): active, trial, granted, unpaid, payment_failed, suspended, failed, pending */
  status: string;
  /** osoba tej karty (subskrypcja, o którą pytamy) */
  current: boolean;
}

interface SubRow {
  id: string;
  status: string;
  plan_id: string;
  tier: 'trial' | 'standard' | 'plus';
  billing_mode: 'recurring' | 'manual_renewal';
  provider_sub_id: string | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
  delete_after: Date | null;
  deletion_reason: string | null;
  subdomain: string | null;
  has_grant: boolean;
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function adminClientImpact(ctx: Ctx, subscriptionId: string) {
  const own: { account_id: string } | undefined = (await ctx.db.query(`SELECT account_id FROM subscriptions WHERE id=$1 AND status <> 'deleted'`, [subscriptionId])).rows[0];
  if (!own) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  const now = ctx.clock.now();

  // wszystkie żywe osoby konta (te same, które usunie „Usuń konto”: subskrypcje poza `deleted`)
  const subs: SubRow[] = (await ctx.db.query(
    `SELECT s.id, s.status, s.plan_id, COALESCE(pl.tier, 'standard') AS tier, s.billing_mode, s.provider_sub_id, s.current_period_end, s.cancel_at_period_end, s.delete_after, s.deletion_reason,
            (SELECT i.subdomain FROM instances i WHERE i.subscription_id = s.id AND i.status <> 'deleted' ORDER BY i.created_at, i.id LIMIT 1) AS subdomain,
            ${activeGrantSql('s', '$2')} AS has_grant
       FROM subscriptions s LEFT JOIN plans pl ON pl.id = s.plan_id
      WHERE s.account_id = $1 AND s.status <> 'deleted' ORDER BY s.created_at, s.id`,
    [own.account_id, now],
  )).rows;
  // stan osoby z tych samych reguł co lista kont (ACCOUNT_ROWS: $1, $2 bez filtra, $3 konto)
  const displayRows: { sub_id: string; display: string }[] = (await ctx.db.query(`WITH ${ACCOUNT_ROWS} SELECT DISTINCT sub_id, display FROM base WHERE account_id = $3 AND sub_id IS NOT NULL`, [null, null, own.account_id])).rows;
  const display = new Map(displayRows.map((r) => [r.sub_id, r.display]));
  const people: ImpactPerson[] = subs.map((s) => ({
    subscriptionId: s.id, subdomain: s.subdomain, planId: s.plan_id, tier: s.tier, status: display.get(s.id) ?? 'pending', current: s.id === subscriptionId,
  }));
  const me = subs.find((s) => s.id === subscriptionId);
  if (!me) throw new ProblemError(404, 'subscription_not_found', 'No such subscription'); // usunięta w trakcie odczytu

  // zawieszenie: te same terminy co skutek `set_retention` (subscriptions.ts); pobieranie u dostawcy wstrzymuje i wznawia ta sama reguła co zlecenia
  // ADMIN_SUSPEND / ADMIN_RESUME (provider-cancellations.ts)
  const retention = await retentionFrom(ctx, now);
  // wznowienie nie przedłuża okresu: odnowienie ręczne (albo anulowane na koniec okresu) po końcu okresu i bez aktywnego grantu zawiesi scheduler znowu (markOverdue)
  const periodEnded = (me.billing_mode === 'manual_renewal' || me.cancel_at_period_end) && !!me.current_period_end && me.current_period_end.getTime() <= now.getTime() && !me.has_grant;
  // usunięcie osoby: okno RODO jak u klienta; zbliżający się wcześniejszy termin (retencja) zostaje, a zgłoszona już osoba ma swój termin (set_gdpr_deadline)
  const window = new Date(now.getTime() + ctx.config.gdprDeleteDelayHours * 3_600_000);
  const scheduled = me.status === 'scheduled_deletion' && me.deletion_reason === 'gdpr';
  const removeAfter = scheduled && me.delete_after ? me.delete_after : me.delete_after && me.delete_after.getTime() < window.getTime() ? me.delete_after : window;

  return {
    subscriptionId,
    people,
    suspend: {
      dataAfterSuspendDays: retention.dataAfterSuspendDays,
      warningDays: retention.warningDays,
      deleteAfter: retention.deleteAfter.toISOString(),
      billingPaused: adminPausesBilling(me),
    },
    resume: { periodEnded, currentPeriodEnd: iso(me.current_period_end), billingResumes: await adminResumeResumesBilling(ctx.db, me.provider_sub_id) },
    removePerson: { windowHours: ctx.config.gdprDeleteDelayHours, deleteAfter: removeAfter.toISOString() },
  };
}
