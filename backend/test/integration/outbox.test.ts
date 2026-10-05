import { afterEach, describe, expect, it } from 'vitest';
import type { OutgoingEmail } from '../../src/ports.js';
import { OUTBOX_MAX_ATTEMPTS, OUTBOX_SENDING_TIMEOUT_MS, enqueueEmail, flushOutbox } from '../../src/services/outbox.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const row = async (id: number) => (await h!.ctx.db.query('SELECT * FROM email_outbox WHERE id=$1', [id])).rows[0];
async function enqueue(n = 1): Promise<number[]> {
  for (let i = 0; i < n; i++) await enqueueEmail(h!.ctx.db, h!.clock.now(), { to: `o${i}@example.test`, template: 'renewal_reminder', payload: { i } });
  return (await h!.ctx.db.query('SELECT id FROM email_outbox ORDER BY id')).rows.map((r) => r.id as number);
}

describe('outbox: zajęcie wiersza, wysyłka poza transakcją, backoff, odzyskanie porzuconych', () => {
  it('dedupePrefix (test z panelu) wysyła tylko e-maile tego alarmu: `alert:12` i `alert:12:<kanał>`, nie `alert:123`', async () => {
    h = await createHarness();
    for (const [i, key] of ['alert:12', 'alert:12:7c0a1ce8-1111-4222-8333-444444444444', 'alert:123', 'alert:1234:7c0a1ce8-1111-4222-8333-444444444444', 'alert:9'].entries()) {
      await enqueueEmail(h.ctx.db, h.clock.now(), { to: `p${i}@example.test`, template: 'renewal_reminder', payload: { i }, dedupeKey: key });
    }
    expect(await flushOutbox(h.ctx, 10, { dedupePrefix: 'alert:12' })).toEqual({ sent: 2, failed: 0 });
    const sent = (await h.ctx.db.query(`SELECT dedupe_key FROM email_outbox WHERE status='sent' ORDER BY id`)).rows.map((r) => r.dedupe_key);
    expect(sent).toEqual(['alert:12', 'alert:12:7c0a1ce8-1111-4222-8333-444444444444']);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE status='pending'`)).rows[0].n).toBe(3);
  });

  it('w trakcie send() wiersz jest `sending` i NIE jest zablokowany (żadna transakcja nie trzyma blokad na czas HTTP)', async () => {
    h = await createHarness();
    const ids = await enqueue(3);
    const seen: { status: string; lockFree: boolean }[] = [];
    h.ctx.mailer = {
      async send(m: OutgoingEmail) {
        const id = Number(m.idempotencyKey!.replace('outbox-', ''));
        const lockFree = await h!.ctx.db.query('SELECT 1 FROM email_outbox WHERE id=$1 FOR UPDATE NOWAIT', [id]).then(() => true, () => false);
        seen.push({ status: (await row(id)).status, lockFree });
      },
    };
    expect(await flushOutbox(h.ctx)).toEqual({ sent: 3, failed: 0 });
    expect(seen).toEqual(ids.map(() => ({ status: 'sending', lockFree: true })));
    for (const id of ids) expect(await row(id)).toMatchObject({ status: 'sent', attempts: 1, claimed_at: null });
  });

  it('błąd dostawcy: pierwsze ponowienie w następnym ticku, potem 1, 2, 4, 8, 16, 32, 60, 60 min; po 10 próbach `failed`', async () => {
    h = await createHarness();
    const [id] = await enqueue(1);
    h.mailer.failNext = 1000;
    const delays: number[] = [];
    for (let attempt = 1; attempt <= OUTBOX_MAX_ATTEMPTS; attempt++) {
      expect(await flushOutbox(h.ctx)).toEqual({ sent: 0, failed: 1 });
      const r = await row(id!);
      expect(r.attempts).toBe(attempt);
      expect(r.last_error).toBe('injected mail failure');
      if (attempt === OUTBOX_MAX_ATTEMPTS) { expect(r.status).toBe('failed'); break; }
      expect(r.status).toBe('pending');
      const wait = (r.send_after as Date).getTime() - h.clock.now().getTime();
      delays.push(wait / 60_000);
      if (wait > 0) {
        h.clock.advance(wait - 1);
        expect(await flushOutbox(h.ctx)).toEqual({ sent: 0, failed: 0 }); // przed terminem – nic
        h.clock.advance(1);
      }
    }
    expect(delays).toEqual([0, 1, 2, 4, 8, 16, 32, 60, 60]);
    h.mailer.failNext = 0;
    h.clock.advance(24 * 3_600_000);
    expect(await flushOutbox(h.ctx)).toEqual({ sent: 0, failed: 0 }); // failed nie wraca
  });

  it('wiersz porzucony w `sending` (crash po zajęciu) wraca po 10 min i idzie z tym samym kluczem `outbox-<id>`; po limicie prób – `failed`', async () => {
    h = await createHarness();
    const [a, b] = await enqueue(2);
    await h.ctx.db.query(`UPDATE email_outbox SET status='sending', claimed_at=$2, attempts=1 WHERE id=$1`, [a, h.clock.now()]);
    await h.ctx.db.query(`UPDATE email_outbox SET status='sending', claimed_at=$2, attempts=$3 WHERE id=$1`, [b, h.clock.now(), OUTBOX_MAX_ATTEMPTS]);
    h.clock.advance(OUTBOX_SENDING_TIMEOUT_MS - 1);
    expect(await flushOutbox(h.ctx)).toEqual({ sent: 0, failed: 0 });
    expect((await row(a!)).status).toBe('sending');
    h.clock.advance(2);
    expect(await flushOutbox(h.ctx)).toEqual({ sent: 1, failed: 0 });
    expect(h.mailer.sent.map((m) => m.idempotencyKey)).toEqual([`outbox-${a}`]);
    expect(await row(a!)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(await row(b!)).toMatchObject({ status: 'failed', last_error: 'interrupted while sending' });
  });

  it('równoległe flushOutbox (kilka workerów) wysyłają każdy mail dokładnie raz', async () => {
    h = await createHarness();
    const ids = await enqueue(30);
    const keys: string[] = [];
    h.ctx.mailer = { async send(m: OutgoingEmail) { await new Promise((r) => setTimeout(r, 3)); keys.push(m.idempotencyKey!); } };
    const res = await Promise.all([flushOutbox(h.ctx, 10), flushOutbox(h.ctx, 10), flushOutbox(h.ctx, 10), flushOutbox(h.ctx, 10)]);
    expect(res.reduce((n, r) => n + r.sent, 0)).toBe(30);
    expect([...keys].sort()).toEqual(ids.map((id) => `outbox-${id}`).sort());
    expect(new Set(keys).size).toBe(30);
  });
});
