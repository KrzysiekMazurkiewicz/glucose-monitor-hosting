import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * 041_locale_model (IB2) i 043_alert_channels (P15) dodają tę samą kolumnę alert_recipients.locale: nakładają się w obu kolejnościach, a `-- down:` żadnej z nich nie może zdjąć kolumny,
 * dopóki druga jest wdrożona (zdjęcie to jednowierszowy warunkowy blok DO). Test pochodzi z drugiego przeglądu QA (qa-p15), przepisany na konwencje repozytorium.
 */
const F041 = '041_locale_model.sql';
const F043 = '043_alert_channels.sql';
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t041x_pre_${suffix}`; // migracje do 042 bez 041 (i bez 043)
let dbName = '';
let db: pg.Pool;
const dirs: string[] = [];
const urlOf = (name: string) => adminUrl.replace(/\/[^/]*$/, `/${name}`);
async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}
/** katalog z migracjami spełniającymi warunek (kopie plików) */
function dirWith(pred: (name: string) => boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  dirs.push(dir);
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith('.sql') && pred(f)) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  return dir;
}
const num = (f: string) => Number(f.slice(0, 3));
/** wiersze po `-- down:` jako instrukcje (runner ich nie wykonuje); jednowierszowy warunkowy `DO $$ … $$;` też jest instrukcją */
const downOf = (file: string) => {
  const lines = readFileSync(join(MIGRATIONS_DIR, file), 'utf8').split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DROP|DO \$\$)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter(Boolean);
};
const runDown = async (file: string) => { for (const st of downOf(file)) await db.query(st); };

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, dirWith((f) => num(f) <= 42 && f !== F041)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t041x_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await adminQuery(`CREATE DATABASE ${dbName} TEMPLATE ${TEMPLATE}`);
  db = new pg.Pool({ connectionString: urlOf(dbName), max: 5 });
});
afterEach(async () => {
  db.on('error', () => {});
  await db.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});
afterAll(async () => {
  await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function seedRecipients() {
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const rec = async (chat: string | null, name: string, locale: string | null, owner = false) =>
    (await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, locale, is_owner) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [account, chat, name, locale, owner])).rows[0].id as string;
  return { account, kamil: await rec('111', 'Kamil', 'en'), ola: await rec('222', 'Ola', 'uk'), owner: await rec(null, 'Wl', null, true) };
}
const cols = async (table: string) => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name=$1 ORDER BY column_name`, [table])).rows.map((r) => r.column_name as string);
const constraints = async (table: string) => (await db.query(`SELECT conname FROM pg_constraint WHERE conrelid=$1::regclass ORDER BY conname`, [table])).rows.map((r) => r.conname as string);
const both = () => migrate(db, dirWith((f) => num(f) <= 43));

describe('041 i 043 w obu kolejnościach i `-- down:`', () => {
  it('kolejność B: 043 nałożona PIERWSZA, potem 041: przechodzi z danymi P15 (locale pl, en, de, cs, uk), dokłada kolumny i ograniczenia, nic nie zmienia w danych, ponowne uruchomienie nic nie robi', async () => {
    expect(await migrate(db, dirWith((f) => num(f) <= 43 && f !== F041))).toEqual([F043]);
    expect(await cols('alert_recipients')).not.toContain('locale_format'); // 041 jeszcze nie ma
    const s = await seedRecipients();
    const before = (await db.query(`SELECT id, locale FROM alert_recipients ORDER BY name`)).rows;
    expect(await both()).toEqual([F041]); // runner dokłada brakującą 041 po 043
    expect(await cols('alert_recipients')).toEqual(expect.arrayContaining(['locale', 'locale_format', 'time_zone', 'units', 'is_owner', 'chat_id']));
    expect(await constraints('alert_recipients')).toEqual(expect.arrayContaining(['alert_recipients_locale_fmt', 'alert_recipients_locale_format_chk', 'alert_recipients_time_zone_chk', 'alert_recipients_units_chk']));
    expect((await db.query(`SELECT id, locale FROM alert_recipients ORDER BY name`)).rows).toEqual(before);
    for (const ok of ['pl', 'en', 'de', 'cs', 'uk']) await db.query(`UPDATE alert_recipients SET locale=$2 WHERE id=$1`, [s.kamil, ok]);
    await expect(db.query(`UPDATE alert_recipients SET locale='EN' WHERE id=$1`, [s.kamil])).rejects.toMatchObject({ code: '23514' });
    expect(await both()).toEqual([]);
    expect(await cols('telegram_link_codes')).toEqual(expect.arrayContaining(['recipient_id', 'locale'])); // kolumny obu migracji
  });

  it('kolejność A: 041 przed 043 (świeża baza): `ADD COLUMN IF NOT EXISTS locale` w 043 niczego nie dubluje ani nie zmienia typu; ograniczenie 041 zostaje', async () => {
    expect(await both()).toEqual([F041, F043]);
    expect((await db.query(`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name='alert_recipients' AND column_name='locale'`)).rows).toEqual([{ data_type: 'text', is_nullable: 'YES' }]);
    expect(await constraints('alert_recipients')).toContain('alert_recipients_locale_fmt');
  });

  it('`-- down:` 043 przy wdrożonej 041: wykonanie WSZYSTKICH wierszy zostawia kolumnę `locale` i ograniczenia 041', async () => {
    await both();
    await runDown(F043);
    expect(await cols('alert_recipients')).toEqual(expect.arrayContaining(['locale', 'locale_format', 'time_zone']));
    expect(await cols('alert_recipients')).not.toEqual(expect.arrayContaining(['units']));
    expect(await constraints('alert_recipients')).toEqual(expect.arrayContaining(['alert_recipients_locale_fmt', 'alert_recipients_locale_format_chk']));
    expect((await db.query(`SELECT to_regclass('alert_channels') AS a`)).rows[0].a).toBeNull(); // reszta 043 zdjęta
  });

  it('`-- down:` 041 przy wdrożonej 043: wykonanie WSZYSTKICH wierszy zostawia kolumnę `locale` (043 i jej kod ją mają), zdejmuje resztę 041', async () => {
    await both();
    await runDown(F041);
    expect(await cols('alert_recipients')).toContain('locale');
    expect(await cols('alert_recipients')).not.toEqual(expect.arrayContaining(['locale_format']));
    expect(await cols('alert_recipients')).not.toEqual(expect.arrayContaining(['time_zone']));
    expect(await cols('telegram_link_codes')).not.toContain('locale'); // kolumna tylko 041
    expect(await cols('telegram_link_codes')).toContain('recipient_id'); // kolumna 043
  });

  it('pełne cofnięcie obu, w każdej kolejności: `locale` znika dopiero z ostatnim `-- down:`', async () => {
    for (const order of [[F043, F041], [F041, F043]]) {
      await both();
      await runDown(order[0]!);
      expect(await cols('alert_recipients'), `po ${order[0]}`).toContain('locale');
      await runDown(order[1]!);
      expect(await cols('alert_recipients'), `po ${order[1]}`).not.toContain('locale');
      // czysty stan do następnej kolejności: usuń wpisy runnera i ślady
      await db.query('DELETE FROM schema_migrations WHERE name = ANY($1::text[])', [[F041, F043]]);
      await db.query('ALTER TABLE alert_recipients ALTER COLUMN chat_id SET NOT NULL').catch(() => undefined);
    }
  });
});
