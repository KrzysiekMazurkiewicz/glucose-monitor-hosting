import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { transition } from '../domain/state-machine.js';
import { audit } from '../services/audit.js';
import { containerNameFor } from '../services/instance-spec.js';
import { applyEvent, lockSub } from '../services/subscriptions.js';
import { purgeAapsForSubscription } from '../services/aaps/cleanup.js';
import { gdprPurgeWaitsForProvider } from '../services/provider-cancellations.js';
import { eraseAccount as eraseAccountData, eraseShiftAndShare } from '../services/retention.js';
import { previousContainerName } from './reconcile.js';
import { unpublishRoute } from './routing.js';

export type PurgeResult = 'deleted' | 'not_due' | 'not_applicable' | 'waiting_for_provider';

/**
 * JEDYNA ścieżka, która kasuje dane klienta (kontener, baza Mongo, użytkownik, backupy, sekrety).
 * Twarde warunki (sprawdzane pod FOR UPDATE, niezależnie od tego, kto wywołał):
 *   - status == scheduled_deletion
 *   - now >= delete_after
 *   - (retention) mail ostrzegawczy został wysłany (deletion_warned_at) – wymusza to guard maszyny stanów
 *   - (RODO) anulowanie każdej subskrypcji u dostawcy jest `done` (provider_cancellations); inaczej `waiting_for_provider` (AUD-056)
 * `suspended` NIGDY nie trafia tutaj. Zasoby kasowane idempotentnie PRZED zatwierdzeniem zmiany stanu:
 * awaria w połowie => transakcja się wycofuje, kolejny tick scheduler-a dokończy.
 */
export async function purgeSubscription(ctx: Ctx, subscriptionId: string): Promise<PurgeResult> {
  return withTx(ctx.db, async (tx, after) => {
    const sub = await lockSub(tx, subscriptionId);
    if (!sub || sub.status !== 'scheduled_deletion') return 'not_applicable';
    const now = ctx.clock.now();
    const t = transition(sub.status, 'DELETION_DUE', {
      now, deleteAfter: sub.delete_after, deletionWarnedAt: sub.deletion_warned_at, deletionReason: sub.deletion_reason,
    });
    if (!t.ok || !sub.delete_after || now.getTime() < sub.delete_after.getTime()) return 'not_due';
    if (sub.deletion_reason === 'gdpr' && (await gdprPurgeWaitsForProvider(ctx, tx, after, sub))) return 'waiting_for_provider';

    const insts = (await tx.query('SELECT * FROM instances WHERE subscription_id=$1 AND status <> $2 FOR UPDATE', [sub.id, 'deleted'])).rows;
    for (const i of insts) {
      await unpublishRoute(ctx, i.subdomain);
      await ctx.runtime.remove(containerNameFor(i.subdomain));
      await ctx.runtime.remove(previousContainerName(containerNameFor(i.subdomain))); // stary kontener z przerwanego recreate (ma te same sekrety w ENV)
      if (i.mongo_db && i.mongo_user) await ctx.mongo.dropTenant({ db: i.mongo_db, user: i.mongo_user });
      const bk = (await tx.query('SELECT id, object_key FROM backups WHERE instance_id=$1', [i.id])).rows;
      for (const b of bk) await ctx.storage.delete(b.object_key);
      await tx.query('DELETE FROM backups WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM glucose_snapshots WHERE instance_id=$1', [i.id]); // skrót odczytów (dane zdrowotne) znika razem z instancją
      await tx.query('DELETE FROM glucose_readings WHERE instance_id=$1', [i.id]); // archiwum odczytów i wpisów z Nightscouta
      await tx.query('DELETE FROM ns_treatments WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM ns_temp_basals WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM ns_deletions WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM ns_profile_writes WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM instance_prefs WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM supply_log WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM alert_log WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM school_cards WHERE instance_id=$1', [i.id]); // karta szkolna (imię, telefony) i link nauczycielki
      await tx.query('DELETE FROM ice_cards WHERE instance_id=$1', [i.id]); // karta ICE (dane zdrowotne, telefony) i link awaryjny
      await tx.query('DELETE FROM share_links WHERE instance_id=$1', [i.id]); // linki z Udostępniania
      await tx.query('DELETE FROM alert_state WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM alert_rules WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM alert_mode_activations WHERE instance_id=$1', [i.id]); // historia trybów (np. „Choroba”) to dane zdrowotne
      await tx.query('DELETE FROM alert_modes WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM alert_settings WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM instance_supplies WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM instance_supply_settings WHERE instance_id=$1', [i.id]);
      await tx.query('DELETE FROM instance_data_sources WHERE instance_id=$1', [i.id]); // login (zwykle e-mail) i hasło do chmury CGM
      await tx.query(
        `UPDATE instances SET status='deleted', container_id=NULL, container_name=NULL, mongo_db=NULL, mongo_user=NULL,
           mongo_password_enc=NULL, api_secret_enc=$2, settings='{}'::jsonb, health_ok=NULL, provision_error=NULL, updated_at=$3 WHERE id=$1`,
        [i.id, 'purged', now],
      );
    }
    // niezapłacona rezerwacja kodu promocyjnego nie blokuje limitu użyć; zużyte zostają (księgowość)
    await tx.query(`DELETE FROM promo_redemptions WHERE subscription_id=$1 AND status='pending'`, [sub.id]);
    if (sub.deletion_reason === 'gdpr') {
      // notatki admina bywają o rodzinie i zdrowiu dziecka (wolny tekst)
      await tx.query(`UPDATE subscriptions SET admin_note='' WHERE id=$1`, [sub.id]);
      await tx.query('UPDATE admin_grants SET note=NULL WHERE subscription_id=$1', [sub.id]);
    }
    // dziennik i pytania do lekarza tej instancji (dane zdrowotne wpisane przez klienta)
    await tx.query('DELETE FROM journal_entries WHERE subscription_id=$1', [sub.id]);
    await tx.query('DELETE FROM visit_questions WHERE subscription_id=$1', [sub.id]);
    // Leki i pomiary osoby: przyjęcia, lista leków i pomiary dodatkowe (dane zdrowotne wpisane przez klienta)
    await tx.query('DELETE FROM med_intakes WHERE subscription_id=$1', [sub.id]);
    await tx.query('DELETE FROM medications WHERE subscription_id=$1', [sub.id]);
    await tx.query('DELETE FROM measurements WHERE subscription_id=$1', [sub.id]);
    // klucze podpisu AAPS, zlecenia i pliki APK osoby (pliki: po commicie albo ponowieniem schedulera – tabela aaps_file_cleanup)
    const othersForAaps = (await tx.query(`SELECT 1 FROM subscriptions WHERE account_id=$1 AND id<>$2 AND status <> 'deleted' LIMIT 1`, [sub.account_id, sub.id])).rowCount;
    await purgeAapsForSubscription(ctx, tx, after, sub.id, sub.account_id, !othersForAaps);
    await applyEvent(ctx, tx, after, sub, 'DELETION_DUE', { actor: { type: 'system' }, reason: sub.deletion_reason ?? 'retention' });
    if (insts.length) after(() => ctx.glucoseFeed?.instancesChanged()); // change streams: skasowana baza znika z mapy
    // konto z kilkoma instancjami: anonimizuje dopiero purge OSTATNIEJ z nich (RODO obejmuje wszystkie; wygaśnięcie jednej nie rusza konta)
    const othersLive = (await tx.query(`SELECT 1 FROM subscriptions WHERE account_id=$1 AND id<>$2 AND status <> 'deleted' LIMIT 1`, [sub.account_id, sub.id])).rowCount;
    // anonimizacja tylko po DELETE /v1/me (erase_on_last_purge). Usunięcie jednej osoby zostawia login.
    const eraseAccount = (await tx.query('SELECT erase_on_last_purge FROM accounts WHERE id=$1', [sub.account_id])).rows[0]?.erase_on_last_purge === true;
    // art. 9: raport z nocy i linki. Ostatnia subskrypcja (także retencja, bez eraseAccount) – całe shift_* i share_links.
    // Zostaje rodzeństwo: grafik rodziny zostaje, zerowany jest tylko last_report (imiona i statystyki cukru). Link tej instancji kasuje pętla wyżej.
    if (!othersLive) await eraseShiftAndShare(tx, sub.account_id);
    else await tx.query('UPDATE shift_settings SET last_report=NULL, last_report_day=NULL WHERE account_id=$1', [sub.account_id]);
    // anonimizacja konta (dane księgowe – payments – zostają z mocy przepisów; bez PII poza id)
    if (sub.deletion_reason === 'gdpr' && !othersLive && eraseAccount) await eraseAccountData(tx, sub.account_id, now);
    if (sub.deletion_reason === 'gdpr') await tx.query('DELETE FROM waitlist WHERE instance_id = ANY($1::uuid[])', [insts.map((i) => i.id)]);
    await audit(tx, now, { actorType: 'system', action: 'subscription.purged', entityType: 'subscription', entityId: sub.id, meta: { reason: sub.deletion_reason, instances: insts.length } });
    return 'deleted';
  });
}
