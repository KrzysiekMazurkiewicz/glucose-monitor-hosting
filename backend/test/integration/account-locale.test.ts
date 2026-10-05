import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { LANGUAGES, listLanguages } from '../../src/i18n/languages.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/**
 * The language and the formats of an account (IB2): GET and PUT /v1/me/locale, `localePrefs` in GET /v1/me, the language a new account or a waiting-list
 * entry gets, and the 409 `recipients_follow_account` that asks before the language of the account takes the recipients that follow it with it.
 * Migration 041 itself is in migration-041.test.ts; the rules of the pure parts (stored form, Accept-Language, country) are in unit/i18n-registration.test.ts.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const signupBody = { password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } };
const newEmail = () => `lc-${randomUUID().slice(0, 8)}@example.test`;
const signupWith = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}, email = newEmail()) => h.api('POST', '/v1/signup', { body: { email, ...signupBody, ...extra }, headers });
/** a signup without the default `locale: 'pl'` of the helper body */
const signupBare = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
  const { locale: _drop, ...rest } = signupBody;
  return h.api('POST', '/v1/signup', { body: { email: newEmail(), ...rest, ...extra }, headers });
};
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const accountRow = async (accountId: string) => (await h.ctx.db.query('SELECT locale, locale_format, locale_source, timezone FROM accounts WHERE id=$1', [accountId])).rows[0] as {
  locale: string; locale_format: Record<string, unknown>; locale_source: string; timezone: string;
};
const getLocale = (token: string) => h.api('GET', '/v1/me/locale', { token });
const putLocale = (token: string, body: unknown) => h.api('PUT', '/v1/me/locale', { token, body });
const prefs = (localePrefs: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({ localePrefs, ...rest });
const audits = async (accountId: string) => (await h.ctx.db.query(`SELECT actor_type, meta FROM audit_log WHERE action='account.locale_changed' AND entity_id=$1 ORDER BY id`, [accountId])).rows as Array<{ actor_type: string; meta: any }>;
const openUs = () => h.ctx.db.query(`UPDATE regions SET status='active' WHERE key='us-east'`);
async function user(extra: Record<string, unknown> = {}) {
  const r = await signupWith(extra);
  expect(r.status).toBe(201);
  return { id: r.json.accountId as string, token: r.json.session.token as string };
}
async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}
const addRecipient = async (accountId: string, name: string, o: { enabled?: boolean; locale?: string | null; format?: object | null } = {}) => (await h.ctx.db.query(
  `INSERT INTO alert_recipients(account_id, chat_id, name, enabled, locale, locale_format) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
  [accountId, `chat-${randomUUID().slice(0, 8)}`, name, o.enabled ?? true, o.locale ?? null, o.format ? JSON.stringify(o.format) : null],
)).rows[0].id as string;
const recipients = async (accountId: string) => (await h.ctx.db.query('SELECT name, enabled, locale, locale_format FROM alert_recipients WHERE account_id=$1 ORDER BY name', [accountId])).rows as Array<{ name: string; enabled: boolean; locale: string | null; locale_format: Record<string, unknown> | null }>;

describe('GET /v1/me/locale', () => {
  it('shows the language of a new account as a default, with the zone and every language of the registry', async () => {
    const u = await user();
    const r = await getLocale(u.token);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      localePrefs: { language: 'pl', region: 'PL', hourCycle: null, decimal: null, weekStart: null, source: 'default' },
      timeZone: 'Europe/Warsaw',
      languages: listLanguages(),
    });
  });

  it('lists the nine languages with their regions, the default first, and says which are complete: English and Polish today', async () => {
    const u = await user();
    const { languages } = (await getLocale(u.token)).json as { languages: { lang: string; regions: string[]; complete: boolean }[] };
    expect(languages.map((l) => l.lang)).toEqual(['en', 'pl', 'de', 'cs', 'sk', 'uk', 'es', 'fr', 'nl']);
    expect(languages.find((l) => l.lang === 'en')?.regions).toEqual(['GB', 'US', 'CA']);
    expect(languages.find((l) => l.lang === 'fr')?.regions).toEqual(['FR', 'CA']);
    expect(languages.filter((l) => l.complete).map((l) => l.lang)).toEqual(['en', 'pl']);
  });

  it('GET /v1/me carries the same localePrefs, and the stored locale as the string it always was', async () => {
    const u = await user();
    const me = (await h.api('GET', '/v1/me', { token: u.token })).json;
    expect(me.locale).toBe('pl');
    expect(me.localePrefs).toEqual((await getLocale(u.token)).json.localePrefs);
    // an old account: a stored `de`, no choice made
    await h.ctx.db.query(`UPDATE accounts SET locale='de' WHERE id=$1`, [u.id]);
    expect((await h.api('GET', '/v1/me', { token: u.token })).json).toMatchObject({ locale: 'de', localePrefs: { language: 'de', region: 'DE', source: 'default' } });
  });

  it('needs a session, and is not for an administrator (the customer routes answer 403 forbidden)', async () => {
    const anon = await h.api('GET', '/v1/me/locale');
    expect(anon.status).toBe(401);
    const admin = await makeAdmin();
    const r = await getLocale(admin.token);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('forbidden');
    expect((await putLocale(admin.token, prefs({ language: 'en' }))).status).toBe(403);
  });

  it('GET /v1/me of an administrator has localePrefs too (the default: English)', async () => {
    const admin = await makeAdmin();
    const me = (await h.api('GET', '/v1/me', { token: admin.token })).json;
    expect(me).toMatchObject({ locale: 'en', localePrefs: { language: 'en', region: 'GB', hourCycle: null, decimal: null, weekStart: null, source: 'default' } });
  });
});

describe('PUT /v1/me/locale', () => {
  it('saves the overrides of the same language, as the choice of the owner', async () => {
    const u = await user();
    const r = await putLocale(u.token, prefs({ language: 'pl', region: 'PL', hourCycle: 'h12', decimal: 'point', weekStart: 7 }));
    expect(r.status).toBe(200);
    expect(r.json.localePrefs).toEqual({ language: 'pl', region: 'PL', hourCycle: 'h12', decimal: 'point', weekStart: 7, source: 'user' });
    expect(await accountRow(u.id)).toEqual({ locale: 'pl', locale_format: { hourCycle: 'h12', decimal: 'point', weekStart: 7 }, locale_source: 'user', timezone: 'Europe/Warsaw' });
    expect((await getLocale(u.token)).json).toEqual(r.json);
    expect((await h.api('GET', '/v1/me', { token: u.token })).json.localePrefs).toEqual(r.json.localePrefs);
  });

  it('stores the bare language for the default region and the full tag for another: pl-PL is pl, en-GB is en, en-US stays en-US', async () => {
    const u = await user();
    for (const [body, stored] of [
      [{ language: 'en', region: 'US' }, 'en-US'],
      [{ language: 'en', region: 'GB' }, 'en'],
      [{ language: 'en', region: 'CA' }, 'en-CA'],
      [{ language: 'en' }, 'en'],
      [{ language: 'fr', region: 'CA' }, 'fr-CA'],
      [{ language: 'fr' }, 'fr'],
      [{ language: 'pl', region: 'pl' }, 'pl'], // the case of the region does not matter
      [{ language: 'en', region: 'us' }, 'en-US'],
    ] as const) {
      const r = await putLocale(u.token, prefs(body, { followers: 'follow' }));
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect((await accountRow(u.id)).locale, JSON.stringify(body)).toBe(stored);
      expect(r.json.localePrefs.language, JSON.stringify(body)).toBe(body.language);
      expect(r.json.localePrefs.region, JSON.stringify(body)).toBe(('region' in body ? body.region : LANGUAGES.find((l) => l.code === body.language)!.regions[0]).toUpperCase());
    }
  });

  it('replaces the overrides as a whole: what is not sent is "what the region does" again', async () => {
    const u = await user();
    await putLocale(u.token, prefs({ language: 'pl', hourCycle: 'h12', decimal: 'point', weekStart: 6 }));
    const r = await putLocale(u.token, prefs({ language: 'pl', hourCycle: 'h23' }));
    expect(r.json.localePrefs).toMatchObject({ hourCycle: 'h23', decimal: null, weekStart: null });
    expect((await accountRow(u.id)).locale_format).toEqual({ hourCycle: 'h23' });
    const reset = await putLocale(u.token, prefs({ language: 'pl', hourCycle: null, decimal: null, weekStart: null }));
    expect(reset.json.localePrefs).toMatchObject({ hourCycle: null, decimal: null, weekStart: null });
    expect((await accountRow(u.id)).locale_format).toEqual({});
  });

  it('changes the zone only when it is sent, and takes UTC as a zone', async () => {
    const u = await user();
    expect((await putLocale(u.token, prefs({ language: 'pl' }))).json.timeZone).toBe('Europe/Warsaw');
    const r = await putLocale(u.token, prefs({ language: 'pl' }, { timeZone: 'America/New_York' }));
    expect(r.json.timeZone).toBe('America/New_York');
    expect((await accountRow(u.id)).timezone).toBe('America/New_York');
    expect((await putLocale(u.token, prefs({ language: 'pl', hourCycle: 'h12' }))).json.timeZone).toBe('America/New_York');
    expect((await putLocale(u.token, prefs({ language: 'pl' }, { timeZone: 'UTC' }))).json.timeZone).toBe('UTC');
    expect((await putLocale(u.token, prefs({ language: 'pl' }, { timeZone: 'Europe/Kyiv' }))).status).toBe(200); // a zone the Intl list of canonical names lacks
  });

  it('the same values again are not a change: no write, no audit; the first save of a default makes it the choice of the owner', async () => {
    const u = await user();
    expect(await audits(u.id)).toEqual([]);
    const first = await putLocale(u.token, prefs({ language: 'pl' })); // the very values the account has, but now chosen
    expect(first.json.localePrefs.source).toBe('user');
    expect(await audits(u.id)).toHaveLength(1);
    const second = await putLocale(u.token, prefs({ language: 'pl', region: 'PL' }));
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await audits(u.id)).toHaveLength(1);
  });

  it('writes an audit entry with what changed: the locale, the overrides, the source and, when it moved, the zone', async () => {
    const u = await user();
    await putLocale(u.token, prefs({ language: 'en', region: 'US', hourCycle: 'h12' }, { timeZone: 'America/New_York' }));
    expect(await audits(u.id)).toEqual([{
      actor_type: 'customer',
      meta: {
        from: { locale: 'pl', format: {}, source: 'default' },
        to: { locale: 'en-US', format: { hourCycle: 'h12' }, source: 'user' },
        timeZone: { from: 'Europe/Warsaw', to: 'America/New_York' },
      },
    }]);
    const admin = await makeAdmin();
    const logs = (await h.api('GET', '/v1/admin/logs?who=all', { token: admin.token })).json as Array<{ text: string }>;
    expect(logs.map((l) => l.text)).toContain('Changed the account language and formats');
  });

  it('a country that is declared or changed later never changes the language', async () => {
    const u = await user({ locale: 'en' });
    expect(await accountRow(u.id)).toMatchObject({ locale: 'en', locale_source: 'default' });
    expect((await h.api('PUT', '/v1/me/country', { token: u.token, body: { country: 'PL' } })).status).toBe(200);
    expect(await accountRow(u.id)).toMatchObject({ locale: 'en', locale_source: 'default' });
    await putLocale(u.token, prefs({ language: 'pl' }));
    expect((await h.api('PUT', '/v1/me/country', { token: u.token, body: { country: 'DE' } })).status).toBe(200);
    expect((await accountRow(u.id)).locale).toBe('pl');
  });

  const invalid: [string, unknown, string][] = [
    ['no localePrefs', {}, 'localePrefs'],
    ['a body that is no object', 'pl', '(body)'],
    ['an unknown language', prefs({ language: 'xx' }), 'localePrefs.language'],
    ['no language', prefs({ region: 'PL' }), 'localePrefs.language'],
    ['a language as a tag', prefs({ language: 'pl-PL' }), 'localePrefs.language'],
    ['a region the language is not offered with', prefs({ language: 'en', region: 'PL' }), 'localePrefs.region'],
    ['a region that is no region', prefs({ language: 'pl', region: 'POL' }), 'localePrefs.region'],
    ['a region of another language', prefs({ language: 'de', region: 'AT' }), 'localePrefs.region'],
    ['hourCycle h24', prefs({ language: 'pl', hourCycle: 'h24' }), 'localePrefs.hourCycle'],
    ['decimal as the sign', prefs({ language: 'pl', decimal: ',' }), 'localePrefs.decimal'],
    ['weekStart 2', prefs({ language: 'pl', weekStart: 2 }), 'localePrefs.weekStart'],
    ['weekStart as a string', prefs({ language: 'pl', weekStart: '1' }), 'localePrefs.weekStart'],
    ['a key of localePrefs that is not one', prefs({ language: 'pl', dateOrder: 'dmy' }), 'localePrefs'],
    ['a key of the body that is not one', { ...prefs({ language: 'pl' }), country: 'PL' }, '(body)'],
    ['followers that is neither keep nor follow', prefs({ language: 'pl' }, { followers: 'both' }), 'followers'],
    ['a zone that is not one', prefs({ language: 'pl' }, { timeZone: 'Nope/Zone' }), 'timeZone'],
    ['a zone that is not a string', prefs({ language: 'pl' }, { timeZone: 5 }), 'timeZone'],
  ];
  for (const [name, body, field] of invalid) {
    it(`refuses ${name}: 422 validation_error on ${field}, nothing is written`, async () => {
      const u = await user();
      const before = await accountRow(u.id);
      const r = await putLocale(u.token, body);
      expect(r.status).toBe(422);
      expect(r.headers['content-type']).toContain('application/problem+json');
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors.map((e: { field: string }) => e.field)).toContain(field);
      expect(await accountRow(u.id)).toEqual(before);
      expect(await audits(u.id)).toEqual([]);
    });
  }

  it('needs a session', async () => {
    expect((await h.api('PUT', '/v1/me/locale', { body: prefs({ language: 'pl' }) })).status).toBe(401);
  });
});

describe('PUT /v1/me/locale: the recipients that follow the language of the account', () => {
  /** an account that chose Polish with a 12 h clock, and four recipients: two that follow it, one switched off that follows it, one with a language of its own */
  async function family() {
    const u = await user();
    await putLocale(u.token, prefs({ language: 'pl', hourCycle: 'h12' }));
    await addRecipient(u.id, 'Anna');
    await addRecipient(u.id, 'Basia');
    await addRecipient(u.id, 'Celina', { enabled: false });
    await addRecipient(u.id, 'Dieter', { locale: 'de', format: { weekStart: 1 } });
    return u;
  }

  it('asks before the language changes: 409 recipients_follow_account with how many, and nothing is written', async () => {
    const u = await family();
    const before = { account: await accountRow(u.id), recipients: await recipients(u.id), audits: await audits(u.id) };
    const r = await putLocale(u.token, prefs({ language: 'en' }, { timeZone: 'America/New_York' }));
    expect(r.status).toBe(409);
    expect(r.headers['content-type']).toContain('application/problem+json');
    expect(r.json).toMatchObject({ code: 'recipients_follow_account', status: 409, recipientsFollowing: 2 }); // the two that are on; the switched-off one is not counted
    expect(r.json.detail).toContain('2 people');
    expect(await accountRow(u.id)).toEqual(before.account); // not the language, not the zone
    expect(await recipients(u.id)).toEqual(before.recipients);
    expect(await audits(u.id)).toEqual(before.audits);
  });

  it('says "1 person" for one', async () => {
    const u = await user();
    await addRecipient(u.id, 'Anna');
    const r = await putLocale(u.token, prefs({ language: 'en' }));
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ recipientsFollowing: 1 });
    expect(r.json.detail).toContain('1 person gets');
  });

  it('followers: follow lets them change with the account, and they keep following', async () => {
    const u = await family();
    const r = await putLocale(u.token, prefs({ language: 'en' }, { followers: 'follow' }));
    expect(r.status).toBe(200);
    expect(r.json.localePrefs).toMatchObject({ language: 'en', region: 'GB', hourCycle: null, source: 'user' });
    expect((await recipients(u.id)).map((x) => [x.name, x.locale, x.locale_format])).toEqual([['Anna', null, null], ['Basia', null, null], ['Celina', null, null], ['Dieter', 'de', { weekStart: 1 }]]);
    const all = await audits(u.id);
    expect(all).toHaveLength(2); // the first is the 12 h clock of family()
    expect(all[1]!.meta).toMatchObject({ from: { locale: 'pl' }, to: { locale: 'en' }, followers: 'follow', recipients: 2, pinned: 0 });
  });

  it('followers: keep pins every recipient that followed (the switched-off one too) to the language and formats the account had; the one with its own language is not touched', async () => {
    const u = await family();
    const r = await putLocale(u.token, prefs({ language: 'en', region: 'US' }, { followers: 'keep' }));
    expect(r.status).toBe(200);
    expect(await accountRow(u.id)).toMatchObject({ locale: 'en-US', locale_format: {}, locale_source: 'user' });
    expect((await recipients(u.id)).map((x) => [x.name, x.enabled, x.locale, x.locale_format])).toEqual([
      ['Anna', true, 'pl', { hourCycle: 'h12' }],
      ['Basia', true, 'pl', { hourCycle: 'h12' }],
      ['Celina', false, 'pl', { hourCycle: 'h12' }],
      ['Dieter', true, 'de', { weekStart: 1 }],
    ]);
    expect((await audits(u.id))[1]!.meta).toMatchObject({ followers: 'keep', recipients: 2, pinned: 3 });
  });

  it('pins no formats when the account had none, and the answer to the question can come in the second request after the 409', async () => {
    const u = await user();
    await addRecipient(u.id, 'Anna');
    expect((await putLocale(u.token, prefs({ language: 'en' }))).status).toBe(409);
    expect((await putLocale(u.token, prefs({ language: 'en' }, { followers: 'keep' }))).status).toBe(200);
    expect((await recipients(u.id)).map((x) => [x.locale, x.locale_format])).toEqual([['pl', null]]);
    // the account is English now and Anna still gets Polish; a recipient added after follows the account
    await addRecipient(u.id, 'Basia');
    expect((await putLocale(u.token, prefs({ language: 'en', region: 'US' }))).status).toBe(200); // the language did not change: no question
  });

  it('does not ask when the language stays: a new region or new overrides change how times and numbers are written, not the language of an alarm; followers is ignored', async () => {
    const u = await family();
    const before = await recipients(u.id);
    expect((await putLocale(u.token, prefs({ language: 'pl', hourCycle: 'h23', decimal: 'point' }))).status).toBe(200);
    expect((await putLocale(u.token, prefs({ language: 'pl', weekStart: 7 }, { followers: 'keep' }))).status).toBe(200);
    expect(await recipients(u.id)).toEqual(before);
    expect((await audits(u.id)).every((a) => !('followers' in a.meta))).toBe(true);
  });

  it('does not ask when nobody follows: no recipient, only switched-off ones, or only ones with a language of their own', async () => {
    const none = await user();
    expect((await putLocale(none.token, prefs({ language: 'en' }))).status).toBe(200);

    const off = await user();
    await addRecipient(off.id, 'Celina', { enabled: false });
    await addRecipient(off.id, 'Dieter', { locale: 'de' });
    expect((await putLocale(off.token, prefs({ language: 'en' }))).status).toBe(200);
    expect((await recipients(off.id)).map((x) => [x.name, x.locale])).toEqual([['Celina', null], ['Dieter', 'de']]); // the switched-off one will follow the new language
  });

  it("counts and pins the recipients of this account only", async () => {
    const mine = await user();
    const other = await user();
    await addRecipient(mine.id, 'Anna');
    await addRecipient(other.id, 'Zofia');
    await addRecipient(other.id, 'Zenon');
    const r = await putLocale(mine.token, prefs({ language: 'en' }));
    expect(r.json).toMatchObject({ recipientsFollowing: 1 });
    expect((await putLocale(mine.token, prefs({ language: 'en' }, { followers: 'keep' }))).status).toBe(200);
    expect((await recipients(other.id)).map((x) => x.locale)).toEqual([null, null]);
    expect((await accountRow(other.id)).locale).toBe('pl');
  });
});

describe('POST /v1/signup: the language of a new account', () => {
  const stored = async (r: { json: { accountId: string } }) => accountRow(r.json.accountId);

  it('stores the tag in its short form: the bare language for the default region, the full tag for another; the source is a default', async () => {
    for (const [sent, expected] of [['pl', 'pl'], ['pl-PL', 'pl'], ['en', 'en'], ['en-GB', 'en'], ['en-US', 'en-US'], ['de', 'de'], ['de-DE', 'de'], ['cs-CZ', 'cs'], ['fr-CA', 'fr-CA'], ['EN-us', 'en-US']]) {
      const r = await signupWith({ locale: sent });
      expect(r.status, sent).toBe(201);
      expect(await stored(r), sent).toMatchObject({ locale: expected, locale_format: {}, locale_source: 'default' });
    }
  });

  it('completes a bare language with the region of the declared country when the country has that language, and only then', async () => {
    await openUs();
    for (const [locale, country, expected] of [['en', 'US', 'en-US'], ['en', 'CA', 'en-CA'], ['fr', 'CA', 'fr-CA'], ['en', 'GB', 'en'], ['pl', 'DE', 'pl'], ['en-GB', 'US', 'en'], ['de', 'PL', 'de']] as const) {
      const r = await signupWith({ locale, country });
      expect(r.status, `${locale} ${country}`).toBe(201);
      expect((await stored(r)).locale, `${locale} ${country}`).toBe(expected);
    }
  });

  it('without a locale: Accept-Language, then the country, then English', async () => {
    expect((await stored(await signupBare())).locale).toBe('en');
    expect((await stored(await signupBare({}, { 'accept-language': 'pl-PL,pl;q=0.9,en;q=0.8' }))).locale).toBe('pl');
    expect((await stored(await signupBare({}, { 'accept-language': 'en-AU,en;q=0.9' }))).locale).toBe('en');
    expect((await stored(await signupBare({}, { 'accept-language': 'ja,de;q=0.5' }))).locale).toBe('de');
    expect((await stored(await signupBare({ country: 'PL' }))).locale).toBe('pl');
    expect((await stored(await signupBare({ country: 'CZ' }, { 'accept-language': 'ja' }))).locale).toBe('cs');
    expect((await stored(await signupBare({ country: 'AT' }))).locale).toBe('en');
    expect((await stored(await signupBare({ locale: 'pl' }, { 'accept-language': 'de' }))).locale).toBe('pl'); // what the client says beats the header
  });

  it('refuses a language that is not in the registry or a region it is not offered with: 422 validation_error on `locale`, no account', async () => {
    const before = await n('SELECT count(*) AS n FROM accounts');
    for (const locale of ['xx', 'en-PL', 'de-AT', 'not a tag', '', 'x'.repeat(40), 5, null, ['pl']]) {
      const r = await signupWith({ locale });
      expect(r.status, String(locale)).toBe(422);
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors[0]).toMatchObject({ field: 'locale' });
    }
    expect(await n('SELECT count(*) AS n FROM accounts')).toBe(before);
  });

  it('keeps accepting what the front sent until now: en, pl, de', async () => {
    for (const locale of ['en', 'pl', 'de']) expect((await signupWith({ locale })).status, locale).toBe(201);
  });
});

describe('POST /v1/waitlist: the language of an entry', () => {
  const join = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => h.api('POST', '/v1/waitlist', { body: { email: newEmail(), consent: true, ...extra }, headers });
  const localeOf = async (email: string) => (await h.ctx.db.query('SELECT locale FROM waitlist WHERE lower(email)=lower($1)', [email])).rows[0].locale as string;

  /** joins the list and returns the language stored for the entry */
  async function joined(extra: Record<string, unknown>, headers: Record<string, string> = {}): Promise<string> {
    const email = newEmail();
    expect((await join({ email, ...extra }, headers)).status).toBe(202);
    return localeOf(email);
  }

  // POST /v1/waitlist answers at most 5 requests a minute per address: a test joins at most 4 times
  it('stores the tag in the short form, and completes a bare language with the country (also for a region that is not open yet: that is what the list is for)', async () => {
    expect(await joined({ locale: 'pl-PL' })).toBe('pl');
    expect(await joined({ locale: 'en-US' })).toBe('en-US');
    expect(await joined({ locale: 'en', country: 'US' })).toBe('en-US');
    expect(await joined({ locale: 'de' })).toBe('de');
  });

  it('falls back like the sign-up: Accept-Language, then the country, then English', async () => {
    expect(await joined({})).toBe('en');
    expect(await joined({}, { 'accept-language': 'pl' })).toBe('pl');
    expect(await joined({ country: 'CZ' })).toBe('cs');
  });

  it('refuses a language that is not in the registry: 422 on `locale`', async () => {
    for (const locale of ['xx', 'en-PL']) {
      const r = await join({ locale });
      expect(r.status).toBe(422);
      expect(r.json.errors[0]).toMatchObject({ field: 'locale' });
    }
  });
});

describe('the contract in openapi.yaml', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));

  it('lists the languages of the registry, in its order, in LocalePrefs, LocaleRequest and the paths of the account locale', () => {
    const codes = LANGUAGES.map((l) => l.code);
    expect(spec.components.schemas.LocalePrefs.properties.language.enum).toEqual(codes);
    expect(spec.components.schemas.LocaleRequest.properties.localePrefs.properties.language.enum).toEqual(codes);
    expect(Object.keys(spec.paths['/v1/me/locale']).sort()).toEqual(['get', 'put']);
    expect(Object.keys(spec.paths['/v1/me/locale'].put.responses).sort()).toEqual(['200', '401', '403', '409', '422', '429', '500']);
  });

  it('documents what the 409 carries and names its code', () => {
    expect(spec.components.schemas.Problem.properties.recipientsFollowing).toMatchObject({ type: 'integer' });
    expect(spec.components.schemas.Problem.properties.code.description).toContain('recipients_follow_account');
  });

  it('puts localePrefs in Me and a LocaleTag in the sign-up and the waiting list, no longer the enum of three languages', () => {
    expect(spec.components.schemas.Me.required).toContain('localePrefs');
    expect(spec.components.schemas.Me.properties.localePrefs.$ref).toBe('#/components/schemas/AccountLocalePrefs');
    expect(spec.components.schemas.SignupRequest.properties.locale.$ref).toBe('#/components/schemas/LocaleTag');
    expect(spec.components.schemas.WaitlistRequest.properties.locale.$ref).toBe('#/components/schemas/LocaleTag');
  });
});
