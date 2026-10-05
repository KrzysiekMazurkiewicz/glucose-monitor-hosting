import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SmsSender, SmsSendResult } from '../ports.js';

/*
 * Twilio Programmable Messaging (https://www.twilio.com/docs/messaging/api/message-resource): POST Messages.json z Basic Auth
 * (SID:token), ciało application/x-www-form-urlencoded. Bez nowych zależności (fetch). Token nie trafia do logów ani błędów –
 * wynik to krótki kod. Kody 21211 / 21614 / 21408 (zły albo niedozwolony numer) = `invalid_number` (kanał wyłączany, bez ponowień).
 */
type Fetch = typeof fetch;
const PERMANENT = new Set([21211, 21214, 21408, 21610, 21614]);

export class HttpTwilioSms implements SmsSender {
  #auth: string;
  constructor(private readonly accountSid: string, authToken: string, private readonly f: Fetch = fetch, private readonly timeoutMs = 10_000) {
    if (!accountSid || !authToken) throw new Error('HttpTwilioSms requires the account SID and the auth token');
    this.#auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  }
  toJSON() { return { type: 'HttpTwilioSms', accountSid: this.accountSid }; } // token nie wycieknie przez JSON.stringify(ctx)

  async send(to: string, text: string, opts: { from: string; statusCallbackUrl?: string }): Promise<SmsSendResult> {
    const body = new URLSearchParams({ To: to, From: opts.from, Body: text, ...(opts.statusCallbackUrl ? { StatusCallback: opts.statusCallbackUrl } : {}) });
    try {
      const res = await this.f(`https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`, {
        method: 'POST',
        headers: { authorization: `Basic ${this.#auth}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.status >= 200 && res.status < 300 && typeof json?.sid === 'string') return { ok: true, providerRef: json.sid };
      return { ok: false, error: PERMANENT.has(Number(json?.code)) ? 'invalid_number' : 'failed' };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }
}

/**
 * Podpis webhooka Twilio (https://www.twilio.com/docs/usage/webhooks/webhooks-security): base64(HMAC-SHA1(token, url + Σ klucz+wartość
 * posortowanych parametrów POST)). `url` = pełny publiczny adres, pod który Twilio wysłało żądanie (z query stringiem, jeśli był).
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha1', authToken).update(data).digest('base64');
}

export function twilioSignatureValid(authToken: string, url: string, params: Record<string, string>, signature: string | undefined): boolean {
  if (!authToken || !signature) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** application/x-www-form-urlencoded → słownik (ostatnia wartość przy powtórzonym kluczu, jak liczy Twilio) */
export function parseForm(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}
