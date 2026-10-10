import type { FastifyInstance, onSendHookHandler } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { countryHint } from '../../domain/country.js';
import { registrationLocale } from '../../i18n/locale-prefs.js';
import { billingCapabilities, joinWaitlist, publicPlans, publicStatus, subdomainAvailability } from '../../services/customer.js';
import { listPaymentMethods } from '../../services/payment-methods.js';
import { checkPromo, promoCheckBody } from '../../services/promo.js';
import { icePublicView } from '../../services/ice.js';
import { teacherView } from '../../services/school.js';
import { sharedView } from '../../services/share.js';
import { systemVersion } from '../../system-version.js';
import { actWithToken, appReceipt, appReceiptBody } from '../../services/alerts.js';
import { actBody, channelTokenBody } from '../../services/alert-channels.js';
import { confirmChannelEmail, unsubscribeChannel } from '../../services/alert-verify.js';
import { paymentMethodsQuery, plansQuery, subdomainParam, waitlistBody } from '../schemas.js';
import { ipKey } from '../rate-budgets.js';

/** jeden Referrer-Policy także na 429 z limitera (onRequest, zanim handler ustawi nagłówek); nie dokłada drugiego, gdy handler już go ma */
const referrerNoReferrer: onSendHookHandler = (_req, reply, payload, done) => {
  if (!reply.hasHeader('referrer-policy')) reply.header('referrer-policy', 'no-referrer');
  done(null, payload);
};

/** nagłówek może przyjść jako lista (powtórzony); liczy się pierwsza wartość */
const headerOf = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h);

export async function registerPublicRoutes(app: FastifyInstance, ctx: Ctx) {
  // Publiczne GET z cache 5 min (P4): ten sam wynik dla każdego przy tych samych nagłówkach; liczone tylko do globalnego limitu per IP.
  app.get('/v1/plans', async (req, reply) => {
    const q = plansQuery.parse(req.query ?? {});
    const country = req.headers['cf-ipcountry'];
    const lang = req.headers['accept-language'];
    reply.header('cache-control', 'public, max-age=300');
    reply.header('vary', 'Accept-Language, CF-IPCountry');
    return publicPlans(ctx, {
      currency: q.currency,
      country: Array.isArray(country) ? country[0] : country,
      acceptLanguage: Array.isArray(lang) ? lang[0] : lang,
    });
  });
  // Podpowiedź kraju do formularza zamówienia: CF-IPCountry, potem region z Accept-Language. Nic nie jest zapisywane; no-store, bo odpowiedź zależy od pytającego.
  app.get('/v1/country/hint', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return countryHint({ cfIpCountry: headerOf(req.headers['cf-ipcountry']), acceptLanguage: headerOf(req.headers['accept-language']) });
  });
  app.get('/v1/billing/capabilities', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300'); // zależy od configu, nie od użytkownika
    return await billingCapabilities(ctx);
  });
  app.get('/v1/payment-methods', async (req, reply) => {
    const q = paymentMethodsQuery.parse(req.query);
    reply.header('cache-control', 'public, max-age=300');
    return listPaymentMethods(ctx, q.currency);
  });
  app.get('/v1/status', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=30'); // ten sam wynik dla każdego (bez sesji i danych klientów)
    return publicStatus(ctx);
  });
  // Publiczny numer wersji: bez sesji, bez CSRF, ten sam globalny limit co /v1/status (bez zaostrzenia).
  app.get('/v1/version', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return systemVersion(ctx.config);
  });
  app.get('/v1/subdomain/:name/available', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req) => {
    const { name } = subdomainParam.parse(req.params);
    return subdomainAvailability(ctx, name);
  });
  // kod promocyjny: podgląd ceny w zamówieniu (przed rejestracją); „raz na konto” sprawdza checkout
  app.post('/v1/promo/check', { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req) => checkPromo(ctx, null, promoCheckBody.parse(req.body ?? {})));
  // Alarmy: „Zajmuję się” / „Drzemka” / „Cofnij” z przycisku push albo linku w e-mailu (token kanału odbiorcy – bez logowania, odbiorca nie musi mieć konta)
  app.post('/v1/alerts/act', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return actWithToken(ctx, actBody.parse(req.body ?? {}));
  });
  // Telefon z aplikacją potwierdza odbiór alarmu zaraz po przyjściu (usługa Firebase w aplikacji, także przy zamkniętej: bez sesji, token akcji z treści alarmu)
  app.post('/v1/app/receipt', { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req, reply) => {
    await appReceipt(ctx, appReceiptBody.parse(req.body ?? {}));
    return reply.status(204).send();
  });
  // Odbiorca alarmów potwierdza swój adres linkiem z maila (AUD-006; jednorazowy token, bez logowania – odbiorca nie musi mieć konta)
  app.post('/v1/alerts/confirm', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return confirmChannelEmail(ctx, channelTokenBody.parse(req.body ?? {}).token);
  });
  // Wypis z maila alarmu (AUD-006): strona z linku (JSON { token }) i one-click klienta poczty z nagłówka List-Unsubscribe (RFC 8058: POST formularza
  // `List-Unsubscribe=One-Click` na adres z tokenem w zapytaniu; parser formularza przepuszcza tę jedną trasę)
  app.post('/v1/alerts/unsubscribe', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = (req.query ?? {}) as Record<string, unknown>;
    const token = typeof q.token === 'string' ? q.token : channelTokenBody.parse(typeof req.body === 'object' && req.body ? req.body : {}).token;
    return unsubscribeChannel(ctx, token);
  });
  // Pakiet szkolny: widok nauczycielki po linku od rodzica (bez logowania, odświeżany co minutę)
  app.get<{ Params: { token: string } }>('/v1/school/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } }, onSend: referrerNoReferrer }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex').header('referrer-policy', 'no-referrer');
    return teacherView(ctx, req.params.token);
  });
  // Karta ICE: widok awaryjny po linku od właściciela (bez logowania). Tylko pola oznaczone jako publiczne; 404 jednakowy dla nieznanego i wyłączonego linku.
  app.get<{ Params: { token: string } }>('/v1/ice/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } }, onSend: referrerNoReferrer }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex').header('referrer-policy', 'no-referrer');
    return icePublicView(ctx, req.params.token);
  });
  // Udostępnianie: widok linku tylko do odczytu (PIN w nagłówku X-Share-Pin, nigdy w URL-u)
  app.get<{ Params: { token: string } }>('/v1/share/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } }, onSend: referrerNoReferrer }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex').header('referrer-policy', 'no-referrer');
    const pin = req.headers['x-share-pin'];
    return sharedView(ctx, req.params.token, typeof pin === 'string' ? pin : undefined);
  });
  app.post('/v1/waitlist', { config: { rateLimit: { max: 5, timeWindow: '1 minute', keyGenerator: ipKey } } }, async (req, reply) => {
    const b = waitlistBody.parse(req.body);
    const locale = registrationLocale({ locale: b.locale, country: b.country, acceptLanguage: req.headers['accept-language'] });
    return reply.status(202).send(await joinWaitlist(ctx, { ...b, locale }));
  });
}
