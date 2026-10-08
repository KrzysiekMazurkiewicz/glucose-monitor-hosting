import { adminCreatePromo, adminPlans, adminPromoCodes, adminUpdatePlan, adminUpdatePromo, featurePreviewBody, planPatch, promoCreateBody, promoPatch } from '../../services/promo.js';
import { adminPreviewFeatures } from '../../services/plans.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { adminListAccounts, adminListInstances, adminListWebhooks, adminMarkPaymentRefunded, adminResolveWebhook, adminResume, adminRetryProvisioning, adminRetryWebhook, adminSuspend, adminUnsuspend } from '../../services/admin.js';
import { attentionCounts } from '../../services/admin-attention.js';
import { adminRegions } from '../../services/admin-regions.js';
import { adminActivity, adminBuildDetail, adminBuilds, adminCreateGrant, adminExtendGrant, adminGetClient, adminListGrants, adminListPayments, adminLogs, adminRevenue, adminRevokeGrant, adminServers, adminSetNote, adminSettings, adminUpdateSeats } from '../../services/admin-console.js';
import { adminSetCountry } from '../../services/account-country.js';
import { adminDeleteAccount, adminDeletePerson } from '../../services/admin-account-deletion.js';
import { adminClientImpact } from '../../services/admin-impact.js';
import { adminWebhookReview } from '../../services/admin-webhook-review.js';
import { previewAdminLimits, updateAdminLimits } from '../../services/admin-limits.js';
import { adminAccountsQuery, adminDeleteAccountBody, adminGrantBody, adminGrantExtendBody, adminLogsQuery, adminNoteBody, adminSeatsBody, adminSubActionBody, countryBody, pageQuery, resolveBody, webhookListQuery } from '../schemas.js';
import { principalOf } from '../app.js';
import { z } from 'zod';

const idParam = z.object({ id: z.string().uuid() });
const numId = z.object({ id: z.coerce.number().int().positive() });

export async function registerAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/admin/accounts', async (req) => adminListAccounts(ctx, adminAccountsQuery.parse(req.query)));
  app.get('/v1/admin/instances', async (req) => adminListInstances(ctx, pageQuery.parse(req.query)));
  app.get('/v1/admin/webhooks', async (req) => {
    const q = webhookListQuery.parse(req.query);
    return adminListWebhooks(ctx, { status: q.status, limit: q.limit, offset: q.offset });
  });
  // sprawy płatnicze czekające na człowieka, policzone po stronie serwera z jednej listy źródeł (panel „Wymaga uwagi” i dzienny mail)
  app.get('/v1/admin/attention', async () => attentionCounts(ctx.db));
  // dane do okna „Zatwierdź”: klient, kwota otrzymana i oczekiwane, powód wstrzymania (tylko odczyt)
  app.get('/v1/admin/webhooks/:id/review', async (req) => adminWebhookReview(ctx, numId.parse(req.params).id));
  app.post('/v1/admin/webhooks/:id/resolve', async (req) => {
    const { id } = numId.parse(req.params);
    const b = resolveBody.parse(req.body);
    return adminResolveWebhook(ctx, principalOf(req).accountId, id, b.resolution, b.reason);
  });
  // ponowienie zdarzenia `failed` (kolejka wyczerpała próby): tylko właściciel panelu, bez `force`, jedno przetworzenie na zdarzenie
  app.post('/v1/admin/webhooks/:id/retry', async (req) => adminRetryWebhook(ctx, principalOf(req).accountId, numId.parse(req.params).id));
  // zawieszenie i wznowienie wymagają powodu (ciało `{ reason }`), który trafia do audytu
  app.post('/v1/admin/subscriptions/:id/suspend', async (req) => adminSuspend(ctx, principalOf(req).accountId, idParam.parse(req.params).id, adminSubActionBody.parse(req.body).reason));
  app.post('/v1/admin/subscriptions/:id/resume', async (req) => adminResume(ctx, principalOf(req).accountId, idParam.parse(req.params).id, adminSubActionBody.parse(req.body).reason));
  app.post('/v1/admin/subscriptions/:id/unsuspend', async (req) => adminUnsuspend(ctx, principalOf(req).accountId, idParam.parse(req.params).id, adminSubActionBody.parse(req.body).reason));
  app.post('/v1/admin/payments/:id/mark-refunded', async (req) => adminMarkPaymentRefunded(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
  app.post('/v1/admin/subscriptions/:id/retry-provisioning', async (req) => adminRetryProvisioning(ctx, principalOf(req).accountId, idParam.parse(req.params).id));

  const noContent = (reply: FastifyReply) => reply.status(204).send();
  app.get('/v1/admin/servers', async () => adminServers(ctx));
  // regiony (tylko liczniki, odczyt): osoby, klienci, serwery i miejsca per region
  app.get('/v1/admin/regions', async () => adminRegions(ctx.db));
  app.get('/v1/admin/activity', async () => adminActivity(ctx));
  app.get('/v1/admin/grants', async () => adminListGrants(ctx));
  app.post('/v1/admin/grants', async (req) => adminCreateGrant(ctx, principalOf(req).accountId, adminGrantBody.parse(req.body)));
  app.post('/v1/admin/grants/:id/extend', async (req) => {
    const { id } = idParam.parse(req.params);
    return adminExtendGrant(ctx, principalOf(req).accountId, id, adminGrantExtendBody.parse(req.body).months);
  });
  app.delete('/v1/admin/grants/:id', async (req, reply) => {
    await adminRevokeGrant(ctx, principalOf(req).accountId, idParam.parse(req.params).id);
    return noContent(reply);
  });
  app.get('/v1/admin/revenue', async () => adminRevenue(ctx));
  app.get('/v1/admin/payments', async () => adminListPayments(ctx));
  app.get('/v1/admin/aaps/builds', async () => adminBuilds(ctx));
  app.get<{ Params: { id: string } }>('/v1/admin/aaps/builds/:id', async (req) => adminBuildDetail(ctx, idParam.parse(req.params).id));
  app.get('/v1/admin/logs', async (req) => adminLogs(ctx, adminLogsQuery.parse(req.query).who));
  // odpowiedzi 429 per trasa z ostatniej godziny (P4); próg „> 50/h” do „Wymaga uwagi” podepnie P9
  app.get('/v1/admin/rate-limits', async () => ({ windowMinutes: app.rateLimitMetrics.windowMinutes, items: await app.rateLimitMetrics.snapshot() }));
  app.get('/v1/admin/settings', async () => adminSettings(ctx));
  app.put('/v1/admin/settings/seats', async (req) => {
    const b = adminSeatsBody.parse(req.body);
    return adminUpdateSeats(ctx, principalOf(req).accountId, b.total, b.version);
  });
  app.put('/v1/admin/settings/limits', async (req) => updateAdminLimits(ctx, principalOf(req).accountId, req.body));
  app.post('/v1/admin/settings/limits/preview', async (req) => previewAdminLimits(ctx, principalOf(req).accountId, req.body));
  // cennik i kody promocyjne
  app.get('/v1/admin/plans', async () => adminPlans(ctx));
  app.put('/v1/admin/plans/:id', async (req) => adminUpdatePlan(ctx, principalOf(req).accountId, z.object({ id: z.string().min(1).max(64) }).parse(req.params).id, planPatch.parse(req.body ?? {})));
  app.post('/v1/admin/plans/:id/features/preview', async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
    const b = featurePreviewBody.parse(req.body ?? {});
    return adminPreviewFeatures(ctx, id, b.features, b.featureRemoval ?? 'retain');
  });
  app.get('/v1/admin/promo-codes', async () => adminPromoCodes(ctx));
  app.post('/v1/admin/promo-codes', async (req, reply) => reply.status(201).send(await adminCreatePromo(ctx, principalOf(req).accountId, promoCreateBody.parse(req.body ?? {}))));
  app.patch('/v1/admin/promo-codes/:code', async (req) => adminUpdatePromo(ctx, principalOf(req).accountId, z.object({ code: z.string().min(1).max(40) }).parse(req.params).code, promoPatch.parse(req.body ?? {})));
  app.get('/v1/admin/clients/:subscriptionId', async (req) => adminGetClient(ctx, z.object({ subscriptionId: z.string().uuid() }).parse(req.params).subscriptionId));
  // usunięcie całego konta klienta (wszystkie osoby i dane, purge przy najbliższym ticku): tylko właściciel panelu, potwierdzenie e-mailem konta
  app.post('/v1/admin/clients/:subscriptionId/delete-account', async (req, reply) => {
    const { subscriptionId } = z.object({ subscriptionId: z.string().uuid() }).parse(req.params);
    return reply.status(202).send(await adminDeleteAccount(ctx, principalOf(req).accountId, subscriptionId, adminDeleteAccountBody.parse(req.body).confirmEmail));
  });
  // „Usuń tylko tę osobę”: jedna osoba konta, ta sama ścieżka co usunięcie przez klienta (okno RODO, mail do klienta); tylko właściciel panelu, potwierdzenie e-mailem konta
  app.post('/v1/admin/clients/:subscriptionId/delete-person', async (req, reply) => {
    const { subscriptionId } = z.object({ subscriptionId: z.string().uuid() }).parse(req.params);
    return reply.status(202).send(await adminDeletePerson(ctx, principalOf(req).accountId, subscriptionId, adminDeleteAccountBody.parse(req.body).confirmEmail));
  });
  // skutki akcji w karcie klienta liczone przez serwer: osoby całego konta, termin usunięcia po zawieszeniu, okno usunięcia osoby (tylko odczyt)
  app.get('/v1/admin/clients/:subscriptionId/impact', async (req) => adminClientImpact(ctx, z.object({ subscriptionId: z.string().uuid() }).parse(req.params).subscriptionId));
  app.put('/v1/admin/clients/:subscriptionId/note', async (req, reply) => {
    const { subscriptionId } = z.object({ subscriptionId: z.string().uuid() }).parse(req.params);
    await adminSetNote(ctx, principalOf(req).accountId, subscriptionId, adminNoteBody.parse(req.body).note);
    return noContent(reply);
  });
  // kraj konta właściciela tej subskrypcji: w dowolnym momencie, z audytem (blokada `country_locked` dotyczy tylko właściciela)
  app.put('/v1/admin/clients/:subscriptionId/country', async (req) => {
    const { subscriptionId } = z.object({ subscriptionId: z.string().uuid() }).parse(req.params);
    return adminSetCountry(ctx, principalOf(req).accountId, subscriptionId, countryBody.parse(req.body ?? {}).country);
  });
}
