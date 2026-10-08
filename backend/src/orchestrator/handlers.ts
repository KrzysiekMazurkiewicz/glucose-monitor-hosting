import type { Ctx } from '../ctx.js';
import type { JobHandlers } from '../ports.js';
import { processWebhookEvent, recordWebhookFailure } from '../services/webhooks.js';
import { verifySource } from '../services/data-sources.js';
import { provisionInstance } from './provisioning.js';
import { reconcileInstance, recordReconcileFailure, recreateInstance, restartInstance } from './reconcile.js';

/** Handlery zadań kolejki (BullMQ w produkcji, InProcessQueue w testach). Błąd = retry z backoffem (ponowienie jest bezpieczne). */
export function createHandlers(ctx: Ctx): JobHandlers {
  return {
    'webhook.process': async ({ eventRowId }, { attempt, maxAttempts }) => {
      try {
        await processWebhookEvent(ctx, eventRowId);
      } catch (e) {
        await recordWebhookFailure(ctx, eventRowId, e as Error, attempt >= maxAttempts).catch(() => {});
        throw e;
      }
    },
    'instance.provision': async ({ instanceId }, { attempt, maxAttempts }) => {
      const out = await provisionInstance(ctx, instanceId, { finalAttempt: attempt >= maxAttempts });
      if (out === 'locked') throw new Error('provisioning in progress elsewhere, retry');
    },
    'instance.reconcile': async ({ instanceId }, { attempt, maxAttempts }) => {
      try {
        await reconcileInstance(ctx, instanceId);
      } catch (e) {
        // ostatnia próba: licznik porażek instancji, po kilku z rzędu wpis dla admina (AUD-010); sweep ponowi z odstępem
        if (attempt >= maxAttempts) await recordReconcileFailure(ctx, instanceId, e).catch(() => {});
        throw e;
      }
    },
    'instance.restart': async ({ instanceId }) => {
      await restartInstance(ctx, instanceId);
    },
    'instance.reconfigure': async ({ instanceId }) => {
      await verifySource(ctx, instanceId, false); // źródło zapisane bez sprawdzenia (API bez internetu): sprawdź przed odtworzeniem
      await recreateInstance(ctx, instanceId);
    },
    'source.check': async ({ instanceId }) => {
      await verifySource(ctx, instanceId, true);
    },
  };
}
