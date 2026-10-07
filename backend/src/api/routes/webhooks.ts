import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { ingestWebhook } from '../../services/webhooks.js';
import { ProblemError } from '../../services/errors.js';
import { handleSmsInbound, handleSmsStatus } from '../../services/alerts.js';
import { parseForm, twilioSignatureValid } from '../../infra/twilio.js';

export async function registerWebhookRoutes(app: FastifyInstance, ctx: Ctx) {
  // Jedyny endpoint webhooków płatności. Odpowiada szybko: podpis -> zapis -> enqueue -> 200. Przetwarzanie w workerze.
  app.post('/v1/webhooks/stripe', { config: { rateLimit: false } }, async (req, reply) => {
    const raw: Buffer | undefined = (req as any).rawBody;
    if (!raw || raw.length === 0) throw new ProblemError(400, 'empty_body', 'Empty body');
    const sig = req.headers['stripe-signature'];
    const res = await ingestWebhook(ctx, raw, Array.isArray(sig) ? sig[0] : sig);
    if (res.kind === 'bad_signature') throw new ProblemError(400, 'invalid_signature', 'Webhook signature verification failed');
    if (res.kind === 'bad_payload') throw new ProblemError(400, 'invalid_payload', 'Malformed event');
    return reply.status(200).send({ received: true, duplicate: res.kind === 'duplicate' });
  });

  /**
   * Webhooki Twilio (SMS): ciało application/x-www-form-urlencoded, podpis X-Twilio-Signature liczony z pełnego publicznego adresu
   * (PUBLIC_API_URL + ścieżka) i parametrów. Zły podpis albo brak tokenu = 400 (nic nie zapisujemy). Odpowiedź: pusty TwiML
   * (żadnego SMS-a zwrotnego – potwierdzenie idzie pozostałymi kanałami rodziny).
   */
  const twilio = async (req: any, path: string): Promise<Record<string, string>> => {
    const raw: Buffer | string | undefined = (req as any).rawBody ?? req.body;
    const params = parseForm(typeof raw === 'string' ? raw : raw ? raw.toString('utf8') : '');
    const sig = req.headers['x-twilio-signature'];
    const url = `${ctx.config.publicApiUrl}${path}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`;
    if (!twilioSignatureValid(ctx.config.sms.authToken, url, params, Array.isArray(sig) ? sig[0] : sig)) throw new ProblemError(400, 'invalid_signature', 'Webhook signature verification failed');
    return params;
  };
  app.post('/v1/webhooks/twilio/sms', { config: { rateLimit: false } }, async (req, reply) => {
    const p = await twilio(req, '/v1/webhooks/twilio/sms');
    const r = await handleSmsInbound(ctx, { sid: p.MessageSid ?? p.SmsSid ?? '', from: p.From ?? '', body: p.Body ?? '' });
    req.log.info({ handled: r.handled }, 'twilio inbound sms');
    // odpowiedź SMS-em tylko gdy jest co powiedzieć (np. „Ten alarm już minął”); Twilio wysyła <Message> na numer nadawcy
    const message = r.reply ? `<Message>${r.reply.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</Message>` : '';
    return reply.status(200).type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${message}</Response>`);
  });
  app.post('/v1/webhooks/twilio/status', { config: { rateLimit: false } }, async (req, reply) => {
    const p = await twilio(req, '/v1/webhooks/twilio/status');
    await handleSmsStatus(ctx, { sid: p.MessageSid ?? p.SmsSid ?? '', status: p.MessageStatus ?? p.SmsStatus ?? '', errorCode: p.ErrorCode ?? null, price: p.Price ?? null, priceUnit: p.PriceUnit ?? null });
    return reply.status(204).send();
  });
}
