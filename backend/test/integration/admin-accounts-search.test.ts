/*
 * PR-20 (AUD-176, AUD-253): lista klientów w panelu admina liczona po stronie serwera. `GET /v1/admin/accounts` przyjmuje `q` (e-mail albo subdomena,
 * ILIKE z escapowaniem), `status`, `region` i `subscriptionId`, stronicuje po KONTACH i zwraca `total` oraz sumy (`counts`, `regions`) liczone w SQL jako
 * count(DISTINCT account_id). `GET /v1/admin/instances` ma `total` i nie liczy instancji usuniętych, `GET /v1/admin/activity` nie ma limitu 500 subskrypcji.
 *
 * Dane syntetyczne: konto nr N to `kontoNNN@example.test` (subdomena `kontoNNN`). Numeracja idzie od NAJNOWSZEGO (lista admina jest od najnowszych), więc konta
 * o dużych numerach leżą poza pierwszymi 200 wierszami, czyli tam, gdzie dotąd panel ich nie widział.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { ACCOUNT_STATUS_KEYS } from '../../src/services/admin.js';
import { createHarness, type Harness } from '../helpers/harness.js';
import { registerHost } from '../helpers/servers.js';

let h: Harness;
let admin: { id: string; token: string };
beforeEach(async () => {
  h = await createHarness();
  admin = await makeAdmin();
});
afterEach(async () => { await h.close(); });

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

const nr = (n: number) => String(n).padStart(3, '0');
const emailOfNr = (n: number) => `konto${nr(n)}@example.test`;

/** `n` klientów z jedną opłaconą subskrypcją i jedną działającą instancją; konto nr 1 jest najnowsze, nr n najstarsze */
async function seedClients(n: number): Promise<void> {
  const db = h.ctx.db;
  await db.query(
    `INSERT INTO accounts (email, role, created_at)
     SELECT 'konto' || lpad(g::text, 3, '0') || '@example.test', 'customer', $1::timestamptz - (g || ' minutes')::interval FROM generate_series(1, $2::int) g`,
    [h.clock.now(), n],
  );
  await db.query(
    `INSERT INTO subscriptions (account_id, plan_id, status, billing_mode, created_at)
     SELECT id, 'standard-month-eur', 'active', 'recurring', created_at FROM accounts WHERE email LIKE 'konto%@example.test'`,
  );
  await db.query(
    `INSERT INTO instances (account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status)
     SELECT a.id, s.id, split_part(a.email, '@', 1), 'x', 192, $1, 'running'
       FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE a.email LIKE 'konto%@example.test'`,
    [h.config.hostId],
  );
}

/** zmiana stanu klientów o numerach `from`..`to`: subskrypcja i (opcjonalnie) jej instancja */
async function setState(from: number, to: number, sub: string, inst?: string): Promise<void> {
  const emails = Array.from({ length: to - from + 1 }, (_, i) => emailOfNr(from + i));
  await h.ctx.db.query(`UPDATE subscriptions SET ${sub} WHERE account_id IN (SELECT id FROM accounts WHERE email = ANY($1::text[]))`, [emails]);
  if (inst) await h.ctx.db.query(`UPDATE instances SET ${inst} WHERE account_id IN (SELECT id FROM accounts WHERE email = ANY($1::text[]))`, [emails]);
}

/** wpłata odebrana na koncie zawieszonym przez admina i jeszcze niezwrócona (to samo, co zapisuje webhook płatności) */
async function unrefundedPayment(n: number): Promise<void> {
  const email = emailOfNr(n);
  const sub = (await h.ctx.db.query(`SELECT s.id, s.account_id FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1`, [email])).rows[0] as { id: string; account_id: string };
  const pid = `pi_zwrot_${nr(n)}`;
  await h.ctx.db.query(
    `INSERT INTO payments (account_id, subscription_id, provider, provider_payment_id, kind, amount_minor, currency, status) VALUES ($1,$2,'stripe',$3,'renewal',1499,'PLN','succeeded')`,
    [sub.account_id, sub.id, pid],
  );
  await h.ctx.db.query(
    `INSERT INTO audit_log (at, actor_type, actor_id, action, entity_type, entity_id, meta) VALUES ($1,'provider',NULL,'payment.received_on_admin_suspended','subscription',$2,$3::jsonb)`,
    [h.clock.now(), sub.id, JSON.stringify({ paymentId: pid, amountMinor: 1499, currency: 'PLN' })],
  );
}

const list = async (qs = '') => {
  const r = await h.api('GET', `/v1/admin/accounts${qs}`, { token: admin.token });
  expect(r.status, `${qs} -> ${JSON.stringify(r.json).slice(0, 200)}`).toBe(200);
  return r.json as {
    items: Array<{ id: string; email: string; region: string | null; subdomain: string | null; subscription: null | { id: string; status: string; clientStatus: string; planId: string; paidWhileAdminSuspended: boolean; unrefundedPayments: unknown[]; suspendedByAdmin: boolean }; peopleInAccount: number }>;
    total: number;
    counts: Record<string, number>;
    regions: { total: number; items: Array<{ key: string; count: number }> };
  };
};
const emails = (r: { items: Array<{ email: string }> }) => r.items.map((i) => i.email);

describe('GET /v1/admin/accounts: wyszukiwanie po stronie serwera (AUD-176)', () => {
  beforeEach(async () => { await seedClients(250); });

  it('250 kont: q znajduje konto nr 240, które leży poza pierwszymi 200 wierszami', async () => {
    // punkt odniesienia: pierwsza, największa strona (200) kończy się dużo wcześniej niż na koncie nr 240
    const first = await list('?limit=200');
    expect(emails(first)).not.toContain(emailOfNr(240));
    expect(first.items).toHaveLength(200);

    const hit = await list(`?q=${encodeURIComponent(emailOfNr(240))}`);
    expect(emails(hit)).toEqual([emailOfNr(240)]);
    expect(hit.total).toBe(1);
    expect(hit.items[0]!.subscription?.clientStatus).toBe('active');

    // wielkość liter i spacje wokół nie mają znaczenia, fragment adresu wystarcza
    expect(emails(await list('?q=%20KONTO240%20'))).toEqual([emailOfNr(240)]);
    expect(emails(await list('?q=konto240@'))).toEqual([emailOfNr(240)]);
  });

  it('q szuka też po subdomenie, a brak trafień to pusta lista z zerowymi sumami', async () => {
    await h.ctx.db.query(`UPDATE instances SET subdomain='dom-testowy-7' WHERE account_id = (SELECT id FROM accounts WHERE email = $1)`, [emailOfNr(7)]);
    const bySubdomain = await list('?q=testowy-7');
    expect(emails(bySubdomain)).toEqual([emailOfNr(7)]);
    expect(bySubdomain.items[0]!.subdomain).toBe('dom-testowy-7');

    const none = await list('?q=nie-ma-takiego-klienta');
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);
    expect(Object.values(none.counts).every((n) => n === 0)).toBe(true);
    expect(none.regions.total).toBe(0);
  });

  it('q z % i _ jest escapowane: znaki są szukane dosłownie, nie jako wzorzec', async () => {
    const odd = ['jan%x@example.test', 'jan_x@example.test', 'janqx@example.test', 'jan\\x@example.test', 'jan-x@example.test'];
    for (const e of odd) await h.ctx.db.query(`INSERT INTO accounts (email, role, created_at) VALUES ($1,'customer',$2)`, [e, h.clock.now()]);
    const get = async (needle: string) => emails(await list(`?q=${encodeURIComponent(needle)}`)).sort();

    expect(await get('jan%x')).toEqual(['jan%x@example.test']);   // bez escapowania % pasowałoby do wszystkich „jan…x”
    expect(await get('jan_x')).toEqual(['jan_x@example.test']);   // bez escapowania _ pasowałoby do „janqx”, „jan-x”, „jan%x”…
    expect(await get('jan\\x')).toEqual(['jan\\x@example.test']); // sam backslash nie ucieka następnego znaku
    expect(await get('%')).toEqual(['jan%x@example.test']);       // samo % nie jest „wszystko”
    expect(await get('_')).toEqual(['jan_x@example.test']);       // samo _ nie jest „jeden dowolny znak”
    expect((await list(`?q=${encodeURIComponent('%')}`)).total).toBe(1);
  });

  it('q jest parametrem zapytania, a nie kawałkiem SQL (cudzysłów, średnik, komentarz)', async () => {
    for (const needle of [`'; DROP TABLE accounts; --`, `' OR '1'='1`, `\\'`, `"`]) {
      const r = await list(`?q=${encodeURIComponent(needle)}`);
      expect(r.items, needle).toEqual([]);
    }
    expect((await list('?limit=1')).total).toBe(250);
  });

  it('liczba zapytań do bazy nie zależy od liczby kont na stronie (bez N+1): sumy, regiony i strona', async () => {
    const queriesFor = async (qs: string) => {
      const seen: string[] = [];
      const orig = h.ctx.db.query.bind(h.ctx.db);
      (h.ctx.db as { query: unknown }).query = (text: unknown, ...rest: unknown[]) => { seen.push(typeof text === 'string' ? text : (text as { text: string }).text); return (orig as (...a: unknown[]) => unknown)(text, ...rest); };
      try { await list(qs); } finally { (h.ctx.db as { query: unknown }).query = orig; }
      return seen.filter((t) => t.includes('refund_subs')).length;
    };
    expect(await queriesFor('?limit=1')).toBe(3);
    expect(await queriesFor('?limit=200&status=past_due&q=konto')).toBe(3);
    expect(await queriesFor('?limit=200')).toBe(3);
  });

  it('za długie q, limit i offset poza granicami to 422', async () => {
    for (const qs of [`?q=${'a'.repeat(201)}`, '?limit=0', '?limit=201', '?offset=-1', '?subscriptionId=nie-uuid']) {
      const r = await h.api('GET', `/v1/admin/accounts${qs}`, { token: admin.token });
      expect(r.status, qs).toBe(422);
      expect(r.json.code, qs).toBe('validation_error');
    }
  });
});

describe('GET /v1/admin/accounts: status=refund i sumy per status (AUD-176, AUD-253)', () => {
  beforeEach(async () => {
    await seedClients(250);
    await setState(1, 10, `plan_id='trial-14d'`);                                                       // okres próbny
    await setState(11, 13, `status='past_due'`);                                                        // płatność nieudana (karta)
    await setState(14, 15, `status='past_due', billing_mode='manual_renewal'`);                         // nieopłacone odnowienie ręczne
    await setState(16, 18, `status='suspended'`, `status='stopped'`);                                   // zawieszone za brak płatności
    await setState(19, 20, `status='suspended', suspended_by_admin=true`, `status='stopped'`);          // zawieszone przez admina
    await setState(21, 21, `status='scheduled_deletion', delete_after=now() + interval '30 days'`, `status='stopped'`); // klient widzi „zawieszone”
    await setState(22, 22, `status='failed'`, `status='failed'`);                                       // nieudane zakładanie po wpłacie
    await setState(23, 23, `status='pending_payment'`, `status='requested'`);                           // porzucony checkout
    for (const n of [230, 231, 232]) {                                                                  // konta spoza pierwszych 200 z wpłatą do zwrotu
      await setState(n, n, `status='suspended', suspended_by_admin=true`, `status='stopped'`);
      await unrefundedPayment(n);
    }
    for (const n of [24, 25]) {                                                                         // dostęp przyznany przez admina
      const sub = (await h.ctx.db.query(`SELECT s.id FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1`, [emailOfNr(n)])).rows[0].id as string;
      await h.ctx.db.query(`INSERT INTO admin_grants (subscription_id, plan, reason, granted_by, granted_at) VALUES ($1,'plus','tester',$2,$3)`, [sub, admin.id, h.clock.now()]);
    }
  });

  it('status=refund zwraca wpłaty z kont spoza pierwszych 200 wierszy i gaśnie po oznaczeniu zwrotu', async () => {
    const first = await list('?limit=200');
    expect(emails(first)).not.toContain(emailOfNr(230)); // punkt odniesienia: stara pierwsza strona ich nie obejmowała

    const refunds = await list('?status=refund');
    expect(emails(refunds).sort()).toEqual([emailOfNr(230), emailOfNr(231), emailOfNr(232)]);
    expect(refunds.total).toBe(3);
    for (const row of refunds.items) {
      expect(row.subscription).toMatchObject({ paidWhileAdminSuspended: true, suspendedByAdmin: true });
      expect(row.subscription!.unrefundedPayments).toHaveLength(1);
    }

    const payment = (refunds.items[0]!.subscription!.unrefundedPayments[0] as { id: string }).id;
    expect((await h.api('POST', `/v1/admin/payments/${payment}/mark-refunded`, { token: admin.token })).status).toBe(200);
    const after = await list('?status=refund');
    expect(after.total).toBe(2);
    expect(after.counts.refund).toBe(2);
  });

  it('total i sumy per status: konto liczone raz, zgodnie z bazą', async () => {
    const all = await list('?status=all&limit=1');
    expect(all.total).toBe(250);
    expect(all.counts).toEqual({
      all: 250, active: 222, trial: 10, granted: 2, past_due: 5, payment_failed: 3, unpaid: 2, suspended: 9, refund: 3, failed: 1,
    });
    // bez filtra status lista to wszystkie konta (zgodność wsteczna), sumy te same
    const bare = await list('?limit=1');
    expect(bare.total).toBe(250);
    expect(bare.counts).toEqual(all.counts);

    // te same liczby wprost z bazy
    const sql = async (where: string) => Number((await h.ctx.db.query(`SELECT count(DISTINCT account_id)::int AS n FROM subscriptions WHERE status <> 'deleted' ${where}`)).rows[0].n);
    expect(all.counts.all).toBe(await sql(''));
    expect(all.counts.past_due).toBe(await sql(`AND status = 'past_due'`));
    expect(all.counts.failed).toBe(await sql(`AND status = 'failed'`));
    expect(all.counts.suspended).toBe(await sql(`AND status IN ('suspended','scheduled_deletion')`));

    // filtr zawęża `total` i listę, ale nie sumy (każda suma liczy się bez swojego filtra)
    const pastDue = await list('?status=past_due');
    expect(pastDue.total).toBe(5);
    expect(pastDue.items).toHaveLength(5);
    expect(pastDue.counts).toEqual(all.counts);
    const page = await list('?status=active&limit=10');
    expect(page.total).toBe(222);
    expect(page.items).toHaveLength(10);
    expect(page.counts.all).toBe(250);

    const byKey = async (status: string) => (await list(`?status=${status}&limit=200`)).items.map((i) => nr(Number(i.email.slice(5, 8)))).sort();
    expect(await byKey('payment_failed')).toEqual(['011', '012', '013']);
    expect(await byKey('unpaid')).toEqual(['014', '015']);
    expect(await byKey('failed')).toEqual(['022']);
    expect(await byKey('granted')).toEqual(['024', '025']);
    expect(await byKey('suspended')).toEqual(['016', '017', '018', '019', '020', '021', '230', '231', '232']);
    expect(await byKey('trial')).toEqual(['001', '002', '003', '004', '005', '006', '007', '008', '009', '010']);
  });

  it('status spoza listy to wewnętrzny status subskrypcji (jak dotąd), nieznany daje pustą listę', async () => {
    const pending = await list('?status=pending_payment');
    expect(emails(pending)).toEqual([emailOfNr(23)]);
    expect(pending.total).toBe(1);
    const none = await list('?status=bogus');
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);
    expect(none.counts.all).toBe(250); // sumy zależą od q i regionu, nie od statusu
  });

  it('q zawęża sumy razem z listą', async () => {
    const r = await list('?q=konto01');
    expect(r.total).toBe(10);
    expect(r.counts).toMatchObject({ all: 10, trial: 1, past_due: 5, payment_failed: 3, unpaid: 2, suspended: 4 });
  });
});

describe('GET /v1/admin/accounts: stronicowanie po kontach, region, wiersz klienta', () => {
  beforeEach(async () => { await seedClients(250); });

  async function family() {
    const db = h.ctx.db;
    const acc = (await db.query(`INSERT INTO accounts (email, role, created_at) VALUES ('rodzina@example.test','customer',$1) RETURNING id`, [new Date(h.clock.now().getTime() + 60_000)])).rows[0].id as string;
    const ids: string[] = [];
    for (const [i, status] of (['active', 'past_due'] as const).entries()) {
      const sub = (await db.query(`INSERT INTO subscriptions (account_id, plan_id, status, billing_mode, created_at) VALUES ($1,'standard-month-eur',$2,'recurring',$3) RETURNING id`, [acc, status, new Date(h.clock.now().getTime() + i * 1000)])).rows[0].id as string;
      await db.query(`INSERT INTO instances (account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,$4,'running')`, [acc, sub, `rodzina-${i + 1}`, h.config.hostId]);
      ids.push(sub);
    }
    return { acc, ids };
  }

  it('limit i offset liczą konta: osoby jednego konta są razem, a total i sumy liczą konto raz', async () => {
    const { ids } = await family();
    const page1 = await list('?limit=1');
    expect(page1.items).toHaveLength(2); // jedno konto, dwie osoby (subskrypcje)
    expect(page1.items.map((i) => i.subscription!.id).sort()).toEqual([...ids].sort());
    expect(page1.items.every((i) => i.email === 'rodzina@example.test')).toBe(true);
    expect(page1.total).toBe(251);       // 251 kont, choć wierszy jest 252
    expect(page1.counts.all).toBe(251);
    expect(page1.counts.active).toBe(251); // konto z osobą aktywną i osobą po terminie jest w obu sumach
    expect(page1.counts.past_due).toBe(1);

    const page2 = await list('?limit=1&offset=1');
    expect(emails(page2)).toEqual([emailOfNr(1)]);
    expect(page2.total).toBe(251);

    // strony po 100 kont dają każde konto dokładnie raz
    const seen: string[] = [];
    for (let offset = 0; offset < 251; offset += 100) seen.push(...emails(await list(`?limit=100&offset=${offset}`)));
    expect(new Set(seen).size).toBe(251);
    expect(seen).toHaveLength(252);
  });

  it('peopleInAccount to liczba osób konta niezależnie od filtrów, a filtr statusu zawęża wiersze', async () => {
    await family();
    const r = await list('?status=past_due&q=rodzina');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ email: 'rodzina@example.test', peopleInAccount: 2, subdomain: 'rodzina-2' });
    expect(r.total).toBe(1);
    const solo = await list(`?q=${emailOfNr(5)}`);
    expect(solo.items[0]!.peopleInAccount).toBe(1);
  });

  it('region zawęża listę i sumy, a sumy regionów liczą się bez filtra regionu', async () => {
    await registerHost(h.ctx.db, 'host-us-1', { region: 'us-east' });
    const near = [1, 2, 3, 4, 5].map(emailOfNr);
    await h.ctx.db.query(`UPDATE instances SET host_id='host-us-1', data_region='us-east' WHERE account_id IN (SELECT id FROM accounts WHERE email = ANY($1::text[]))`, [near]);
    await setState(1, 2, `status='past_due'`);

    const us = await list('?region=us-east');
    expect(emails(us).sort()).toEqual(near);
    expect(us.total).toBe(5);
    expect(us.counts).toMatchObject({ all: 5, past_due: 2, active: 3 });
    expect(us.regions).toEqual({ total: 250, items: [{ key: 'eu-central', count: 245 }, { key: 'us-east', count: 5 }] });

    const pastDueUs = await list('?region=us-east&status=past_due');
    expect(pastDueUs.total).toBe(2);
    // sumy regionów liczą się przy wybranym statusie: dwa konta po terminie są w us-east, a w eu-central jest ich 0
    expect(pastDueUs.regions).toEqual({ total: 2, items: [{ key: 'eu-central', count: 0 }, { key: 'us-east', count: 2 }] });

    expect((await list('?region=ap-south')).items).toEqual([]);
  });

  it('subscriptionId zwraca wiersz jednej osoby (karta klienta nie zależy od strony listy)', async () => {
    const { ids } = await family();
    const r = await list(`?subscriptionId=${ids[1]}`);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.subscription).toMatchObject({ id: ids[1], status: 'past_due' });
    expect(r.items[0]!.peopleInAccount).toBe(2);
    expect(r.total).toBe(1);
    expect((await list(`?subscriptionId=${randomUUID()}`)).items).toEqual([]);
  });

  it('status=all pomija konta bez subskrypcji, a lista bez statusu je zachowuje (zgodność wsteczna)', async () => {
    await h.ctx.db.query(`INSERT INTO accounts (email, role, created_at) VALUES ('zainteresowany@example.test','customer',$1)`, [h.clock.now()]);
    const bare = await list('?q=zainteresowany');
    expect(bare.items).toHaveLength(1);
    expect(bare.items[0]).toMatchObject({ subscription: null, peopleInAccount: 0, region: null });
    expect(bare.total).toBe(1);
    const clients = await list('?q=zainteresowany&status=all');
    expect(clients.items).toEqual([]);
    expect(clients.total).toBe(0);
    expect((await list('?status=all&limit=1')).total).toBe(250); // „Klienci” to konta z subskrypcją
  });
});

describe('GET /v1/admin/instances: bez usuniętych, z sumą i właścicielem', () => {
  it('instancje deleted nie zajmują miejsca na liście, total liczy żywe, a wiersz ma e-mail właściciela', async () => {
    await seedClients(30);
    const db = h.ctx.db;
    const sub = (await db.query(`SELECT s.id, s.account_id FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1`, [emailOfNr(3)])).rows[0] as { id: string; account_id: string };
    for (let i = 0; i < 5; i++) {
      await db.query(`INSERT INTO instances (account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status, created_at) VALUES ($1,$2,$3,'x',192,$4,'deleted',$5)`, [sub.account_id, sub.id, `stara-${i}`, h.config.hostId, new Date(h.clock.now().getTime() + 3_600_000)]);
    }
    const r = await h.api('GET', '/v1/admin/instances?limit=10', { token: admin.token });
    expect(r.status).toBe(200);
    expect(r.json.total).toBe(30);
    expect(r.json.items).toHaveLength(10);
    expect(r.json.items.some((i: { status: string }) => i.status === 'deleted')).toBe(false); // najnowsze byłyby usunięte, gdyby ich nie wykluczać
    const page3 = await h.api('GET', '/v1/admin/instances?limit=10&offset=20', { token: admin.token });
    expect(page3.json.items).toHaveLength(10);
    const row = (await h.api('GET', '/v1/admin/instances?limit=200', { token: admin.token })).json.items.find((i: { subdomain: string }) => i.subdomain === 'konto003');
    expect(row).toMatchObject({ subscriptionId: sub.id, email: emailOfNr(3), status: 'running' });
    expect(r.json.capacity.taken).toBe(30);
  });
});

describe('GET /v1/admin/activity: bez limitu 500 subskrypcji (AUD-253)', () => {
  it('501 subskrypcji i dzisiejsze logowanie najstarszej: activeToday = 1, accounts = 501, logowanie liczy się w sumach', async () => {
    await seedClients(501);
    const oldest = (await h.ctx.db.query(`SELECT a.id AS account_id, s.id AS sub_id FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE a.email = $1`, [emailOfNr(501)])).rows[0] as { account_id: string; sub_id: string };
    const newest = (await h.ctx.db.query(`SELECT a.id AS account_id, s.id AS sub_id FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE a.email = $1`, [emailOfNr(1)])).rows[0] as { account_id: string; sub_id: string };
    const at = (hoursAgo: number) => new Date(h.clock.now().getTime() - hoursAgo * 3_600_000);
    const login = (account: string, when: Date) => h.ctx.db.query(`INSERT INTO audit_log (at, actor_type, actor_id, action) VALUES ($1,'customer',$2,'customer.login')`, [when, account]);
    await login(oldest.account_id, at(1));    // dziś (w ciągu doby)
    await login(oldest.account_id, at(30));   // wczoraj
    await login(newest.account_id, at(100));  // kilka dni temu, poza „dziś” i poza 3 dobami
    await login(randomUUID(), at(2));         // konto bez żywej subskrypcji nie liczy się nigdzie

    const act = (await h.api('GET', '/v1/admin/activity', { token: admin.token })).json;
    expect(act.accounts).toBe(501);
    expect((await list('?status=all&limit=1')).total).toBe(501); // ta sama liczba w liście kont: panel nie zatrzymuje się na 200 ani na 500
    expect(act.activeToday).toBe(1);
    expect(act.logins7d).toBe(3);
    expect(act.daily).toHaveLength(30);
    expect(act.daily.at(-1)).toEqual({ date: h.clock.now().toISOString().slice(0, 10), active: 1 });
    expect(Object.keys(act.perSubscription)).toHaveLength(501);
    expect(act.perSubscription[oldest.sub_id]).toMatchObject({ lastSeenAt: at(1).toISOString(), logins7d: 2 });
    expect(act.perSubscription[oldest.sub_id].logins14).toHaveLength(14);
    expect(act.perSubscription[newest.sub_id].logins7d).toBe(1);
    const quiet = act.perSubscription[(await h.ctx.db.query(`SELECT s.id FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1`, [emailOfNr(250)])).rows[0].id as string];
    expect(quiet).toEqual({ lastSeenAt: null, logins7d: 0, logins14: Array(14).fill(0) });
  });
});

describe('openapi opisuje to, co liczy serwer', () => {
  it('klucze `status` i sum (`counts`) w openapi to dokładnie ACCOUNT_STATUS_KEYS', () => {
    const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
    const counts = spec.components.schemas.AdminAccountsPage.properties.counts;
    expect(counts.required).toEqual([...ACCOUNT_STATUS_KEYS]);
    expect(Object.keys(counts.properties)).toEqual([...ACCOUNT_STATUS_KEYS]);
    const status = spec.paths['/v1/admin/accounts'].get.parameters.find((p: { name?: string }) => p.name === 'status');
    expect(status.schema.enum).toBeUndefined(); // wolny tekst: inny status to wewnętrzny status subskrypcji (qa-contract pilnuje, że nieznany daje 200)
    for (const k of ACCOUNT_STATUS_KEYS) expect(status.description, k).toContain(k);
    for (const k of ACCOUNT_STATUS_KEYS) expect(spec.paths['/v1/admin/accounts'].get.description, k).toContain(`\`${k}\``);
  });
});
