import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { migrate } from '../../src/db.js';
import { verifiedChannelSql } from '../../src/services/alert-channels.js';
import { migrationsUpTo, runRollback } from '../helpers/rollback-step.js';

/*
 * AUD-128: kroki ręczne, które 09-rollback.sh wypisuje przy STOP (043, 056 i 074), wykonane DOSŁOWNIE (tekst z wyjścia skryptu, tak jak skopiuje go
 * operator) na bazie ze wszystkimi migracjami. Mają wyłączyć dokładnie tych odbiorców, te kanały i te telefony, przy których stary kod zachowałby się
 * źle, nie ruszyć nikogo, do kogo alarm dalej dojdzie, a zapytania „po powrocie” mają przywrócić stan sprzed kroków.
 */
let adminUrl = '';
const dbName = `trollback_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
let db: pg.Pool;
const urlOf = (name: string) => adminUrl.replace(/\/[^/]*$/, `/${name}`);
async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${dbName}`);
  db = new pg.Pool({ connectionString: urlOf(dbName), max: 2 });
  await migrate(db);
});
afterAll(async () => {
  db.on('error', () => {});
  await db.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});

/** zapytania z wyjścia 09 dla jednej migracji: [przed cofnięciem: SELECT, UPDATE], po powrocie: UPDATE z <zapisane id> */
function stepsFor(out: string, file: string): { select: string; disable: string; restore: string } {
  const section = out.split('--- ').find((s) => s.startsWith(`${file}\n`));
  expect(section, `kroki dla ${file} w wyjściu 09`).toBeDefined();
  const sql = section!.split('\n').filter((l) => /^ {4}(SELECT|UPDATE) .+;$/.test(l)).map((l) => l.trim());
  expect(sql).toHaveLength(3);
  return { select: sql[0]!, disable: sql[1]!, restore: sql[2]! };
}
// wiersze z pg są typu any: rzutowania w tym pliku tylko nazywają typ kolumny (uuid → string, boolean → boolean), który zwraca sterownik pg
const ids = async (sql: string) => (await db.query(sql)).rows.map((r) => Object.values(r)[0] as string).sort();
const withIds = (restore: string, list: string[]) => restore.replace('<zapisane id>', list.map((x) => `'${x}'`).join(', '));
const enabledOf = async (table: 'alert_recipients' | 'alert_channels') =>
  Object.fromEntries((await db.query(`SELECT id, enabled FROM ${table} ORDER BY id`)).rows.map((r) => [r.id as string, r.enabled as boolean]));

describe('09-rollback.sh: kroki ręczne 043 i 056 na prawdziwym schemacie', () => {
  it('wyłączają dokładnie odbiorców i kanały, z którymi stary kod działa źle; po powrocie wszystko wraca', async () => {
    const out = runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('042') }).out;
    const s043 = stepsFor(out, '043_alert_channels.sql');
    const s056 = stepsFor(out, '056_alert_channel_verification.sql');

    const account = (await db.query(`INSERT INTO accounts(email, email_verified_at) VALUES ('rodzic@example.test', now()) RETURNING id`)).rows[0].id as string;
    const rec = async (name: string, chatId: string | null, o: { owner?: boolean; enabled?: boolean } = {}) =>
      (await db.query(`INSERT INTO alert_recipients(account_id, name, chat_id, is_owner, enabled) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [account, name, chatId, o.owner ?? false, o.enabled ?? true])).rows[0].id as string;
    const ch = async (recipient: string, kind: string, address: string, o: { verified?: boolean; enabled?: boolean; failed?: boolean; grace?: boolean; deadlineDays?: number | null } = {}) =>
      (await db.query(
        `INSERT INTO alert_channels(recipient_id, kind, address, verified_at, enabled, failed_at, verify_grace, verify_deadline)
         VALUES ($1,$2,$3,CASE WHEN $4 THEN now() END,$5,CASE WHEN $6 THEN now() END,$7,CASE WHEN $8::int IS NULL THEN NULL ELSE now() + make_interval(days => $8::int) END) RETURNING id`,
        [recipient, kind, address, o.verified ?? false, o.enabled ?? true, o.failed ?? false, o.grace ?? false, o.deadlineDays ?? null])).rows[0].id as string;

    // 043: stary kod wysyła Telegram do każdego włączonego odbiorcy (chat_id NULL = telegram_send_failed, 403 = wyłącza całego odbiorcę)
    const owner = await rec('Właściciel', null, { owner: true });
    await ch(owner, 'push', 'devices', { verified: true });
    const smsOnly = await rec('Babcia', null);
    const s1 = await ch(smsOnly, 'sms', '+48600000001', { verified: true });
    const tgLive = await rec('Tata', '1001');
    await ch(tgLive, 'telegram', '1001', { verified: true });
    const tgBlocked = await rec('Ciocia', '1002');
    await ch(tgBlocked, 'telegram', '1002', { verified: true, enabled: false, failed: true });
    await ch(tgBlocked, 'sms', '+48600000002', { verified: true });
    const tgPaused = await rec('Wujek', '1003');
    await ch(tgPaused, 'telegram', '1003', { verified: true, enabled: false });
    const legacy = await rec('Dopisany starym kodem', '1004'); // sam chat_id, kanał doda syncLegacyChats nowego kodu
    const off = await rec('Wyłączony', null, { enabled: false });

    // 056: nowy kod wysyła e-mail i SMS tylko na adres potwierdzony albo w ważnym okresie przejściowym
    const eVerified = await ch(tgLive, 'email', 'tata@example.test', { verified: true });
    const ePending = await ch(tgLive, 'email', 'literowka@example.test');
    const eGrace = await ch(tgLive, 'email', 'grace@example.test', { grace: true, deadlineDays: 5 });
    const eGraceNoRequest = await ch(tgLive, 'email', 'grace-bez-prosby@example.test', { grace: true });
    const eLapsed = await ch(tgLive, 'email', 'po-terminie@example.test', { grace: true, deadlineDays: -1 });
    const sPending = await ch(tgLive, 'sms', '+48600000003');
    await ch(tgLive, 'sms', '+48600000004', { enabled: false });

    const recipientsBefore = await enabledOf('alert_recipients');
    const channelsBefore = await enabledOf('alert_channels');

    const r043 = await ids(s043.select);
    expect(r043).toEqual([owner, smsOnly, tgBlocked, tgPaused].sort());
    const c056 = await ids(s056.select);
    expect(c056).toEqual([ePending, eLapsed, sPending].sort());
    // ten sam zbiór co z warunku nowego kodu (alert-channels.ts verifiedChannelSql): włączone kanały, do których nowy kod nie wysyła
    expect(await ids(`SELECT c.id FROM alert_channels c WHERE c.enabled AND NOT ${verifiedChannelSql('c', 'now()')}`)).toEqual(c056);

    await db.query(s043.disable);
    await db.query(s056.disable);
    const recipientsAfter = await enabledOf('alert_recipients');
    for (const [id, was] of Object.entries(recipientsBefore)) expect(recipientsAfter[id], id).toBe(r043.includes(id) ? false : was);
    const channelsAfter = await enabledOf('alert_channels');
    for (const [id, was] of Object.entries(channelsBefore)) expect(channelsAfter[id], id).toBe(c056.includes(id) ? false : was);
    // stary kod sprzed 043 widzi tylko odbiorców z działającym czatem (albo z samym chat_id bez kanału) – żadnego telegram_send_failed ani 403
    expect(await ids(`SELECT id FROM alert_recipients WHERE enabled ORDER BY id`)).toEqual([tgLive, legacy].sort());
    // stary kod 043–055 (enabled AND failed_at IS NULL) wysyła e-mail i SMS tylko tam, gdzie wysłałby nowy kod
    expect(await ids(`SELECT c.id FROM alert_channels c WHERE c.enabled AND c.failed_at IS NULL AND c.kind IN ('sms','email') AND NOT ${verifiedChannelSql('c', 'now()')}`)).toEqual([]);
    expect(channelsAfter[eVerified]).toBe(true);
    expect(channelsAfter[eGrace]).toBe(true);
    expect(channelsAfter[eGraceNoRequest]).toBe(true);
    expect(channelsAfter[s1]).toBe(true);
    expect(recipientsAfter[off]).toBe(false);

    await db.query(withIds(s043.restore, r043));
    await db.query(withIds(s056.restore, c056));
    expect(await enabledOf('alert_recipients')).toEqual(recipientsBefore);
    expect(await enabledOf('alert_channels')).toEqual(channelsBefore);
  });
});

describe('09-rollback.sh: krok ręczny 074 (telefony opiekunów) na prawdziwym schemacie', () => {
  it('zawiesza tylko żywe telefony opiekunów; po powrocie wracają, chyba że ta instalacja zalogowała się w międzyczasie na nowo', async () => {
    const s074 = stepsFor(runRollback({ db: migrationsUpTo('074'), api: migrationsUpTo('073') }).out, '074_app_pairing_codes.sql');
    const account = (await db.query(`INSERT INTO accounts(email, email_verified_at) VALUES ('opiekunowie@example.test', now()) RETURNING id`)).rows[0].id as string;
    const babcia = (await db.query(`INSERT INTO alert_recipients(account_id, name) VALUES ($1, 'Babcia') RETURNING id`, [account])).rows[0].id as string;
    const phone = async (role: 'owner' | 'caregiver', o: { revoked?: boolean; install?: string } = {}) => (await db.query(
      `INSERT INTO app_devices(account_id, role, recipient_id, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at, revoked_at)
       VALUES ($1,$2,$3,$4,'android','com.glucarehub.app',$5,now(),$6,now() + interval '90 days',now(),now(),CASE WHEN $7 THEN now() END) RETURNING id`,
      [account, role, role === 'caregiver' ? babcia : null, o.install ?? randomUUID(), role === 'caregiver' ? 'pairing' : 'pwd', randomUUID(), o.revoked ?? false],
    )).rows[0].id as string;
    const owner = await phone('owner');
    const live = await phone('caregiver');
    const reinstalled = randomUUID();
    const relogged = await phone('caregiver', { install: reinstalled });
    const gone = await phone('caregiver', { revoked: true });

    const saved = await ids(s074.select);
    expect(saved).toEqual([live, relogged].sort());
    await db.query(s074.disable);
    expect(await ids(`SELECT id FROM app_devices WHERE revoked_at IS NULL AND account_id = '${account}'`)).toEqual([owner]);
    expect(await ids(`SELECT id FROM app_devices WHERE revoked_reason = 'rollback'`)).toEqual(saved);
    // w czasie cofnięcia ta sama instalacja zalogowała się starym kodem jako właściciel: jej zawieszony telefon opiekuna nie wraca (jeden żywy install_id)
    const newOwner = await phone('owner', { install: reinstalled });
    await db.query(withIds(s074.restore, saved));
    expect(await ids(`SELECT id FROM app_devices WHERE revoked_at IS NULL AND account_id = '${account}'`)).toEqual([owner, live, newOwner].sort());
    expect((await db.query('SELECT revoked_reason FROM app_devices WHERE id=$1', [gone])).rows[0].revoked_reason).toBeNull();
  });
});
