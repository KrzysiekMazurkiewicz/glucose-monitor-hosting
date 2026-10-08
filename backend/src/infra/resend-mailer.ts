import { createHash } from 'node:crypto';
import { DEFAULT_BRAND, DEFAULT_CONTACT_DOMAIN, contactAddresses, productUserAgent } from '../config.js';
import type { Mailer, OutgoingEmail } from '../ports.js';
import { renderMail } from './mail-templates.js';

export const RESEND_API_URL = 'https://api.resend.com/emails';

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Mailer przez API Resend (POST https://api.resend.com/emails) – bez nowych zależności (fetch). Klucz tylko z env (RESEND_API_KEY), trzymany w polu prywatnym,
 * nie trafia do komunikatów błędów ani logów (logujemy tylko skrót adresata, szablon i id wiadomości z Resend).
 * Błąd (sieć, timeout, HTTP != 2xx) => wyjątek: outbox ponowi wysyłkę (maks. 5 prób, potem `failed`). `Idempotency-Key` = klucz outboxu, więc ponowienie po
 * niepewnym wyniku nie wyśle dwóch maili.
 * NIE było uruchamiane z prawdziwym kluczem (testy: podstawiony fetch). Domena nadawcy musi być zweryfikowana w Resend.
 */
export class ResendMailer implements Mailer {
  #apiKey: string;
  constructor(
    apiKey: string,
    private from: string,
    private o: { fetchImpl?: FetchLike; log?: (obj: unknown, msg?: string) => void; timeoutMs?: number; apiUrl?: string; replyTo?: string; brand?: string; userAgent?: string } = {},
  ) {
    if (!apiKey) throw new Error('ResendMailer requires an API key');
    this.#apiKey = apiKey;
  }
  toJSON() { return { type: 'ResendMailer', from: this.from }; } // klucz nie wycieknie przez JSON.stringify(ctx)

  async send(m: OutgoingEmail): Promise<void> {
    const brand = this.o.brand ?? DEFAULT_BRAND;
    const mail = renderMail(m, brand);
    const replyTo = this.o.replyTo ?? contactAddresses(DEFAULT_CONTACT_DOMAIN).support;
    const userAgent = this.o.userAgent ?? productUserAgent(brand, 'orchestrator');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 10_000);
    const doFetch: FetchLike = this.o.fetchImpl ?? ((url, init) => fetch(url, init));
    let res: { ok: boolean; status: number; text(): Promise<string> };
    try {
      res = await doFetch(this.o.apiUrl ?? RESEND_API_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          'content-type': 'application/json',
          'user-agent': userAgent,
          ...(m.idempotencyKey ? { 'idempotency-key': m.idempotencyKey.slice(0, 256) } : {}),
        },
        body: JSON.stringify({ from: this.from, to: [m.to], reply_to: replyTo, subject: mail.subject, html: mail.html, text: mail.text, ...(mail.headers ? { headers: mail.headers } : {}) }),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new Error(`resend: request failed (${this.clean((e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message)})`);
    } finally {
      clearTimeout(timer);
    }
    const body = await res.text().catch(() => '');
    if (!res.ok) {
      let msg = '';
      try { const j = JSON.parse(body); msg = String(j.message ?? j.name ?? ''); } catch { /* nie-JSON */ }
      throw new Error(`resend: HTTP ${res.status}${msg ? ` ${this.clean(msg)}` : ''}`);
    }
    let id: string | undefined;
    try { id = JSON.parse(body).id; } catch { /* brak id nie jest błędem */ }
    this.o.log?.({ toRef: createHash('sha256').update(m.to.trim().toLowerCase()).digest('hex').slice(0, 10), template: m.template, resendId: id }, 'mail sent (resend)');
  }

  /** Komunikat błędu bez klucza i bez długich treści. */
  private clean(s: string): string {
    return s.split(this.#apiKey).join('[REDACTED]').replace(/\bre_[A-Za-z0-9_]{16,}/g, '[REDACTED]').slice(0, 200);
  }
}
