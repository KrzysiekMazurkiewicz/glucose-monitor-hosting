import type { Mailer, OutgoingEmail } from '../ports.js';

/** Nic nie wysyła na zewnątrz – tylko zapamiętuje. Jedyna implementacja Mailera w tej wersji. */
export class FakeMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  failNext = 0;
  async send(m: OutgoingEmail): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('injected mail failure');
    }
    this.sent.push(m);
  }
}
