import type { PushSender, PushSendResult, PushSubscription } from '../ports.js';

/** Atrapa usługi push: zapamiętuje wysłane (payload jako obiekt); `gone` = subskrypcja wygasła (404/410), `failing` = błąd chwilowy. */
export class FakePushSender implements PushSender {
  readonly sent: { endpoint: string; payload: any; ttlSec?: number; urgency?: string }[] = [];
  readonly gone = new Set<string>();
  readonly failing = new Set<string>();

  async send(sub: PushSubscription, payload: string, opts: { ttlSec?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}): Promise<PushSendResult> {
    if (this.gone.has(sub.endpoint)) return { ok: false, error: 'gone' };
    if (this.failing.has(sub.endpoint)) return { ok: false, error: 'failed' };
    let parsed: any = payload;
    try { parsed = JSON.parse(payload); } catch { /* tekst */ }
    this.sent.push({ endpoint: sub.endpoint, payload: parsed, ...(opts.ttlSec !== undefined ? { ttlSec: opts.ttlSec } : {}), ...(opts.urgency ? { urgency: opts.urgency } : {}) });
    return { ok: true };
  }
}
