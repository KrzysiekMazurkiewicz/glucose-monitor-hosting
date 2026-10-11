import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { createConsoleLogger, redactDeep, scrubText } from '../../src/api/logging.js';
import { LoggingFakeMailer } from '../../src/fakes/logging-mailer.js';
import { mailerFromConfig } from '../../src/infra/mailer-factory.js';
import { KNOWN_TEMPLATES, renderMail } from '../../src/infra/mail-templates.js';
import { RESEND_API_URL, ResendMailer } from '../../src/infra/resend-mailer.js';

const KEY = 're_TestKey1234567890abcdefXYZ';
const silent = { info() {}, warn() {}, error() {} };

function fakeFetch(res: { status?: number; body?: string; throws?: Error } = {}) {
  const calls: Array<{ url: string; init: any }> = [];
  const f = async (url: string, init: any) => {
    calls.push({ url, init });
    if (res.throws) throw res.throws;
    const status = res.status ?? 200;
    return { ok: status >= 200 && status < 300, status, text: async () => res.body ?? '{"id":"msg_123"}' };
  };
  return { f, calls };
}

describe('ResendMailer (fetch podstawiony, bez sieci)', () => {
  it('POST na api.resend.com/emails z Bearer, nadawcą z MAIL_FROM i treścią PL', async () => {
    const { f, calls } = fakeFetch();
    const logs: any[] = [];
    const m = new ResendMailer(KEY, 'noreply@xyz-365.com', { fetchImpl: f, log: (o) => logs.push(o) });
    await m.send({ to: 'Anna@Example.com', template: 'magic_link', payload: { link: 'https://app.example/#/auth/verify?token=abc', expiresInMinutes: 15, locale: 'pl' }, idempotencyKey: 'outbox-7' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_API_URL);
    expect(RESEND_API_URL).toBe('https://api.resend.com/emails');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.init.headers['idempotency-key']).toBe('outbox-7');
    const body = JSON.parse(calls[0]!.init.body);
    expect(body).toMatchObject({ from: 'noreply@xyz-365.com', to: ['Anna@Example.com'], reply_to: 'support@glucarehub.com' });
    expect(calls[0]!.init.headers['user-agent']).toBe('glucarehub-orchestrator/1');
    expect(body.subject).toMatch(/logowania/);
    expect(body.html).toContain('href="https://app.example/#/auth/verify?token=abc"');
    expect(body.text).toContain('https://app.example/#/auth/verify?token=abc');
    expect(calls[0]!.init.body).not.toContain(KEY); // klucz tylko w nagłówku
    // log: skrót adresata, szablon i id; ani adres, ani klucz, ani link
    expect(logs).toHaveLength(1);
    const logged = JSON.stringify(logs);
    expect(logged).toContain('msg_123');
    expect(logged).not.toContain('Anna');
    expect(logged).not.toContain(KEY);
    expect(logged).not.toContain('token=abc');
  });
  it('mail alarmu odbiorcy: nagłówki List-Unsubscribe i List-Unsubscribe-Post (one-click, RFC 8058) idą do Resend; link wypisu w treści (AUD-006)', async () => {
    const { f, calls } = fakeFetch();
    const m = new ResendMailer(KEY, 'noreply@xyz-365.com', { fetchImpl: f });
    const payload = { locale: 'pl', title: 'Alarm', unsubscribeUrl: 'https://app.example/#/alerts/unsubscribe?token=u1.x', listUnsubscribeUrl: 'https://api.example/v1/alerts/unsubscribe?token=u1.x', listUnsubscribeOneClick: true };
    await m.send({ to: 'babcia@example.com', template: 'glucose_alert', payload });
    const body = JSON.parse(calls[0]!.init.body);
    expect(body.headers).toEqual({ 'List-Unsubscribe': '<https://api.example/v1/alerts/unsubscribe?token=u1.x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    expect(body.text).toContain('Wypisz się: https://app.example/#/alerts/unsubscribe?token=u1.x');
    expect(body.html).toContain('href="https://app.example/#/alerts/unsubscribe?token=u1.x"');
    // właściciel konta: strona ustawień, bez one-click; inne szablony bez nagłówków
    expect(renderMail({ template: 'glucose_alert', payload: { locale: 'en', listUnsubscribeUrl: 'https://app.example/dashboard/alerts' } }).headers).toEqual({ 'List-Unsubscribe': '<https://app.example/dashboard/alerts>' });
    expect(renderMail({ template: 'glucose_alert', payload: { locale: 'en', listUnsubscribeUrl: 'javascript:alert(1)' } }).headers).toBeUndefined();
    await m.send({ to: 'a@example.com', template: 'magic_link', payload: { link: 'https://app.example/x', locale: 'pl' } });
    expect(JSON.parse(calls[1]!.init.body).headers).toBeUndefined();
  });
  it('locale en => treść angielska; nieznany szablon nie wysyła pustego tematu', async () => {
    expect(renderMail({ template: 'instance_ready', payload: { url: 'https://a.b.example', locale: 'en' } }).subject).toBe('Your Nightscout is ready');
    expect(renderMail({ template: 'instance_ready', payload: { url: 'https://a.b.example', locale: 'pl-PL' } }).subject).toBe('Twój Nightscout jest gotowy');
    expect(renderMail({ template: 'nope', payload: {} }).subject).toBe('GlucareHub');
    expect(renderMail({ template: 'nope', payload: {} }, 'InnaMarka').text).toContain('— InnaMarka');
    expect(renderMail({ template: 'magic_link', payload: { locale: 'pl' } }).subject).toContain('GlucareHub');
  });
  it('każdy używany szablon ma treść w obu językach', () => {
    const used = ['magic_link', 'instance_ready', 'domain_moved', 'provisioning_failed', 'waitlisted_paid', 'payment_received', 'payment_failed', 'renewal_reminder', 'suspended', 'service_restored', 'deletion_warning', 'admin_access_granted', 'admin_access_ending', 'gdpr_deletion_scheduled', 'instance_removal_scheduled', 'aaps_build_done', 'aaps_build_failed', 'data_source_error', 'supplies_low', 'glucose_alert', 'host_backup_alert', 'email_verification', 'glucose_fetch_outage', 'glucose_fetch_outage_over', 'ops_attention_digest', 'sms_limit_reached', 'password_changed', 'alert_channel_verification', 'share_pin_blocked', 'app_phone_paired', 'app_phone_expiring'];
    expect(KNOWN_TEMPLATES.sort()).toEqual([...used].sort());
    for (const t of used) for (const locale of ['pl', 'en']) {
      const r = renderMail({ template: t, payload: { locale, link: 'https://x.example/l', url: 'https://x.example', periodEnd: '2026-12-01T00:00:00Z', deleteAfter: '2026-12-01T00:00:00Z', graceUntil: '2026-12-01T00:00:00Z', dataRetainedUntil: '2026-12-01T00:00:00Z', daysBefore: 3 } });
      expect(r.subject.length, `${t}/${locale}`).toBeGreaterThan(5);
      expect(r.text.length).toBeGreaterThan(20);
    }
  });
  it('plan darmowy (freePlan): bez wezwania do odnowienia i bez „płatność nie powiodła się” – planu 0 nie da się odnowić', () => {
    const base = { periodEnd: '2026-12-01T00:00:00Z', deleteAfter: '2026-12-01T00:00:00Z', graceUntil: '2026-12-08T00:00:00Z', daysBefore: 3, freePlan: true };
    for (const template of ['renewal_reminder', 'payment_failed', 'deletion_warning']) for (const locale of ['pl', 'en']) {
      const r = renderMail({ template, payload: { ...base, locale } });
      expect(r.text, `${template}/${locale}`).not.toMatch(/odnów|odnowisz|renew|płatno|payment/i);
      expect(r.subject.length).toBeGreaterThan(5);
    }
    expect(renderMail({ template: 'payment_failed', payload: { ...base, locale: 'pl' } }).subject).toBe('Bezpłatny okres testowy się zakończył');
    // plan płatny bez zmian
    expect(renderMail({ template: 'renewal_reminder', payload: { ...base, freePlan: undefined, locale: 'pl' } }).text).toMatch(/Odnów/);
  });
  it('HTML jest escapowany, a link spoza http(s) (javascript:) jest odrzucany', () => {
    const r = renderMail({ template: 'magic_link', payload: { link: 'javascript:alert(1)', locale: 'en', expiresInMinutes: '<img src=x onerror=1>' } });
    expect(r.html).not.toContain('javascript:');
    expect(r.html).not.toContain('<img');
    expect(r.html).toContain('&lt;img');
    const ok = renderMail({ template: 'magic_link', payload: { link: 'https://a.example/?x="><script>', locale: 'en' } });
    expect(ok.html).not.toContain('<script>');
  });
  it('HTTP 4xx/5xx => wyjątek (outbox ponowi) z kodem i komunikatem Resend, bez klucza', async () => {
    const { f } = fakeFetch({ status: 403, body: JSON.stringify({ name: 'validation_error', message: `The xyz-365.com domain is not verified (${KEY})` }) });
    const m = new ResendMailer(KEY, 'noreply@xyz-365.com', { fetchImpl: f });
    const err = await m.send({ to: 'a@b.example', template: 'service_restored', payload: {} }).then(() => { throw new Error('expected send() to fail'); }, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/HTTP 403/);
    expect(err.message).toMatch(/not verified/);
    expect(err.message).not.toContain(KEY);
  });
  it('błąd sieci i timeout => wyjątek bez klucza; odpowiedź nie-JSON nie psuje obsługi', async () => {
    const net = new ResendMailer(KEY, 'noreply@xyz-365.com', { fetchImpl: fakeFetch({ throws: new Error(`connect ECONNREFUSED while using ${KEY}`) }).f });
    const e1 = await net.send({ to: 'a@b.example', template: 'service_restored', payload: {} }).then(() => { throw new Error('expected send() to fail'); }, (e: unknown) => e as Error);
    expect(e1.message).toMatch(/request failed/);
    expect(e1.message).not.toContain(KEY);
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const e2 = await new ResendMailer(KEY, 'n@x.example', { fetchImpl: fakeFetch({ throws: abort }).f }).send({ to: 'a@b.example', template: 'service_restored', payload: {} }).then(() => { throw new Error('expected send() to fail'); }, (e: unknown) => e as Error);
    expect(e2.message).toMatch(/timeout/);
    const e3 = await new ResendMailer(KEY, 'n@x.example', { fetchImpl: fakeFetch({ status: 502, body: '<html>bad gateway</html>' }).f }).send({ to: 'a@b.example', template: 'service_restored', payload: {} }).then(() => { throw new Error('expected send() to fail'); }, (e: unknown) => e as Error);
    expect(e3.message).toBe('resend: HTTP 502');
  });
  it('klucz nie wycieka przez JSON.stringify/String obiektu mailera ani przez config w logu', () => {
    const m = new ResendMailer(KEY, 'noreply@xyz-365.com', { fetchImpl: fakeFetch().f });
    expect(JSON.stringify(m)).not.toContain(KEY);
    expect(JSON.stringify({ ctx: { mailer: m } })).not.toContain(KEY);
    expect(() => new ResendMailer('', 'a@b.example')).toThrow();
  });
});

describe('wybór mailera i redakcja klucza w logach', () => {
  const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
  it('LoggingFakeMailer z withPayload:false (prawdziwy runtime bez klucza) nie loguje payloadu – token magic linku nie trafia do logów', async () => {
    const out: unknown[] = [];
    await new LoggingFakeMailer((o) => out.push(o), { withPayload: false }).send({ to: 'a@b.example', template: 'magic_link', payload: { link: 'https://x.example/#/auth/verify?token=SECRET123' } });
    expect(JSON.stringify(out)).not.toContain('SECRET123');
    expect(JSON.stringify(out)).not.toContain('a@b.example');
    expect(out[0]).toMatchObject({ template: 'magic_link' });
  });
  it('brak RESEND_API_KEY => fallback (LoggingFakeMailer); z kluczem => ResendMailer; domyślny MAIL_FROM = noreply@send.glucarehub.com', () => {
    const c0 = loadConfig(base);
    expect(c0.resendApiKey).toBe('');
    expect(c0.mailFrom).toBe('noreply@send.glucarehub.com');
    expect(c0.mailReplyTo).toBe('support@glucarehub.com');
    expect(c0.brand).toBe('GlucareHub');
    const none = mailerFromConfig(c0, () => new LoggingFakeMailer(() => {}), silent);
    expect(none.kind).toBe('fake');
    expect(none.mailer).toBeInstanceOf(LoggingFakeMailer);
    const c1 = loadConfig({ ...base, RESEND_API_KEY: KEY, MAIL_FROM: 'GlucoHost <noreply@xyz-365.com>' });
    const real = mailerFromConfig(c1, () => new LoggingFakeMailer(() => {}), silent);
    expect(real.kind).toBe('resend');
    expect(real.mailer).toBeInstanceOf(ResendMailer);
    expect(c1.mailFrom).toBe('GlucoHost <noreply@xyz-365.com>');
  });
  it('MAIL_FROM i klucz są walidowane (zły format = błąd startu)', () => {
    expect(() => loadConfig({ ...base, MAIL_FROM: 'not-an-address' })).toThrow();
    expect(() => loadConfig({ ...base, MAIL_FROM: 'a@b.example\r\nBcc: x@y.example' })).toThrow();
    expect(() => loadConfig({ ...base, RESEND_API_KEY: 'has space' })).toThrow();
  });
  it('redakcja pino/loggera: klucz pod RESEND_API_KEY/resendApiKey i klucz w tekście (re_…) są maskowane', () => {
    const o = redactDeep({ RESEND_API_KEY: KEY, nested: { resendApiKey: KEY }, msg: `failed with ${KEY} in text` }) as any;
    expect(JSON.stringify(o)).not.toContain(KEY);
    expect(scrubText(`Authorization failed for ${KEY}`)).not.toContain(KEY);
    expect(scrubText('request_id and re_short are not keys')).toBe('request_id and re_short are not keys');
    const lines: string[] = [];
    createConsoleLogger((l) => lines.push(l)).error({ err: `x ${KEY}`, config: { RESEND_API_KEY: KEY } }, `boom ${KEY}`);
    expect(lines.join('')).not.toContain(KEY);
  });
});
