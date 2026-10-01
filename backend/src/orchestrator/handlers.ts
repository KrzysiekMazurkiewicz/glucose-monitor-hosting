import type { Ctx } from '../ctx.js';
import type { JobHandlers } from '../ports.js';
import { processWebhookEvent, recordWebhookFailure } from '../services/webhooks.js';
import { provisionInstance } from './provisioning.js';
import { reconcileInstance, restartInstance } from './reconcile.js';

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
    'instance.reconcile': async ({ instanceId }) => {
      await reconcileInstance(ctx, instanceId);
    },
    'instance.restart': async ({ instanceId }) => {
      await restartInstance(ctx, instanceId);
    },
  };
}
