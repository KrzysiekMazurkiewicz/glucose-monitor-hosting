import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { runRetention } from '../../src/services/retention.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-001 (dokończenie): potwierdzenie adresu bez utraty hasła tam, gdzie to bezpieczne (decyzja właściciela 8.10.2026: „najlepsze praktyki”).
 *  - link otwarty w przeglądarce z sesją rejestracji tego konta albo kod z maila wpisany w kreatorze: ta osoba ma i hasło, i skrzynkę – hasło zostaje;
 *  - link z innej przeglądarki: nie wiadomo, kto ustawił hasło („pre-account hijacking”, Sudhodanan i Paverd, USENIX Security 2022) – hasło i to, co
 *    ktoś podpiął do konta przed potwierdzeniem, znika, stare sesje 401, klient od razu ustawia nowe hasło (świeże logowanie linkiem);
 *  - zmiana hasła: obecne hasło albo świeże logowanie linkiem, inne sesje 401, mail z powiadomieniem (OWASP ASVS 5.0 6.2.3, 6.3.7, 7.4.3);
 *  - niepotwierdzone konto bez osób znika po UNVERIFIED_ACCOUNT_TTL_DAYS; ponowna rejestracja na jego adres przejmuje je z odpowiedzią jak przy nowym koncie.
 */
let h: Harness;
afterEach(async () => { await h?.close(); });

const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'another long passphrase';
const body = (email: string, password = PASSWORD) => ({ email, password, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } });
const fresh = () => `pw${randomUUID().slice(0, 8)}@example.test`;
async function register(email = fresh(), password = PASSWORD) {
  const r = await h.api('POST', '/v1/signup', { body: body(email, password) });
  expect(r.status).toBe(201);
  return { email, accountId: r.json.accountId as string, token: r.json.session.token as string, signup: r.json };
}
const verificationMails = async (email: string) => (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE to_email=$1 AND template='email_verification' ORDER BY id`, [email])).rows.map((r) => r.payload as Record<string, unknown>);
const tokenOf = (payload: Record<string, unknown>) => new URL(String(payload.link).replace('/#/', '/')).searchParams.get('token')!;
const lastLink = async (email: string) => tokenOf((await verificationMails(email)).at(-1)!);
const login = (email: string, password = PASSWORD) => h.api('POST', '/v1/auth/login', { body: { email, password } });
const me = (token: string) => h.api('GET', '/v1/me', { token });
const setPassword = (token: string, b: Record<string, unknown>) => h.api('PUT', '/v1/me/password', { token, body: b });

describe('potwierdzenie adresu: w tej samej przeglądarce hasło zostaje', () => {
  it('link otwarty z sesją rejestracji (Bearer albo cookie gh_session) → hasło z kreatora działa, sesja z rejestracji zastąpiona nową', async () => {
    h = await createHarness();
    for (const via of ['bearer', 'cookie'] as const) {
      const u = await register();
      const auth = via === 'bearer' ? { token: u.token } : { headers: { cookie: `gh_session=${u.token}` } };
      const v = await h.api('POST', '/v1/auth/verify-email', { ...auth, body: { token: await lastLink(u.email) } });
      expect(v.status).toBe(200);
      expect(v.json.passwordReset).toBe(false);
      expect((await me(v.json.session.token)).json).toMatchObject({ emailVerified: true, passwordSet: true });
      expect((await me(u.token)).status).toBe(401); // nowa sesja po potwierdzeniu (OWASP: nowy token przy zmianie uprawnień)
      expect((await login(u.email)).status).toBe(200);
    }
  });

  it('sesja innego konta przy kliknięciu linku nie zachowuje hasła (liczy się tylko sesja rejestracji TEGO konta)', async () => {
    h = await createHarness();
    const other = await h.signup();
    const u = await register();
    const v = await h.api('POST', '/v1/auth/verify-email', { token: other.token, body: { token: await lastLink(u.email) } });
    expect(v.status).toBe(200);
    expect(v.json.passwordReset).toBe(true);
    expect((await login(u.email)).json.code).toBe('invalid_credentials');
  });

  it('kod z maila wpisany w kreatorze (sesja rejestracji) → potwierdzone, hasło zostaje, nowa sesja; kod jednorazowy', async () => {
    h = await createHarness();
    const u = await register();
    const mail = (await verificationMails(u.email))[0]!;
    expect(String(mail.code)).toMatch(/^\d{6}$/);
    expect((await h.api('POST', '/v1/auth/verify-email/code', { body: { code: mail.code } })).status).toBe(401); // tylko z sesją
    const r = await h.api('POST', '/v1/auth/verify-email/code', { token: u.token, body: { code: `${String(mail.code).slice(0, 3)} ${String(mail.code).slice(3)}` } });
    expect(r.status).toBe(200);
    expect((await me(r.json.session.token)).json).toMatchObject({ emailVerified: true, passwordSet: true });
    expect((await me(u.token)).status).toBe(401);
    expect((await login(u.email)).status).toBe(200);
    // ten sam mail: link zużyty razem z kodem
    expect((await h.api('POST', '/v1/auth/verify-email', { body: { token: tokenOf(mail) } })).json.code).toBe('token_used');
  });

  it('kod: zły → 422 verification_code_invalid z liczbą prób; po 5 złych blokada (429 verification_code_locked), link dalej działa; ważny 15 min i tylko ostatni', async () => {
    h = await createHarness();
    const u = await register();
    const first = String((await verificationMails(u.email))[0]!.code);
    h.clock.advance(61_000);
    expect((await h.api('POST', '/v1/auth/verify-email/resend', { token: u.token })).status).toBe(202);
    const second = String((await verificationMails(u.email))[1]!.code);
    const wrong = second === '999999' ? '999998' : '999999';
    // kod z wcześniejszego maila już nie działa (ważny tylko ostatni)
    const old = await h.api('POST', '/v1/auth/verify-email/code', { token: u.token, body: { code: first !== second ? first : wrong } });
    expect(old.status).toBe(422);
    expect(old.json).toMatchObject({ code: 'verification_code_invalid', triesLeft: 4 });
    for (let left = 3; left >= 0; left--) {
      expect((await h.api('POST', '/v1/auth/verify-email/code', { token: u.token, body: { code: wrong } })).json.triesLeft).toBe(left);
    }
    const locked = await h.api('POST', '/v1/auth/verify-email/code', { token: u.token, body: { code: second } });
    expect(locked.status).toBe(429);
    expect(locked.json.code).toBe('verification_code_locked');
    // kod wygasa po 15 min (link żyje 48 h)
    const v = await register();
    h.clock.advance(15 * 60_000 + 1000);
    const late = await h.api('POST', '/v1/auth/verify-email/code', { token: v.token, body: { code: String((await verificationMails(v.email))[0]!.code) } });
    expect(late.json.code).toBe('verification_code_invalid');
    expect((await h.api('POST', '/v1/auth/verify-email', { token: v.token, body: { token: await lastLink(v.email) } })).json.passwordReset).toBe(false);
  });
});

describe('potwierdzenie z innej przeglądarki: hasło sprzed potwierdzenia znika, klient ustawia nowe', () => {
  it('hasło z rejestracji nie działa, stare sesje 401, odpowiedź passwordReset: true, a świeża sesja z linku ustawia nowe hasło bez starego', async () => {
    h = await createHarness();
    const u = await register();
    const v = await h.api('POST', '/v1/auth/verify-email', { body: { token: await lastLink(u.email) } });
    expect(v.status).toBe(200);
    expect(v.json.passwordReset).toBe(true);
    const session = v.json.session.token as string;
    expect((await me(u.token)).status).toBe(401);
    expect((await me(session)).json).toMatchObject({ emailVerified: true, passwordSet: false });
    expect((await login(u.email)).json.code).toBe('invalid_credentials');
    const s = await setPassword(session, { newPassword: NEW_PASSWORD });
    expect(s.status).toBe(200);
    expect((await me(s.json.session.token)).json.passwordSet).toBe(true);
    expect((await login(u.email, NEW_PASSWORD)).status).toBe(200);
    expect((await login(u.email)).json.code).toBe('invalid_credentials');
  });

  it('to, co ktoś podpiął do konta przed potwierdzeniem (odbiorcy alarmów, Telegram, push, Dyżury), znika; w tej samej przeglądarce zostaje', async () => {
    h = await createHarness();
    const planted = async () => {
      const u = await register();
      const r = await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Obcy', channel: { kind: 'email', address: 'stranger@example.test' } } });
      expect(r.status).toBe(201);
      expect((await h.api('POST', '/v1/me/alerts/telegram/link', { token: u.token, body: {} })).status).toBe(200);
      return u;
    };
    const count = async (accountId: string) => (await h.ctx.db.query(
      `SELECT (SELECT count(*) FROM alert_recipients WHERE account_id=$1)::int AS rec, (SELECT count(*) FROM telegram_link_codes WHERE account_id=$1)::int AS tg`, [accountId],
    )).rows[0];
    const victim = await planted();
    await h.api('POST', '/v1/auth/verify-email', { body: { token: await lastLink(victim.email) } });
    expect(await count(victim.accountId)).toEqual({ rec: 0, tg: 0 });
    const same = await planted();
    await h.api('POST', '/v1/auth/verify-email', { token: same.token, body: { token: await lastLink(same.email) } });
    expect(await count(same.accountId)).toEqual({ rec: 1, tg: 1 });
  });
});

describe('PUT /v1/me/password: zmiana wymaga obecnego hasła albo świeżego logowania linkiem i unieważnia inne sesje', () => {
  it('z obecnym hasłem: nowa sesja tego urządzenia, inne sesje 401, stare hasło nie działa, mail z powiadomieniem bez danych', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = (await login(u.email)).json.session.token as string;
    const b = (await login(u.email)).json.session.token as string;
    const wrong = await setPassword(a, { currentPassword: 'not my password', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(403);
    expect(wrong.json.code).toBe('invalid_current_password');
    const r = await setPassword(a, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(r.status).toBe(200);
    expect((await me(r.json.session.token)).status).toBe(200);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
    expect((await login(u.email)).json.code).toBe('invalid_credentials');
    expect((await login(u.email, NEW_PASSWORD)).status).toBe(200);
    const mails = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE to_email=$1 AND template='password_changed'`, [u.email])).rows;
    expect(mails).toHaveLength(1);
    expect(Object.keys(mails[0].payload).sort()).toEqual(['locale', 'loginUrl']);
  });

  it('bez obecnego hasła: tylko w 15 min po logowaniu linkiem z maila (403 reauth_required po logowaniu hasłem albo później); reguły jak przy rejestracji', async () => {
    h = await createHarness();
    const u = await h.signup();
    const byPassword = (await login(u.email)).json.session.token as string;
    expect((await setPassword(byPassword, { newPassword: NEW_PASSWORD })).json.code).toBe('reauth_required');
    expect((await h.api('POST', '/v1/auth/magic-link', { body: { email: u.email } })).status).toBe(202);
    const link = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE to_email=$1 AND template='magic_link' ORDER BY id DESC LIMIT 1`, [u.email])).rows[0].payload.link as string;
    const byLink = (await h.api('POST', '/v1/auth/magic-link/verify', { body: { token: new URL(link.replace('/#/', '/')).searchParams.get('token') } })).json.session.token as string;
    expect((await setPassword(byLink, { newPassword: 'short' })).status).toBe(422);
    h.clock.advance(15 * 60_000 + 1000);
    expect((await setPassword(byLink, { newPassword: NEW_PASSWORD })).json.code).toBe('reauth_required');
    expect((await setPassword(byLink, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
  });

  it('niepotwierdzony adres → 409 email_not_verified; złe obecne hasło ma limit prób na konto (429)', async () => {
    h = await createHarness({ env: { RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' } });
    const pending = await register();
    expect((await setPassword(pending.token, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).json.code).toBe('email_not_verified');
    const u = await h.signup();
    for (let i = 0; i < 3; i++) expect((await setPassword(u.token, { currentPassword: `wrong guess ${i}`, newPassword: NEW_PASSWORD })).status).toBe(403);
    expect((await setPassword(u.token, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(429);
  });
});

describe('niepotwierdzone konta: wygasanie i ponowna rejestracja na ten sam adres', () => {
  it('po UNVERIFIED_ACCOUNT_TTL_DAYS (domyślnie 7) konto bez osób znika razem z mailami; potwierdzone i młodsze zostają; adres znów wolny', async () => {
    h = await createHarness();
    const old = await register();
    const verified = await h.signup();
    h.clock.advance(6 * 86_400_000);
    const young = await register();
    h.clock.advance(86_400_000 + 60_000);
    await runRetention(h.ctx);
    const ids = (await h.ctx.db.query('SELECT id FROM accounts WHERE id = ANY($1)', [[old.accountId, verified.accountId, young.accountId]])).rows.map((r) => r.id);
    expect(ids.sort()).toEqual([verified.accountId, young.accountId].sort());
    expect(await verificationMails(old.email)).toHaveLength(0);
    const again = await register(old.email);
    expect(again.accountId).not.toBe(old.accountId);
  });

  it('ponowna rejestracja na adres niepotwierdzonego konta przejmuje je: ta sama odpowiedź co nowe konto, nowe hasło, stara sesja 401, nowy mail (w limicie wysyłek)', async () => {
    h = await createHarness();
    const brandNew = await register();
    const first = await register(undefined, 'first registrant pass');
    h.clock.advance(61_000);
    const second = await register(first.email);
    expect(Object.keys(second.signup).sort()).toEqual(Object.keys(brandNew.signup).sort());
    expect(second.signup.emailVerified).toBe(false);
    expect((await me(first.token)).status).toBe(401);
    expect((await me(second.token)).status).toBe(200);
    expect(await verificationMails(first.email)).toHaveLength(2);
    // od razu trzecia rejestracja: limit wysyłek (60 s) – odpowiedź ta sama, maila nie ma, ostatni link dalej działa
    const third = await register(first.email);
    expect(third.signup.emailVerified).toBe(false);
    expect(await verificationMails(first.email)).toHaveLength(2);
    const v = await h.api('POST', '/v1/auth/verify-email', { token: third.token, body: { token: await lastLink(first.email) } });
    expect(v.json.passwordReset).toBe(false);
    expect((await login(first.email)).status).toBe(200); // hasło z ostatniej rejestracji
    expect((await login(first.email, 'first registrant pass')).json.code).toBe('invalid_credentials');
    // potwierdzone konto: jak dotąd 409 email_in_use
    const taken = await h.api('POST', '/v1/signup', { body: body(first.email) });
    expect(taken.status).toBe(409);
    expect(taken.json.code).toBe('email_in_use');
  });
});
