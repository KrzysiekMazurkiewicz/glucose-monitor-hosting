import { createHash } from 'node:crypto';
import type { OutgoingEmail } from '../ports.js';
import { FakeMailer } from './fake-mailer.js';

/** Mailer dev: zachowuje się jak FakeMailer, ale loguje wiadomość (w tym link magic linku), żeby dało się zalogować bez skrzynki. Nic nie wychodzi poza proces. */
export class LoggingFakeMailer extends FakeMailer {
  /** `withPayload: false` (real runtime without RESEND_API_KEY): log only template + recipient hash – the payload holds magic-link tokens, i.e. a login for anyone who can read the logs */
  constructor(private out: (obj: unknown, msg?: string) => void, private opts: { withPayload?: boolean } = {}) { super(); }
  override async send(m: OutgoingEmail): Promise<void> {
    await super.send(m);
    this.sent = this.sent.slice(-100); // bez nieograniczonego wzrostu w długo działającym procesie dev
    // Adres adresata NIE jest logowany (PII): `toRef` = skrót sha256 do korelacji; link magic-linku zostaje (to jedyna droga logowania bez skrzynki w trybie fake).
    const toRef = createHash('sha256').update(m.to.trim().toLowerCase()).digest('hex').slice(0, 10);
    this.out({ toRef, template: m.template, ...(this.opts.withPayload === false ? {} : { payload: m.payload }) }, 'dev mail (not sent)');
  }
}
