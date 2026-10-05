import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { StripeFixtures, stripeEvent } from '../../src/fakes/fake-payments.js';
import { stripeUrl } from '../../src/services/webhooks.js';
import { createHarness, placeOrder, type Harness, type OrderResult } from '../helpers/harness.js';

/**
 * Historia płatności klienta: faktura Stripe przy płatności (`invoice.paid` → hosted_invoice_url i invoice_pdf → payments.invoice_url / invoice_pdf_url →
 * GET /v1/me/payments). Zapis tylko dla adresów https na stripe.com, reszta faktury (e-mail, adres) nie trafia do bazy, a klient widzi wyłącznie własne płatności.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const HOSTED = 'https://invoice.stripe.com/i/acct_1Test/test_YWNjdF8xVGVzdA';
const PDF = 'https://pay.stripe.com/invoice/acct_1Test/test_YWNjdF8xVGVzdA/pdf';

async function pay(order: OrderResult, extra: Record<string, unknown> = {}, invoiceId = `in_${Math.random().toString(36).slice(2, 10)}`) {
  const at = h.clock.now();
  const invoice = StripeFixtures.invoicePaid({
    invoiceId, subscriptionId: order.subscriptionId, providerSubId: `sub_${order.subdomain}`, amount: 349, currency: 'eur',
    periodStart: at, periodEnd: new Date(at.getTime() + 31 * DAY_MS),
  });
  const res = await h.postWebhook(stripeEvent('invoice.paid', { ...invoice, ...extra }, { created: at }));
  expect(res.status).toBeLessThan(300);
  await h.queue.drain();
  return invoiceId;
}
const paymentRow = async (invoiceId: string) =>
  (await h.ctx.db.query(`SELECT status, invoice_url, invoice_pdf_url FROM payments WHERE provider_payment_id=$1`, [invoiceId])).rows[0];
const listed = async (order: OrderResult) => (await h.api('GET', '/v1/me/payments', { token: await h.tokenFor(order.accountId) })).json.items as Array<Record<string, unknown>>;

describe('stripeUrl: co wolno zapisać jako link do faktury', () => {
  it('przyjmuje https na stripe.com i jego subdomenach', () => {
    expect(stripeUrl(HOSTED)).toBe(HOSTED);
    expect(stripeUrl(PDF)).toBe(PDF);
    expect(stripeUrl('https://stripe.com/x?a=1')).toBe('https://stripe.com/x?a=1');
  });
  it('odrzuca inny schemat, obcy host, dane logowania w adresie, śmieci i zbyt długi adres', () => {
    for (const bad of [
      'http://invoice.stripe.com/i/x', 'javascript:alert(1)', 'data:text/html,<b>x</b>', '//invoice.stripe.com/x', 'https://evil.example/stripe.com',
      'https://stripe.com.evil.example/x', 'https://notstripe.com/x', 'https://user:pw@invoice.stripe.com/x', 'ftp://invoice.stripe.com/x',
      '', 'nie adres', `https://invoice.stripe.com/${'a'.repeat(2100)}`,
    ]) expect(stripeUrl(bad), bad).toBeNull();
    for (const notString of [null, undefined, 42, {}, []]) expect(stripeUrl(notString)).toBeNull();
  });
});

describe('faktura w historii płatności', () => {
  it('invoice.paid z linkami: zapisane przy płatności i zwrócone przez GET /v1/me/payments', async () => {
    const o = await placeOrder(h);
    const id = await pay(o, { hosted_invoice_url: HOSTED, invoice_pdf: PDF });
    expect(await paymentRow(id)).toMatchObject({ status: 'succeeded', invoice_url: HOSTED, invoice_pdf_url: PDF });
    const items = await listed(o);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ amountMinor: 349, status: 'succeeded', invoiceUrl: HOSTED, invoicePdfUrl: PDF });
  });

  it('bez linków w zdarzeniu: płatność zapisana, linki null (jak płatności jednorazowe i sprzed migracji)', async () => {
    const o = await placeOrder(h);
    const id = await pay(o);
    expect(await paymentRow(id)).toMatchObject({ status: 'succeeded', invoice_url: null, invoice_pdf_url: null });
    expect((await listed(o))[0]).toMatchObject({ invoiceUrl: null, invoicePdfUrl: null });
  });

  it('obcy host albo schemat w zdarzeniu: płatność przechodzi, ale linku nie zapisujemy ani nie pokazujemy', async () => {
    const o = await placeOrder(h);
    const id = await pay(o, { hosted_invoice_url: 'https://evil.example/faktura', invoice_pdf: 'javascript:alert(1)' });
    expect(await paymentRow(id)).toMatchObject({ status: 'succeeded', invoice_url: null, invoice_pdf_url: null });
    const body = JSON.stringify(await listed(o));
    expect(body).not.toContain('evil.example');
    expect(body).not.toContain('javascript:');
  });

  it('baza sama pilnuje https: wiersz z linkiem http jest odrzucony przez ograniczenie', async () => {
    const o = await placeOrder(h);
    const id = await pay(o);
    await expect(h.ctx.db.query(`UPDATE payments SET invoice_url='http://invoice.stripe.com/x' WHERE provider_payment_id=$1`, [id])).rejects.toMatchObject({ code: '23514' });
    await expect(h.ctx.db.query(`UPDATE payments SET invoice_pdf_url=$2 WHERE provider_payment_id=$1`, [id, `https://pay.stripe.com/${'a'.repeat(2100)}`])).rejects.toMatchObject({ code: '23514' });
  });

  it('minimalizacja payloadu: w webhook_events zostają dwa linki, a e-mail klienta i adres z faktury nie', async () => {
    const o = await placeOrder(h);
    await pay(o, {
      hosted_invoice_url: HOSTED, invoice_pdf: PDF, customer_email: 'sekret.klienta@example.test',
      customer_address: { line1: 'ul. Tajna 1', city: 'Warszawa' }, customer_name: 'Jan Tajny',
    });
    const stored = JSON.stringify((await h.ctx.db.query(`SELECT payload FROM webhook_events WHERE type='invoice.paid' ORDER BY id DESC LIMIT 1`)).rows[0].payload);
    expect(stored).toContain(HOSTED);
    expect(stored).toContain(PDF);
    for (const secret of ['sekret.klienta@example.test', 'ul. Tajna 1', 'Warszawa', 'Jan Tajny']) expect(stored).not.toContain(secret);
  });

  it('klient widzi tylko własne linki: lista drugiego konta ich nie zawiera', async () => {
    const a = await placeOrder(h);
    const b = await placeOrder(h);
    await pay(a, { hosted_invoice_url: HOSTED, invoice_pdf: PDF });
    expect(JSON.stringify(await listed(b))).not.toContain('invoice.stripe.com');
    expect(JSON.stringify(await listed(a))).toContain(HOSTED);
  });

  it('powtórzone zdarzenie tej samej faktury nie dubluje płatności ani nie zmienia zapisanego linku', async () => {
    const o = await placeOrder(h);
    const id = await pay(o, { hosted_invoice_url: HOSTED, invoice_pdf: PDF }, 'in_powtorka_1');
    await pay(o, { hosted_invoice_url: 'https://invoice.stripe.com/i/inny', invoice_pdf: PDF }, id);
    const rows = (await h.ctx.db.query(`SELECT invoice_url FROM payments WHERE provider_payment_id=$1`, [id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].invoice_url).toBe(HOSTED);
  });
});
