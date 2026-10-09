import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMail } from '../../src/infra/mail-templates.js';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { createHarness, placeOrder, type Harness } from '../helpers/harness.js';

/*
 * PR-19 (AUD-020): sprawa płatnicza, która czeka na człowieka, nie może leżeć niezauważona, gdy nikt nie otwiera panelu. Orchestrator wysyła
 * właścicielowi (OPS_ALERT_EMAIL, inaczej BACKUP_ALERT_EMAIL) dzienny mail z LICZBĄ otwartych spraw: zdarzenia manual_review i failed,
 * subskrypcje z nieudanym tworzeniem, nieudane zlecenia do dostawcy płatności. Raz na dobę (stan w bazie), nic przy zerze, bez danych klientów.
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const MIN = 60_000;
const HOUR = 60 * MIN;
const OPS = 'ops@example.test';
const BACKUP = 'backup@example.test';
const tick = (hh: Harness) => runMaintenanceTick(hh.ctx);

interface DigestPayload { locale: string; total: number; items: { key: string; count: number }[]; panelUrl: string }
interface Cases { review?: number; failed?: number; provisioning?: number; cancellations?: number }
/** wymyślone sprawy: zdarzenia bez treści, jedna subskrypcja `failed` i jedno nieudane zlecenie do dostawcy (termin daleko, żeby pętla go nie wykonała) */
async function openCases(hh: Harness, c: Cases): Promise<{ email: string; subdomain: string }[]> {
  const ev = (status: string, i: number) => hh.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', $1, 'invoice.paid', '{}', $2, $3)`, [`evt_${status}_${i}_${Math.random().toString(36).slice(2, 8)}`, hh.clock.now(), status]);
  for (let i = 0; i < (c.review ?? 0); i++) await ev('manual_review', i);
  for (let i = 0; i < (c.failed ?? 0); i++) await ev('failed', i);
  const persons: { email: string; subdomain: string }[] = [];
  for (let i = 0; i < (c.provisioning ?? 0); i++) {
    const o = await placeOrder(hh);
    await hh.ctx.db.query(`UPDATE subscriptions SET status='failed' WHERE id=$1`, [o.subscriptionId]);
    persons.push({ email: o.email, subdomain: o.subdomain });
  }
  for (let i = 0; i < (c.cancellations ?? 0); i++) {
    const o = await placeOrder(hh);
    await hh.ctx.db.query(
      `INSERT INTO provider_cancellations(subscription_id, provider_sub_id, action, reason, status, attempts, next_attempt_at, created_at) VALUES ($1, $2, 'cancel', 'purge_gdpr', 'failed', 5, now() + interval '3650 days', now())`,
      [o.subscriptionId, `sub_dead_${i}`],
    );
    persons.push({ email: o.email, subdomain: o.subdomain });
  }
  return persons;
}
const digests = async (hh: Harness) =>
  (await hh.ctx.db.query(`SELECT to_email, template, payload, dedupe_key FROM email_outbox WHERE template='ops_attention_digest' ORDER BY id`)).rows as { to_email: string; template: string; payload: DigestPayload; dedupe_key: string }[];
const state = async (hh: Harness) => (await hh.ctx.db.query(`SELECT value FROM admin_settings WHERE key='attention_digest'`)).rows[0]?.value as { lastCheckedAt?: string; lastSentAt?: string | null } | undefined;
const ALL: Cases = { review: 2, failed: 1, provisioning: 1, cancellations: 1 };
const COUNTS = [{ key: 'manualReview', count: 2 }, { key: 'failedWebhooks', count: 1 }, { key: 'failedProvisioning', count: 1 }, { key: 'failedCancellations', count: 1 }, { key: 'reconcileFailed', count: 0 }];

describe('dzienny mail o sprawach płatniczych czekających na człowieka', () => {
  it('raz na dobę: pierwszy tick wysyła, kolejne w ciągu doby nie, po dobie idzie drugi; mail leci przez outbox w tym samym ticku', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    await openCases(h, ALL);
    const first = await tick(h);
    expect(first.errors.filter((e) => e.startsWith('attentionDigest'))).toEqual([]);
    expect(first.attentionDigest).toMatchObject({ sent: 1, reason: 'sent', total: 5 });
    let mails = await digests(h);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to_email: OPS, template: 'ops_attention_digest', payload: { locale: 'pl', total: 5, items: COUNTS } });
    expect(h.mailer.sent.filter((m) => m.template === 'ops_attention_digest')).toHaveLength(1); // wyszedł do dostawcy poczty w tym samym ticku
    expect((await state(h))?.lastSentAt).toBe(h.clock.now().toISOString());

    h.clock.advance(MIN);
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0, reason: 'cooldown' });
    h.clock.advance(24 * HOUR - 2 * MIN); // 23 h 59 min od maila
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0, reason: 'cooldown' });
    expect(await digests(h)).toHaveLength(1);

    h.clock.advance(2 * MIN); // 24 h 01 min
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 1, reason: 'sent', total: 5 });
    mails = await digests(h);
    expect(mails).toHaveLength(2);
    expect(mails[1]!.dedupe_key).not.toBe(mails[0]!.dedupe_key);
  });

  it('zero otwartych spraw: mail nie idzie; sprawa, która się pojawi, dostaje mail przy najbliższym sprawdzeniu; rozwiązane sprawy nie dają kolejnego', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0, reason: 'none', total: 0 });
    expect(await digests(h)).toHaveLength(0);
    expect((await state(h))?.lastSentAt ?? null).toBeNull();
    // przetworzone i zignorowane zdarzenia to nie sprawy
    await h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', 'evt_ok', 'invoice.paid', '{}', now(), 'processed'), ('stripe', 'evt_ign', 'x', '{}', now(), 'ignored'), ('stripe', 'evt_rej', 'x', '{}', now(), 'rejected')`);
    h.clock.advance(HOUR);
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0, reason: 'none' });

    await openCases(h, { review: 1 });
    h.clock.advance(HOUR);
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 1, reason: 'sent', total: 1 });
    expect((await digests(h))[0]!.payload.items).toEqual([{ key: 'manualReview', count: 1 }, { key: 'failedWebhooks', count: 0 }, { key: 'failedProvisioning', count: 0 }, { key: 'failedCancellations', count: 0 }, { key: 'reconcileFailed', count: 0 }]);

    // sprawa rozwiązana przed końcem doby: po dobie nic nie idzie
    await h.ctx.db.query(`UPDATE webhook_events SET status='processed' WHERE status='manual_review'`);
    h.clock.advance(25 * HOUR);
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0, reason: 'none', total: 0 });
    expect(await digests(h)).toHaveLength(1);
  });

  it('dwa ticki naraz i restart orchestratora nie wysyłają dwóch maili (stan w bazie, nie w pamięci)', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    await openCases(h, ALL);
    const reports = await Promise.all([tick(h), tick(h), tick(h)]);
    expect(reports.filter((r) => r.attentionDigest?.sent === 1)).toHaveLength(1);
    expect(await digests(h)).toHaveLength(1);

    // „restart”: nowy proces to nowy obiekt kontekstu na tej samej bazie, bez żadnej pamięci o poprzednim
    h.clock.advance(MIN);
    const restarted = { ...h.ctx };
    expect((await runMaintenanceTick(restarted)).attentionDigest).toMatchObject({ sent: 0, reason: 'cooldown' });
    expect(await digests(h)).toHaveLength(1);

    // nawet utrata wiersza stanu nie da drugiego maila tego samego dnia (klucz outboxu to data UTC)
    await h.ctx.db.query(`DELETE FROM admin_settings WHERE key='attention_digest'`);
    h.clock.advance(MIN);
    expect((await tick(h)).attentionDigest).toMatchObject({ sent: 0 });
    expect(await digests(h)).toHaveLength(1);
    expect((await state(h))?.lastSentAt).toBeTruthy(); // stan odtworzony, więc dalej obowiązuje doba
  });

  it('w mailu są tylko liczby i link do panelu: bez adresów e-mail, subdomen i imion klientów', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    const persons = await openCases(h, ALL);
    expect(persons).toHaveLength(2);
    await tick(h);
    const [mail] = await digests(h);
    expect(Object.keys(mail!.payload).sort()).toEqual(['items', 'locale', 'panelUrl', 'total']);
    for (const it of mail!.payload.items) expect(Object.keys(it).sort()).toEqual(['count', 'key']);
    expect(mail!.payload.panelUrl).toBe(`${h.config.appUrl.replace(/\/$/, '')}/admin`);
    for (const locale of ['pl', 'en']) {
      const m = renderMail({ template: mail!.template, payload: { ...mail!.payload, locale } });
      const all = `${m.subject}\n${m.text}\n${m.html}`;
      expect(m.subject).toContain('5');
      expect(m.text).toContain(mail!.payload.panelUrl);
      for (const p of persons) for (const secret of [p.email, p.subdomain]) expect(all).not.toContain(secret);
      expect(all).not.toContain(OPS);
      expect(m.text.split('— ')[0]).not.toMatch(/@/);
    }
    for (const p of persons) for (const secret of [p.email, p.subdomain]) expect(JSON.stringify(mail!.payload)).not.toContain(secret);
  });

  it('adres: OPS_ALERT_EMAIL, inaczej BACKUP_ALERT_EMAIL; bez żadnego mail nie idzie, jest ostrzeżenie z liczbami i brak błędu zadania', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS, BACKUP_ALERT_EMAIL: BACKUP } });
    await openCases(h, { review: 1 });
    await tick(h);
    expect((await digests(h)).map((m) => m.to_email)).toEqual([OPS]);
    await h.close();

    h = await createHarness({ env: { BACKUP_ALERT_EMAIL: BACKUP } });
    await openCases(h, { failed: 1 });
    await tick(h);
    expect((await digests(h)).map((m) => m.to_email)).toEqual([BACKUP]);
    await h.close();

    h = await createHarness();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    h.ctx.log = log;
    await openCases(h, { review: 3 });
    const rep = await tick(h);
    expect(rep.attentionDigest).toMatchObject({ sent: 0, reason: 'no_address', total: 3 });
    expect(rep.errors.filter((e) => e.startsWith('attentionDigest'))).toEqual([]); // brak adresu to ostrzeżenie, nie błąd zadania
    expect(await digests(h)).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith({ task: 'attentionDigest', total: 3 }, expect.stringContaining('OPS_ALERT_EMAIL'));
    // sprawdzenie nie powtarza się co tick (bez zalewu ostrzeżeń)
    h.clock.advance(MIN);
    expect((await tick(h)).attentionDigest).toMatchObject({ reason: 'interval' });
    expect(log.warn.mock.calls.filter((c) => c[0]?.task === 'attentionDigest')).toHaveLength(1);
  });
});
