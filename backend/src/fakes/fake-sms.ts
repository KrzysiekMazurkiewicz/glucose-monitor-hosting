import type { SmsSender, SmsSendResult } from '../ports.js';

/** Atrapa Twilio: zapamiętuje SMS-y; testy psują numery na stałe (`invalid`) albo chwilowo (`failing`). */
export class FakeSmsSender implements SmsSender {
  readonly sent: { to: string; text: string; from: string; statusCallbackUrl?: string; providerRef: string }[] = [];
  readonly invalid = new Set<string>();
  readonly failing = new Set<string>();
  private n = 0;

  async send(to: string, text: string, opts: { from: string; statusCallbackUrl?: string }): Promise<SmsSendResult> {
    if (this.invalid.has(to)) return { ok: false, error: 'invalid_number' };
    if (this.failing.has(to)) return { ok: false, error: 'failed' };
    const providerRef = `SM${String(++this.n).padStart(32, '0')}`;
    this.sent.push({ to, text, from: opts.from, ...(opts.statusCallbackUrl ? { statusCallbackUrl: opts.statusCallbackUrl } : {}), providerRef });
    return { ok: true, providerRef };
  }
}
