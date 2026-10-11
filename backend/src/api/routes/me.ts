import { z } from 'zod';
import type { FastifyInstance, onSendHookHandler } from 'fastify';
import type { Ctx } from '../../ctx.js';
import {
  cancelSubscription, checkout, getSubscriptionView, listBackups, listInstances, listPayments, renew, requestAccountDeletion, requestInstanceRemoval, requestInstanceRestart, updatePaymentMethod, upgrade,
} from '../../services/customer.js';
import { getGlucoseView } from '../../services/glucose.js';
import { listMealCards, mealCardsQuery,
  addQuestion, createEntry, deleteEntry, deleteQuestion, exportCsv, getReport, journalBody, journalPatch, journalQuery, listJournal, questionBody, questionPatch,
  reportQuery, setQuestionDone, updateEntry, listVisitQuestions,
} from '../../services/journal.js';
import {
  createIntake, createMedication, createReading, deleteIntake, deleteMedication, deleteReading, exportMedsCsv, getMedsView, intakeBody, intakePatch, medicationBody, medicationPatch,
  medsExportQuery, medsViewQuery, readingBody, readingPatch, updateIntake, updateMedication, updateReading,
} from '../../services/meds.js';
import { checkDataSource, dataSourceBody, listDataSources, setDataSource, uploaderConfig } from '../../services/data-sources.js';
import { addDelivery, deliveryBody, listGear, reminderBody, setSupplyItem, setSupplyReminder, supplyItemBody } from '../../services/supplies.js';
import { addChannel, addRecipient, alertsBody, appEditBody, assertAppEdit, createTelegramLink, deleteChannel, deleteRecipient, getAlerts, recipientPatch, sendTest, setAppEdit, setSmsFallback, smsFallbackBody, updateAlerts, updateChannel, updateRecipient } from '../../services/alerts.js';
import { channelBody, channelPatch, recipientBody, verifyCodeBody } from '../../services/alert-channels.js';
import { resendChannelVerification, verifyChannelCode } from '../../services/alert-verify.js';
import { createSchoolLink, listSchool, revokeSchoolLink, saveSchool, schoolBody } from '../../services/school.js';
import { createIceLink, iceBody, iceLinkBody, listIce, revokeIceLink, saveIce } from '../../services/ice.js';

import { activateBody, activateMode, createMode, deactivateMode, deleteMode, getModes, modeBody, updateMode } from '../../services/modes.js';
import { createShare, listShare, revokeShare, shareBody, unlockShare } from '../../services/share.js';
import { getShifts, overrideBody, setOverride, shiftsBody, updateShifts } from '../../services/shifts.js';
import { getPrefs, getTherapy, prefsBody, profileBody, therapyQuery, updatePrefs, updateProfile } from '../../services/therapy.js';
import { setOwnCountry } from '../../services/account-country.js';
import { getOwnLocale, setOwnLocale } from '../../services/account-locale.js';
import { withIdempotency } from '../../services/idempotency.js';
import { ProblemError } from '../../services/errors.js';
import { checkoutBody, countryBody, deleteMeBody, localeBody, passwordChangeBody, removeInstanceQuery, renewBody, subscriptionQuery, upgradeBody } from '../schemas.js';
import { principalOf } from '../app.js';
import { accountThrottle } from '../account-throttle.js';
import { changePassword } from '../../services/auth.js';
import { startSession } from '../session.js';
import { enableNoDataAlarm, onboardingBody, onboardingView, updateOnboarding } from '../../services/onboarding.js';
import { deletePushSubscription, pushSubscriptionBody, pushUnsubscribeBody, savePushSubscription } from '../../services/push.js';
import { listAppDevices, requestAppDeviceTest, revokeAppDevice } from '../../services/app-devices.js';
import { cancelPairingCode, issuePairingCode } from '../../services/app-pairing.js';
import { getMlPreview, setMlPreview } from '../../services/ml-preview.js';

/** no-store na KAŻDEJ odpowiedzi tras ICE (dane zdrowotne), także 401/403 z preHandlera i 429 z limitera (handler ich nie widzi) */
const noStore: onSendHookHandler = (_req, reply, payload, done) => {
  reply.header('cache-control', 'no-store');
  done(null, payload);
};
const idemHeader = (h: unknown) => (Array.isArray(h) ? h[0] : (h as string | undefined));
const subOf = (q: unknown) => subscriptionQuery.parse(q ?? {}).subscriptionId;
/** id odbiorcy z URL: nie-UUID = 404 (jak nieznany), bez błędu bazy */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (id: string) => {
  if (!UUID.test(id)) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  return id;
};
/** id telefonu z URL: nie-UUID = 404 jak nieznany */
const deviceIdParam = (id: string) => {
  if (!UUID.test(id)) throw new ProblemError(404, 'device_not_found', 'No such phone on this account');
  return id;
};
const channelIdParam = (id: string) => {
  if (!UUID.test(id)) throw new ProblemError(404, 'channel_not_found', 'No such channel');
  return id;
};
const telegramLinkBody = z.object({ recipientId: z.string().uuid().optional() }).strict();
/** id osoby (subskrypcji) z URL: nie-UUID = 404 jak nieznana */
const subscriptionIdParam = (id: string) => {
  if (!UUID.test(id)) throw new ProblemError(404, 'not_found', 'No such person on this account');
  return id;
};
/** podgląd prognozy AI (eksperyment): włącz albo wyłącz dla osoby */
const mlPreviewBody = z.object({ enabled: z.boolean() }).strict();

/** Wszystkie trasy: account_id pochodzi WYŁĄCZNIE z sesji (nigdy z URL/body) – brak IDOR. */
export async function registerMeRoutes(app: FastifyInstance, ctx: Ctx) {
  // GET /v1/me jest zarejestrowane w app.ts (dostępne także dla admina z 2FA)
  app.get('/v1/me/instances', async (req) => ({ items: await listInstances(ctx, principalOf(req).accountId) }));

  app.get('/v1/me/subscription', async (req) => {
    const s = await getSubscriptionView(ctx, principalOf(req).accountId, subOf(req.query));
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
    return s;
  });

  // tworzenie instancji: ostry limit per sesja (RATE_LIMIT_AUTH_MAX w RATE_LIMIT_STRICT_WINDOW), niezależny od budżetu zapisów
  app.post('/v1/checkout', { config: { rateLimit: { max: ctx.config.rateLimit.authMax, timeWindow: ctx.config.rateLimit.strictWindow } } }, async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = checkoutBody.parse(req.body);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/checkout', key, body, required: true }, () => checkout(ctx, accountId, { ...body, idempotencyKey: key }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  // kraj konta: ustawia właściciel, gdy jest pusty albo zanim powstanie pierwsza osoba (potem 409 country_locked; zmienia wsparcie)
  app.put('/v1/me/country', async (req) => setOwnCountry(ctx, principalOf(req).accountId, countryBody.parse(req.body ?? {}).country));

  // język i formaty konta (podgląd i zapis); zmiana JĘZYKA przy odbiorcach, którzy za nim idą, pyta najpierw (409 recipients_follow_account)
  app.get('/v1/me/locale', async (req) => getOwnLocale(ctx, principalOf(req).accountId));
  app.put('/v1/me/locale', async (req) => setOwnLocale(ctx, principalOf(req).accountId, localeBody.parse(req.body ?? {})));

  // hasło konta (AUD-001): obecne albo świeże logowanie linkiem z maila; złe obecne hasło liczy się do limitu per konto jak nieudane logowanie
  const rl = ctx.config.rateLimit;
  const passwordPerAccount = accountThrottle(app, {
    scope: 'password', max: rl.loginAccountMax, timeWindow: rl.accountWindow, count: 'failures', failureStatus: 403, key: (req) => req.principal?.accountId ?? null,
  });
  app.put('/v1/me/password', { config: { rateLimit: { max: rl.authMax, timeWindow: rl.strictWindow } }, ...passwordPerAccount }, async (req, reply) => (
    { session: startSession(ctx, reply, await changePassword(ctx, principalOf(req), passwordChangeBody.parse(req.body ?? {}))) }
  ));

  app.post('/v1/me/renew', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = renewBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    // the selected instance is part of the request: the same key for another instance is a different request (422 reuse)
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/renew', key, body: subscriptionId ? { ...body, subscriptionId } : body, required: true }, () => renew(ctx, accountId, body.method, key, subscriptionId, body.promoCode));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  // Zmiana metody płatności i dopłata zaległej przez portal dostawcy (odnawianie automatyczne). Bez klucza idempotencji: adres portalu jest krótkotrwały,
  // więc każde wywołanie otwiera świeżą sesję (nie powtarzamy starej z cache). Limit niżej niż zwykle, bo to żądanie do dostawcy.
  app.post('/v1/me/payment-method', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await updatePaymentMethod(ctx, principalOf(req).accountId, subOf(req.query));
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/cancel', async (req) => {
    const accountId = principalOf(req).accountId;
    const subscriptionId = subOf(req.query);
    const s = await cancelSubscription(ctx, accountId, true, subscriptionId);
    return getSubscriptionView(ctx, accountId, s.id);
  });
  app.post('/v1/me/resume', async (req) => {
    const accountId = principalOf(req).accountId;
    const subscriptionId = subOf(req.query);
    const s = await cancelSubscription(ctx, accountId, false, subscriptionId);
    return getSubscriptionView(ctx, accountId, s.id);
  });

  app.delete('/v1/me', async (req, reply) => {
    deleteMeBody.parse(req.body);
    const r = await requestAccountDeletion(ctx, principalOf(req).accountId);
    return reply.status(202).send({ accepted: true, deleteAfter: r.deleteAfter, note: 'Data will be erased after deleteAfter. Sessions have been revoked.' });
  });

  app.post('/v1/me/instance/remove', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = deleteMeBody.parse(req.body ?? {});
    const { subscriptionId } = removeInstanceQuery.parse(req.query ?? {});
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/instance/remove', key, body: { ...body, subscriptionId }, required: true }, () => requestInstanceRemoval(ctx, accountId, subscriptionId));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/instance/restart', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const key = idemHeader(req.headers['idempotency-key']);
    const subscriptionId = subOf(req.query);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/instance/restart', key, body: subscriptionId ? { subscriptionId } : {} }, () => requestInstanceRestart(ctx, accountId, subscriptionId));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.get('/v1/me/backups', async (req) => listBackups(ctx, principalOf(req).accountId, subOf(req.query)));

  // okres próbny → płatny plan tej samej instancji (Idempotency-Key wymagany, wybrana instancja należy do żądania)
  app.post('/v1/me/upgrade', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = upgradeBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/upgrade', key, body: subscriptionId ? { ...body, subscriptionId } : body, required: true }, () => upgrade(ctx, accountId, body.planId, body.method, key, subscriptionId, body.promoCode, body.interval, body.currency));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.get('/v1/me/payments', async (req) => listPayments(ctx, principalOf(req).accountId));

  // skróty glukozy wszystkich instancji konta (pobiera je orchestrator; tu tylko odczyt z bazy)
  app.get('/v1/me/glucose', async (req) => getGlucoseView(ctx, principalOf(req).accountId));

  // dziennik: wpisy klienta (notatki – nie trafiają do pompy ani pętli) + wpisy z Nightscouta tylko do odczytu, z reakcją cukru
  app.get('/v1/me/meal-cards', async (req) => listMealCards(ctx, principalOf(req).accountId, mealCardsQuery.parse(req.query ?? {})));
  app.get('/v1/me/journal', async (req) => listJournal(ctx, principalOf(req).accountId, journalQuery.parse(req.query ?? {})));
  app.post('/v1/me/journal', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = journalBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/journal', key, body: subscriptionId ? { ...body, subscriptionId } : body }, () => createEntry(ctx, accountId, subscriptionId, body));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });
  app.patch<{ Params: { id: string } }>('/v1/me/journal/:id', async (req) => updateEntry(ctx, principalOf(req).accountId, req.params.id, journalPatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/journal/:id', async (req, reply) => {
    await deleteEntry(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });

  // Zdrowie › Leki i pomiary (funkcja planu screen_meds, sprawdzana w serwisie przy dodaniu i zmianie; odczyt i usunięcie bez niej). Nic stąd nie trafia do Nightscouta.
  app.get('/v1/me/meds', async (req) => getMedsView(ctx, principalOf(req).accountId, medsViewQuery.parse(req.query ?? {})));
  // eksport do 3 lat danych w jednym żądaniu: osobny, niski limit (jak trasy publiczne i kosztowne), nie tylko globalny
  app.get('/v1/me/meds/export.csv', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const f = await exportMedsCsv(ctx, principalOf(req).accountId, medsExportQuery.parse(req.query ?? {}));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`)
      .header('cache-control', 'no-store')
      .send(`\ufeff${f.body}`);
  });
  app.post('/v1/me/meds/medications', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = medicationBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/meds/medications', key, body: subscriptionId ? { ...body, subscriptionId } : body }, () => createMedication(ctx, accountId, subscriptionId, body));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });
  app.patch<{ Params: { id: string } }>('/v1/me/meds/medications/:id', async (req) => updateMedication(ctx, principalOf(req).accountId, req.params.id, medicationPatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/meds/medications/:id', async (req, reply) => {
    await deleteMedication(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });
  app.post('/v1/me/meds/intakes', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = intakeBody.parse(req.body ?? {});
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/meds/intakes', key, body }, () => createIntake(ctx, accountId, body));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });
  app.patch<{ Params: { id: string } }>('/v1/me/meds/intakes/:id', async (req) => updateIntake(ctx, principalOf(req).accountId, req.params.id, intakePatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/meds/intakes/:id', async (req, reply) => {
    await deleteIntake(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });
  app.post('/v1/me/meds/readings', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = readingBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/meds/readings', key, body: subscriptionId ? { ...body, subscriptionId } : body }, () => createReading(ctx, accountId, subscriptionId, body));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });
  app.patch<{ Params: { id: string } }>('/v1/me/meds/readings/:id', async (req) => updateReading(ctx, principalOf(req).accountId, req.params.id, readingPatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/meds/readings/:id', async (req, reply) => {
    await deleteReading(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });

  // raporty okresu (14 / 30 / 90 dni) i eksport CSV
  app.get('/v1/me/reports', async (req) => getReport(ctx, principalOf(req).accountId, reportQuery.parse(req.query ?? {})));
  app.get('/v1/me/reports/export.csv', async (req, reply) => {
    const f = await exportCsv(ctx, principalOf(req).accountId, reportQuery.parse(req.query ?? {}));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`)
      .header('cache-control', 'no-store')
      .send(`\ufeff${f.body}`);
  });

  // ustawienia osoby: dziennik w Nightscoucie, wartości węglowodanów / insuliny (potwierdzenie, blokada przy pętli), terapia
  // Źródła danych (Konfiguracja › Źródła danych): skąd Nightscout osoby dostaje odczyty
  app.get('/v1/me/data-sources', async (req) => listDataSources(ctx, principalOf(req).accountId));
  app.put('/v1/me/data-source', async (req) => setDataSource(ctx, principalOf(req).accountId, subOf(req.query), dataSourceBody.parse(req.body ?? {})));
  app.post('/v1/me/data-source/check', async (req) => checkDataSource(ctx, principalOf(req).accountId, subOf(req.query)));
  app.get('/v1/me/data-source/uploader', async (req, reply) => {
    reply.header('cache-control', 'no-store'); // API secret – nie do cache
    return uploaderConfig(ctx, principalOf(req).accountId, subOf(req.query));
  });

  // Sprzęt i zapasy: stan sprzętu z Nightscouta, zapasy w domu (dostawy, korekty), przypomnienie o końcu zapasu
  app.get('/v1/me/gear', async (req) => listGear(ctx, principalOf(req).accountId));
  app.put('/v1/me/gear/item', async (req) => setSupplyItem(ctx, principalOf(req).accountId, subOf(req.query), supplyItemBody.parse(req.body ?? {})));
  app.post('/v1/me/gear/delivery', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = deliveryBody.parse(req.body ?? {});
    const subscriptionId = subOf(req.query);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/gear/delivery', key, body: subscriptionId ? { ...body, subscriptionId } : body }, async () => ({ status: 200, body: await addDelivery(ctx, accountId, subscriptionId, body) }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });
  app.put('/v1/me/gear/reminder', async (req) => setSupplyReminder(ctx, principalOf(req).accountId, subOf(req.query), reminderBody.parse(req.body ?? {})));

  // Pakiet szkolny: karta dziecka i link dla nauczycielki (bez logowania)
  app.get('/v1/me/school', async (req) => listSchool(ctx, principalOf(req).accountId));
  app.put('/v1/me/school', async (req) => saveSchool(ctx, principalOf(req).accountId, subOf(req.query), schoolBody.parse(req.body ?? {})));
  app.post('/v1/me/school/link', async (req) => createSchoolLink(ctx, principalOf(req).accountId, subOf(req.query)));
  app.delete('/v1/me/school/link', async (req) => revokeSchoolLink(ctx, principalOf(req).accountId, subOf(req.query)));

  // Karta ICE: karta awaryjna osoby i link tylko do odczytu (bez logowania). Ekran `screen_ice` sprawdza serwis (poza wyłączeniem linku).
  app.get('/v1/me/ice', { onSend: noStore }, async (req) => listIce(ctx, principalOf(req).accountId, subOf(req.query)));
  app.put('/v1/me/ice', { onSend: noStore }, async (req) => saveIce(ctx, principalOf(req).accountId, subOf(req.query), iceBody.parse(req.body ?? {})));
  app.post('/v1/me/ice/link', { onSend: noStore }, async (req) => createIceLink(ctx, principalOf(req).accountId, subOf(req.query), iceLinkBody.parse(req.body ?? {})));
  app.delete('/v1/me/ice/link', { onSend: noStore }, async (req, reply) => {
    await revokeIceLink(ctx, principalOf(req).accountId, subOf(req.query));
    return reply.status(204).send();
  });

  // Dyżury: grafik odbiorców alarmów (dzień / noc; alarm przejmuje osoba z push, SMS albo Telegramem, sam e-mail nie), zamiany, eskalacja alarmu, raport z nocy
  app.get('/v1/me/shifts', async (req) => getShifts(ctx, principalOf(req).accountId));
  app.put('/v1/me/shifts', async (req) => updateShifts(ctx, principalOf(req).accountId, shiftsBody.parse(req.body ?? {})));
  app.put('/v1/me/shifts/override', async (req) => setOverride(ctx, principalOf(req).accountId, overrideBody.parse(req.body ?? {})));

  // Udostępnianie: linki tylko do odczytu (aktualny cukier albo raport 14 dni), PIN tylko w odpowiedzi POST – bez Idempotency-Key,
  // żeby PIN nie trafił do zapisanej odpowiedzi
  // no-store na każdej odpowiedzi, także 401/403 z preHandler i 429 z limitera (handler ich nie widzi)
  app.get('/v1/me/share', {
    onSend(_req, reply, payload, done) {
      reply.header('cache-control', 'no-store');
      done(null, payload);
    },
  }, async (req) => listShare(ctx, principalOf(req).accountId));
  app.post('/v1/me/share', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return reply.status(201).send(await createShare(ctx, principalOf(req).accountId, subOf(req.query), shareBody.parse(req.body ?? {})));
  });
  app.delete<{ Params: { id: string } }>('/v1/me/share/:id', async (req, reply) => {
    await revokeShare(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });
  // Odblokowanie linku wyłączonego po błędnych PIN-ach (AUD-078): odpowiedź niesie adres z tokenem, jak POST /v1/me/share
  app.post<{ Params: { id: string } }>('/v1/me/share/:id/unlock', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return unlockShare(ctx, principalOf(req).accountId, req.params.id);
  });

  // Powiadomienia: reguły alarmów osoby, odbiorcy na Telegramie, test, historia (wysyła orchestrator)
  app.get('/v1/me/alerts', async (req) => getAlerts(ctx, principalOf(req).accountId));
  app.put('/v1/me/alerts', async (req) => {
    const p = principalOf(req);
    if (p.via === 'app') await assertAppEdit(ctx, p.accountId);
    return updateAlerts(ctx, p.accountId, subOf(req.query), alertsBody.parse(req.body ?? {}));
  });
  // SMS zapasowy: po ilu minutach bez potwierdzenia z telefonu (panel i aplikacja; z telefonu tylko przy dozwolonej zmianie alarmów)
  app.put('/v1/me/alerts/sms-fallback', async (req) => {
    const p = principalOf(req);
    if (p.via === 'app') await assertAppEdit(ctx, p.accountId);
    return setSmsFallback(ctx, p.accountId, smsFallbackBody.parse(req.body ?? {}));
  });
  // czy telefony z aplikacją mogą zmieniać alarmy: przełącza tylko panel WWW (telefon nie odblokuje sam siebie)
  app.put('/v1/me/alerts/app-edit', async (req) => {
    const p = principalOf(req);
    if (p.via === 'app') throw new ProblemError(403, 'panel_session_required', 'Change this in the web panel');
    return setAppEdit(ctx, p.accountId, appEditBody.parse(req.body ?? {}));
  });
  app.post('/v1/me/alerts/test', async (req, reply) => reply.status(202).send(await sendTest(ctx, principalOf(req).accountId, subOf(req.query))));
  app.post('/v1/me/alerts/telegram/link', async (req) => createTelegramLink(ctx, principalOf(req).accountId, telegramLinkBody.parse(req.body ?? {}).recipientId));
  // Kanały alarmów (P15): odbiorca = osoba z kanałami (Telegram linkiem, SMS i e-mail adresem; push to urządzenia właściciela z PUT /v1/me/push-subscriptions)
  app.post('/v1/me/alerts/recipients', async (req, reply) => reply.status(201).send(await addRecipient(ctx, principalOf(req).accountId, recipientBody.parse(req.body ?? {}))));
  app.post<{ Params: { id: string } }>('/v1/me/alerts/recipients/:id/channels', async (req, reply) => reply.status(201).send(await addChannel(ctx, principalOf(req).accountId, uuidParam(req.params.id), channelBody.parse(req.body ?? {}))));
  app.patch<{ Params: { id: string; channelId: string } }>('/v1/me/alerts/recipients/:id/channels/:channelId', async (req) => updateChannel(ctx, principalOf(req).accountId, uuidParam(req.params.id), channelIdParam(req.params.channelId), channelPatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string; channelId: string } }>('/v1/me/alerts/recipients/:id/channels/:channelId', async (req, reply) => {
    await deleteChannel(ctx, principalOf(req).accountId, uuidParam(req.params.id), channelIdParam(req.params.channelId));
    return reply.status(204).send();
  });
  // telefon opiekuna (plan-mobile.md B8): kod dla odbiorcy, który ten wpisze w aplikacji („Mam kod od rodziny”); kod tylko w tej odpowiedzi, nigdy w logu
  app.post<{ Params: { id: string } }>('/v1/me/alerts/recipients/:id/app-pairing', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return reply.status(201).send(await issuePairingCode(ctx, principalOf(req).accountId, uuidParam(req.params.id)));
  });
  app.delete<{ Params: { id: string } }>('/v1/me/alerts/recipients/:id/app-pairing', async (req, reply) => {
    await cancelPairingCode(ctx, principalOf(req).accountId, uuidParam(req.params.id));
    return reply.status(204).send();
  });
  // potwierdzenie adresu odbiorcy (AUD-006): kod z SMS-a i ponowne wysłanie linku / kodu; ostry limit per sesja (jak checkout) obok limitów w serwisie
  // (5 błędnych kodów = blokada kodu; prośba najwyżej raz na minutę na kanał, 5 na dobę na adres, 30 na dobę na konto)
  const strict = { config: { rateLimit: { max: ctx.config.rateLimit.authMax, timeWindow: ctx.config.rateLimit.strictWindow } } };
  app.post<{ Params: { id: string; channelId: string } }>('/v1/me/alerts/recipients/:id/channels/:channelId/verify', strict, async (req) =>
    verifyChannelCode(ctx, principalOf(req).accountId, uuidParam(req.params.id), channelIdParam(req.params.channelId), verifyCodeBody.parse(req.body ?? {}).code));
  app.post<{ Params: { id: string; channelId: string } }>('/v1/me/alerts/recipients/:id/channels/:channelId/resend', strict, async (req, reply) =>
    reply.status(202).send(await resendChannelVerification(ctx, principalOf(req).accountId, uuidParam(req.params.id), channelIdParam(req.params.channelId))));
  // Tryby (Opieka › Tryby): progi alarmów low i high osoby na czas sportu, choroby, nocy. Funkcja screen_modes sprawdzana w serwisie.
  app.get('/v1/me/modes', async (req) => getModes(ctx, principalOf(req).accountId, subOf(req.query)));
  app.post('/v1/me/modes', async (req, reply) => reply.status(201).send(await createMode(ctx, principalOf(req).accountId, subOf(req.query), modeBody.parse(req.body ?? {}))));
  app.post('/v1/me/modes/deactivate', async (req) => deactivateMode(ctx, principalOf(req).accountId, subOf(req.query)));
  app.put<{ Params: { id: string } }>('/v1/me/modes/:id', async (req) => updateMode(ctx, principalOf(req).accountId, subOf(req.query), req.params.id, modeBody.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/modes/:id', async (req) => deleteMode(ctx, principalOf(req).accountId, subOf(req.query), req.params.id));
  app.post<{ Params: { id: string } }>('/v1/me/modes/:id/activate', async (req) => activateMode(ctx, principalOf(req).accountId, subOf(req.query), req.params.id, activateBody.parse(req.body ?? {})));
  app.patch<{ Params: { id: string } }>('/v1/me/alerts/recipients/:id', async (req) => updateRecipient(ctx, principalOf(req).accountId, uuidParam(req.params.id), recipientPatch.parse(req.body ?? {})));
  app.delete<{ Params: { id: string } }>('/v1/me/alerts/recipients/:id', async (req, reply) => {
    await deleteRecipient(ctx, principalOf(req).accountId, uuidParam(req.params.id));
    return reply.status(204).send();
  });

  app.get('/v1/me/instance/preferences', async (req) => getPrefs(ctx, principalOf(req).accountId, subOf(req.query)));
  app.put('/v1/me/instance/preferences', async (req) => updatePrefs(ctx, principalOf(req).accountId, subOf(req.query), prefsBody.parse(req.body ?? {})));
  // terapia z Nightscouta i pętli: profil, stan pętli, dawki dzienne (bolus, baza, TDD, węglowodany)
  app.get('/v1/me/therapy', async (req) => getTherapy(ctx, principalOf(req).accountId, therapyQuery.parse(req.query ?? {})));
  app.put('/v1/me/therapy/profile', async (req) => updateProfile(ctx, principalOf(req).accountId, subOf(req.query), profileBody.parse(req.body ?? {})));

  // pytania do lekarza (przygotowanie do wizyty); sam odczyt pytań, bez Raportów: osoba bez ekranu widzi je tylko do odczytu i usuwa wybrane
  app.get('/v1/me/visit-questions', async (req) => listVisitQuestions(ctx, principalOf(req).accountId, subOf(req.query)));
  app.post('/v1/me/visit-questions', async (req, reply) => {
    const q = await addQuestion(ctx, principalOf(req).accountId, subOf(req.query), questionBody.parse(req.body ?? {}).text);
    return reply.status(201).send(q);
  });
  app.patch<{ Params: { id: string } }>('/v1/me/visit-questions/:id', async (req) => setQuestionDone(ctx, principalOf(req).accountId, req.params.id, questionPatch.parse(req.body ?? {}).done));
  app.delete<{ Params: { id: string } }>('/v1/me/visit-questions/:id', async (req, reply) => {
    await deleteQuestion(ctx, principalOf(req).accountId, req.params.id);
    return reply.status(204).send();
  });

  // Pierwsze kroki (lista startowa): stan wyliczony z prawdziwych danych, ukrycie i pomijanie, alarm „brak danych” jednym kliknięciem
  app.get('/v1/me/onboarding', async (req) => onboardingView(ctx, principalOf(req).accountId));
  app.put('/v1/me/onboarding', async (req) => updateOnboarding(ctx, principalOf(req).accountId, onboardingBody.parse(req.body ?? {})));
  app.post('/v1/me/onboarding/no-data-alarm', async (req) => enableNoDataAlarm(ctx, principalOf(req).accountId));

  // Powiadomienia push w przeglądarce: subskrypcja tego urządzenia (klucz publiczny VAPID w GET /v1/me/onboarding → pushPublicKey)
  app.put('/v1/me/push-subscriptions', async (req) => savePushSubscription(ctx, principalOf(req).accountId, pushSubscriptionBody.parse(req.body ?? {})));
  // telefony z aplikacją mobilną (panel › Powiadomienia › Odbiorcy i kanały): lista, test pushu, odłączenie
  app.get('/v1/me/devices', async (req) => listAppDevices(ctx, principalOf(req).accountId));
  app.post<{ Params: { id: string } }>('/v1/me/devices/:id/test', async (req, reply) =>
    reply.status(202).send(await requestAppDeviceTest(ctx, principalOf(req).accountId, deviceIdParam(req.params.id))));
  app.delete<{ Params: { id: string } }>('/v1/me/devices/:id', async (req, reply) => {
    await revokeAppDevice(ctx, principalOf(req).accountId, deviceIdParam(req.params.id));
    return reply.status(204).send();
  });
  app.delete('/v1/me/push-subscriptions', async (req, reply) => {
    await deletePushSubscription(ctx, principalOf(req).accountId, pushUnsubscribeBody.parse(req.body ?? {}).endpoint);
    return reply.status(204).send();
  });
  // podgląd prognozy AI (eksperyment, services/ml-preview.ts): tylko właściciel konta (telefony opiekunów nie mają /v1/me*), bez alarmów
  app.get('/v1/me/ml-preview', async (req) => getMlPreview(ctx, principalOf(req).accountId));
  app.put<{ Params: { id: string } }>('/v1/me/ml-preview/:id', async (req) =>
    setMlPreview(ctx, principalOf(req).accountId, subscriptionIdParam(req.params.id), mlPreviewBody.parse(req.body ?? {}).enabled));
}
